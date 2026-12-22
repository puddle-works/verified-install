/**
 * Tests of the install itself, one or more per acceptance criterion of spec
 * version 3. They call `run` with a fake GitHub (API and downloads), a fake
 * command runner standing in for `gh` and the installed binary, and a temp
 * install directory. The fixtures follow the real releases: steveyegge/beads
 * v1.3.4 (renamed to gastownhall/beads, an archive holding `./bd`, a
 * checksums.txt, SPDX and SLSA attestations) and denoland/deno v2.9.7 (target
 * triple names, per-file .sha256sum files, a release attestation only), with
 * small stand-in bytes.
 *
 * Run with: make test
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { TarStream, type TarStreamInput } from "jsr:@std/tar@0.1.10/tar-stream";
import {
  type Deps,
  GH_TIMEOUT_MS,
  type InstallRecord,
  model,
  run,
  RunArgsSchema,
  VERSION_TIMEOUT_MS,
} from "./verified_install.ts";
import { KILL_GRACE_MS, runCmd } from "./_lib/github_release.ts";

const API = "https://api.example";
const DL = "https://dl.example";
const SLSA = "https://slsa.dev/provenance/v1";
const SPDX = "https://spdx.dev/Document/v2.3";
const RELEASE = "https://in-toto.io/attestation/release/v0.2";

const enc = new TextEncoder();

async function sha(bytes: Uint8Array, algo = "SHA-256"): Promise<string> {
  const d = await crypto.subtle.digest(algo, new Uint8Array(bytes));
  return Array.from(new Uint8Array(d)).map((b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

/** A tar.gz holding the given entries, as GoReleaser writes them (`./name`). */
async function tarGz(
  entries: Array<{ path: string; body?: string; mode?: number; dir?: boolean }>,
): Promise<Uint8Array> {
  const tar = new TarStream();
  const writer = tar.writable.getWriter();
  const collected = new Response(tar.readable).arrayBuffer();
  for (const e of entries) {
    const input: TarStreamInput = e.dir
      ? { type: "directory", path: e.path, options: { mode: 0o755 } }
      : {
        type: "file",
        path: e.path,
        size: enc.encode(e.body ?? "").length,
        readable: new Blob([enc.encode(e.body ?? "")]).stream(),
        options: { mode: e.mode ?? 0o644 },
      };
    await writer.write(input);
  }
  await writer.close();
  const gz = new Blob([new Uint8Array(await collected)]).stream().pipeThrough(
    new CompressionStream("gzip"),
  );
  return new Uint8Array(await new Response(gz).arrayBuffer());
}

/** A zip with deflated entries and Unix modes, as deno's release zips are. */
async function zip(
  entries: Array<{ name: string; body: string; mode: number }>,
): Promise<Uint8Array> {
  const locals: Uint8Array<ArrayBuffer>[] = [];
  const centrals: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = enc.encode(e.body);
    const comp = new Uint8Array(
      await new Response(
        new Blob([raw]).stream().pipeThrough(
          new CompressionStream("deflate-raw"),
        ),
      ).arrayBuffer(),
    );
    const name = enc.encode(e.name);
    const local: Uint8Array<ArrayBuffer> = new Uint8Array(
      30 + name.length + comp.length,
    );
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(comp, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (3 << 8) | 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(38, ((0o100000 | e.mode) << 16) >>> 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Uint8Array(
    await new Blob([...locals, ...centrals, eocd]).arrayBuffer(),
  );
}

/** One attestation as the API returns it, with its predicate type. */
function attestation(predicateType: string) {
  const statement = { _type: "https://in-toto.io/Statement/v1", predicateType };
  return {
    bundle: {
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      dsseEnvelope: { payload: btoa(JSON.stringify(statement)) },
    },
    repository_id: 1,
  };
}

interface Route {
  status?: number;
  json?: unknown;
  body?: Uint8Array | string;
}

interface Fake {
  deps: Deps;
  /** Each fake's temp directory is removed when its `await using` ends. */
  [Symbol.asyncDispose]: () => Promise<void>;
  fetched: string[];
  commands: Array<{
    bin: string;
    args: string[];
    fileExisted: boolean;
    timeoutMs?: number;
  }>;
  dir: string;
}

/**
 * A fake GitHub and command runner. `routes` maps a URL to its answer; any
 * other URL is a 404. `gh` exits with `ghCodes[subcommand]` (0 by default),
 * and a binary run with --version prints `versionOut`.
 */
async function fake(
  routes: Record<string, Route>,
  opts: {
    ghCodes?: Record<string, number>;
    versionOut?: string;
    versionTimedOut?: boolean;
    platform?: { os: string; arch: string };
  } = {},
): Promise<Fake> {
  const dir = await Deno.makeTempDir({ prefix: "vi-test-" });
  const fetched: string[] = [];
  const commands: Fake["commands"] = [];
  const deps: Deps = {
    apiBase: API,
    token: "test-token",
    home: dir,
    platform: opts.platform ?? { os: "Darwin", arch: "arm64" },
    fetch: (url: string) => {
      fetched.push(url);
      const r = routes[url] ?? routes[url.split("?")[0]];
      if (!r) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (r.json !== undefined) {
        return Promise.resolve(
          new Response(JSON.stringify(r.json), { status: r.status ?? 200 }),
        );
      }
      const body = typeof r.body === "string" ? enc.encode(r.body) : r.body!;
      return Promise.resolve(
        new Response(new Uint8Array(body), { status: r.status ?? 200 }),
      );
    },
    run: async (
      bin: string,
      args: string[],
      runOpts?: { timeoutMs?: number },
    ) => {
      const file = bin === "gh"
        ? args.find((a) => a.startsWith("/") && !a.startsWith("/repos"))
        : bin;
      let fileExisted = false;
      if (file) {
        fileExisted = await Deno.stat(file).then(() => true, () => false);
      }
      commands.push({ bin, args, fileExisted, timeoutMs: runOpts?.timeoutMs });
      if (bin === "gh") {
        const sub = `${args[0]} ${args[1]}`;
        const code = opts.ghCodes?.[sub] ?? 0;
        return { stdout: "", stderr: code ? `${sub} failed` : "", code };
      }
      if (opts.versionTimedOut) {
        return { stdout: "", stderr: "timed out", code: 124, timedOut: true };
      }
      return { stdout: opts.versionOut ?? "v 1.0.0\n", stderr: "", code: 0 };
    },
  };
  return {
    deps,
    fetched,
    commands,
    dir,
    [Symbol.asyncDispose]: () =>
      Deno.remove(dir, { recursive: true }).catch(() => {}),
  };
}

const BEADS_NAMES = [
  "beads-v1.3.4.spdx.json",
  "beads_1.3.4_android_arm64.tar.gz",
  "beads_1.3.4_contract_corpus.tar.gz",
  "beads_1.3.4_darwin_amd64.tar.gz",
  "beads_1.3.4_darwin_arm64.tar.gz",
  "beads_1.3.4_freebsd_amd64.tar.gz",
  "beads_1.3.4_linux_amd64.tar.gz",
  "beads_1.3.4_linux_arm64.tar.gz",
  "beads_1.3.4_windows_amd64.zip",
  "beads_1.3.4_windows_arm64.zip",
  "checksums.txt",
];

/** steveyegge/beads v1.3.4, its darwin/arm64 archive, checksums and attestations. */
async function beads(opts: {
  archive?: Uint8Array;
  servedBytes?: Uint8Array;
  checksumAlgo?: string;
  attestations?: string[] | null;
  attestationStatus?: number;
} = {}) {
  const archive = opts.archive ?? await tarGz([
    { path: "./", dir: true },
    { path: "./bd", body: "#!bd binary", mode: 0o755 },
    { path: "./LICENSE", body: "MIT" },
    { path: "./CHANGELOG.md", body: "changes" },
    { path: "./README.md", body: "readme" },
  ]);
  const name = "beads_1.3.4_darwin_arm64.tar.gz";
  const sum = await sha(archive, opts.checksumAlgo ?? "SHA-256");
  const routes: Record<string, Route> = {
    [`${API}/repos/steveyegge/beads/releases/tags/v1.3.4`]: {
      json: {
        tag_name: "v1.3.4",
        html_url: "https://github.com/gastownhall/beads/releases/tag/v1.3.4",
        assets: BEADS_NAMES.map((n) => ({
          name: n,
          browser_download_url: `${DL}/beads/${n}`,
          size: 1,
          digest: `sha256:${"0".repeat(64)}`,
        })),
      },
    },
    [`${DL}/beads/${name}`]: { body: opts.servedBytes ?? archive },
    [`${DL}/beads/checksums.txt`]: {
      body: `${
        "a".repeat(sum.length)
      }  beads_1.3.4_linux_amd64.tar.gz\n${sum}  ${name}\n`,
    },
  };
  const attKey =
    `${API}/repos/gastownhall/beads/attestations/sha256:${await sha(
      opts.servedBytes ?? archive,
    )}`;
  if (opts.attestationStatus) {
    routes[attKey] = { status: opts.attestationStatus, json: { message: "x" } };
  } else if (opts.attestations !== null) {
    routes[attKey] = {
      json: {
        attestations: (opts.attestations ?? [SPDX, SLSA]).map(attestation),
      },
    };
  }
  return { routes, archive, name, sum };
}

/** denoland/deno v2.9.7 with target-triple names and per-file checksums. */
async function deno() {
  const archive = await zip([{
    name: "deno",
    body: "deno binary",
    mode: 0o755,
  }]);
  const names = [
    "deno-aarch64-apple-darwin.from-2.9.6.bsdiff",
    "deno-aarch64-apple-darwin.from-2.9.6.bsdiff.sha256sum",
    "deno-aarch64-apple-darwin.sha256sum",
    "deno-aarch64-apple-darwin.zip",
    "deno-aarch64-apple-darwin.zip.sha256sum",
    "deno-x86_64-unknown-linux-gnu.zip",
    "deno-x86_64-unknown-linux-gnu.zip.sha256sum",
    "denort-aarch64-apple-darwin.zip",
    "denort-aarch64-apple-darwin.zip.sha256sum",
    "libdenort-aarch64-apple-darwin.zip",
    "libdenort-aarch64-apple-darwin.zip.sha256sum",
  ];
  const name = "deno-aarch64-apple-darwin.zip";
  const sum = await sha(archive);
  const routes: Record<string, Route> = {
    [`${API}/repos/denoland/deno/releases/tags/v2.9.7`]: {
      json: {
        tag_name: "v2.9.7",
        html_url: "https://github.com/denoland/deno/releases/tag/v2.9.7",
        assets: names.map((n) => ({
          name: n,
          browser_download_url: `${DL}/deno/${n}`,
        })),
      },
    },
    [`${DL}/deno/${name}`]: { body: archive },
    [`${DL}/deno/${name}.sha256sum`]: { body: `${sum}  ${name}\n` },
    [`${API}/repos/denoland/deno/attestations/sha256:${sum}`]: {
      json: { attestations: [attestation(RELEASE)] },
    },
  };
  return { routes, archive, name, sum };
}

const args = (over: Record<string, unknown>) =>
  RunArgsSchema.parse({ repo: "steveyegge/beads", tag: "v1.3.4", ...over });

async function listDir(dir: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) out.push(e.name);
  } catch {
    // missing directory: nothing in it
  }
  return out.sort();
}

function only(items: InstallRecord[]): InstallRecord {
  assertEquals(items.length, 1);
  return items[0];
}

Deno.test("AC1: installs bd from steveyegge/beads v1.3.4, verified, and records it", async () => {
  const b = await beads();
  await using f = await fake(b.routes, {
    versionOut: "bd version 1.3.4 (abc)\n",
  });
  const r = only(await run(args({}), {}, f.deps));
  const path = `${f.dir}/.local/bin/bd`;
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.repo, "steveyegge/beads");
  assertEquals(r.canonicalRepo, "gastownhall/beads");
  assertEquals(r.tag, "v1.3.4");
  assertEquals(r.assetName, b.name);
  assertEquals(r.checksum, b.sum);
  assertEquals(r.algorithm, "sha256");
  assertEquals(r.checksumSource, "checksums.txt");
  assertEquals(r.attestation, "verified");
  assertEquals(r.attestationTypes, [SPDX, SLSA]);
  assertEquals(r.installPath, path);
  assertEquals(r.versionOutput, "bd version 1.3.4 (abc)");
  assertMatch(r.installedAt, /^\d{4}-\d\d-\d\dT/);
  assertEquals(
    r.line,
    "Installed bd from steveyegge/beads v1.3.4 into ~/.local/bin: checksum verified (sha256), attestation verified, bd version 1.3.4 (abc).",
  );
  assertEquals(await Deno.readTextFile(path), "#!bd binary");
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o755);
  assertEquals(await listDir(`${f.dir}/.local/bin`), ["bd"]);
  // The provenance is checked against the repo's current name, and only once.
  const gh = f.commands.filter((c) => c.bin === "gh");
  assertEquals(gh.length, 1);
  assertEquals(gh[0].args.slice(0, 2), ["attestation", "verify"]);
  assertEquals(gh[0].args.slice(-2), ["--repo", "gastownhall/beads"]);
  assert(gh[0].fileExisted, "gh was handed a file that did not exist");
  assertEquals(f.commands.at(-1), {
    bin: path,
    args: ["--version"],
    fileExisted: true,
    timeoutMs: VERSION_TIMEOUT_MS,
  });
});

Deno.test("AC2: installs deno from denoland/deno v2.9.7 via its .sha256sum", async () => {
  const d = await deno();
  await using f = await fake(d.routes, {
    versionOut: "deno 2.9.7 (stable)\nv8 x\n",
  });
  const r = only(
    await run(args({ repo: "denoland/deno", tag: "v2.9.7" }), {}, f.deps),
  );
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.assetName, d.name);
  assertEquals(r.checksumSource, `${d.name}.sha256sum`);
  assertEquals(r.attestation, "verified");
  assertEquals(r.attestationTypes, [RELEASE]);
  assertEquals(r.versionOutput, "deno 2.9.7 (stable)\nv8 x");
  assertStringIncludes(r.line, "Installed deno from denoland/deno v2.9.7");
  assertStringIncludes(r.line, "deno 2.9.7 (stable).");
  assertEquals(
    await Deno.readTextFile(`${f.dir}/.local/bin/deno`),
    "deno binary",
  );
  const gh = f.commands.filter((c) => c.bin === "gh");
  assertEquals(gh.length, 1);
  assertEquals(gh[0].args.slice(0, 3), ["release", "verify-asset", "v2.9.7"]);
  assertEquals(gh[0].args.slice(-2), ["--repo", "denoland/deno"]);
});

Deno.test("AC2: on linux/x86_64 it picks the linux deno zip", async () => {
  const d = await deno();
  const linux = "deno-x86_64-unknown-linux-gnu.zip";
  d.routes[`${DL}/deno/${linux}`] = { body: d.archive };
  d.routes[`${DL}/deno/${linux}.sha256sum`] = { body: `${d.sum}  ${linux}\n` };
  await using f = await fake(d.routes, {
    platform: { os: "Linux", arch: "x86_64" },
  });
  const r = only(
    await run(args({ repo: "denoland/deno", tag: "v2.9.7" }), {}, f.deps),
  );
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.assetName, linux);
});

for (
  const tag of [
    "latest",
    "LATEST",
    "^1.2",
    "~1.2",
    ">=1.0",
    "1.x",
    "1.2.X",
    "1.*",
    "1 || 2",
  ]
) {
  Deno.test(`AC3: refuses the tag ${JSON.stringify(tag)} before any download`, async () => {
    const b = await beads();
    await using f = await fake(b.routes);
    const r = only(await run(args({ tag }), {}, f.deps));
    assertEquals(r.refused, true);
    assertStringIncludes(r.reason, "exact release tag");
    assertEquals(r.line, `Nothing was installed: ${r.reason}`);
    assertEquals(f.fetched, []);
    assertEquals(await listDir(`${f.dir}/.local/bin`), []);
  });
}

Deno.test("AC3: refuses a tag the repository has no release for", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const r = only(await run(args({ tag: "v9.9.9" }), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "no release tagged v9.9.9");
  assertEquals(f.fetched.length, 1);
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
});

Deno.test("AC3: an exact tag with an x in it is not taken for a range", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const r = only(await run(args({ tag: "v2.0.0-linux-x64" }), {}, f.deps));
  // It gets as far as asking GitHub for that release.
  assertEquals(f.fetched, [
    `${API}/repos/steveyegge/beads/releases/tags/v2.0.0-linux-x64`,
  ]);
  assertStringIncludes(r.reason, "no release tagged");
});

Deno.test("AC4: refuses bytes that do not match the checksum, and installs nothing", async () => {
  const b = await beads();
  b.routes[`${DL}/beads/${b.name}`] = { body: enc.encode("tampered") };
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "does not match");
  assertEquals(f.commands, []);
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
});

Deno.test("AC4: refuses a release with no checksum file, even though GitHub lists a digest", async () => {
  const b = await beads();
  delete b.routes[`${DL}/beads/checksums.txt`];
  const release = b.routes[`${API}/repos/steveyegge/beads/releases/tags/v1.3.4`]
    .json as { assets: Array<{ name: string; digest: string }> };
  release.assets = release.assets.filter((a) => a.name !== "checksums.txt");
  for (const a of release.assets) a.digest = `sha256:${b.sum}`;
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "publishes no checksum");
  assert(
    !f.fetched.some((u) => u.endsWith(b.name)),
    "the asset was downloaded",
  );
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
});

Deno.test("AC4: refuses when the checksums file does not list the asset", async () => {
  const b = await beads();
  b.routes[`${DL}/beads/checksums.txt`] = {
    body: `${"a".repeat(64)}  beads_1.3.4_linux_amd64.tar.gz\n`,
  };
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "publishes no checksum");
});

Deno.test("AC5: a failed attestation refuses the install and leaves the directory unchanged", async () => {
  const b = await beads();
  await using f = await fake(b.routes, {
    ghCodes: { "attestation verify": 1 },
  });
  await Deno.mkdir(`${f.dir}/.local/bin`, { recursive: true });
  await Deno.writeTextFile(`${f.dir}/.local/bin/bd`, "old bd");
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "attestation");
  assertStringIncludes(r.reason, SLSA);
  assertEquals(await listDir(`${f.dir}/.local/bin`), ["bd"]);
  assertEquals(await Deno.readTextFile(`${f.dir}/.local/bin/bd`), "old bd");
});

Deno.test("AC5: with no attestation (404) it records none and installs", async () => {
  const b = await beads({ attestations: null });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.attestation, "none");
  assertEquals(r.attestationTypes, []);
  assertStringIncludes(r.line, "attestation none found");
  assertEquals(f.commands.filter((c) => c.bin === "gh"), []);
  assertEquals(await listDir(`${f.dir}/.local/bin`), ["bd"]);
});

Deno.test("AC5: an empty attestation list counts as none", async () => {
  const b = await beads({ attestations: [] });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.attestation, "none");
});

Deno.test("AC5: a failed attestation lookup refuses rather than saying none", async () => {
  for (const status of [500, 403, 429]) {
    const b = await beads({ attestationStatus: status });
    await using f = await fake(b.routes);
    const r = only(await run(args({}), {}, f.deps));
    assertEquals(r.refused, true, `status ${status}`);
    assertStringIncludes(r.reason, `${status}`);
    assertEquals(await listDir(`${f.dir}/.local/bin`), []);
  }
});

Deno.test("AC5: every known type must verify: SLSA passing does not cover a failing release attestation", async () => {
  const b = await beads({ attestations: [SLSA, RELEASE] });
  await using f = await fake(b.routes, {
    ghCodes: { "release verify-asset": 1 },
  });
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, RELEASE);
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
});

Deno.test("AC5: attestations of unknown types only are refused", async () => {
  const b = await beads({ attestations: [SPDX] });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, SPDX);
});

Deno.test("AC5: a SHA-512 checksums file still finds the attestation by SHA-256", async () => {
  const b = await beads({ checksumAlgo: "SHA-512" });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.algorithm, "sha512");
  assertEquals(r.checksum.length, 128);
  assertEquals(r.attestation, "verified");
});

Deno.test("AC6: installing twice leaves the same binary and writes two records", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const writes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 2; i++) {
    await model.methods.run.execute(args({}), {
      globalArgs: {},
      writeResource: (_spec, name, data) => {
        writes.push(data);
        return Promise.resolve({ name });
      },
    }, f.deps);
  }
  assertEquals(writes.length, 2);
  for (const w of writes) {
    const items = w.items as InstallRecord[];
    assertEquals(items[0].refused, false, items[0].reason);
  }
  assertEquals(await listDir(`${f.dir}/.local/bin`), ["bd"]);
  assertEquals(
    await Deno.readTextFile(`${f.dir}/.local/bin/bd`),
    "#!bd binary",
  );
});

Deno.test("the downloaded file is removed after the run, installed or refused", async () => {
  for (const ghCode of [0, 1]) {
    const b = await beads();
    await using f = await fake(b.routes, {
      ghCodes: { "attestation verify": ghCode },
    });
    await run(args({}), {}, f.deps);
    const gh = f.commands.find((c) => c.bin === "gh")!;
    const file = gh.args.find((a) => a.startsWith("/"))!;
    assertEquals(await Deno.stat(file).then(() => true, () => false), false);
  }
});

Deno.test("an archive with several executables and none named after the repo is refused", async () => {
  const b = await beads({
    archive: await tarGz([
      { path: "./bd", body: "x", mode: 0o755 },
      { path: "./bd-helper", body: "y", mode: 0o755 },
    ]),
  });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "bd, bd-helper");
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
  // Naming the binary settles it.
  const named = only(await run(args({ binary: "bd-helper" }), {}, f.deps));
  assertEquals(named.refused, false, named.reason);
  assertEquals(await Deno.readTextFile(`${f.dir}/.local/bin/bd-helper`), "y");
});

Deno.test("an archive with a ../ entry is refused", async () => {
  const b = await beads({
    archive: await tarGz([
      { path: "./bd", body: "x", mode: 0o755 },
      { path: "../evil", body: "y", mode: 0o755 },
    ]),
  });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "../evil");
  assertEquals(await listDir(f.dir), []);
});

Deno.test("an installDir that does not exist is created; an absolute one is used as given", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const target = `${f.dir}/deep/new/bin`;
  const r = only(await run(args({ installDir: target }), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.installPath, `${target}/bd`);
  assertStringIncludes(r.line, `into ${target}:`);
});

Deno.test("assetName picks that file and versionArgs are passed as given", async () => {
  const b = await beads();
  const other = "beads_1.3.4_linux_amd64.tar.gz";
  b.routes[`${DL}/beads/${other}`] = { body: b.archive };
  b.routes[`${DL}/beads/checksums.txt`] = { body: `${b.sum}  ${other}\n` };
  b.routes[`${API}/repos/gastownhall/beads/attestations/sha256:${b.sum}`] = {
    json: { attestations: [attestation(SLSA)] },
  };
  await using f = await fake(b.routes);
  const r = only(
    await run(
      args({ assetName: other, versionArgs: "version --short" }),
      {},
      f.deps,
    ),
  );
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.assetName, other);
  assertEquals(f.commands.at(-1)!.args, ["version", "--short"]);
});

Deno.test("a repo that is not owner/name is refused before any request", async () => {
  await using f = await fake({});
  const r = only(await run(args({ repo: "beads" }), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, "owner/name");
  assertEquals(f.fetched, []);
});

/** A release of one asset, `name`, holding `bytes`, with a checksums file and no attestation. */
async function single(name: string, bytes: Uint8Array) {
  const sum = await sha(bytes);
  const routes: Record<string, Route> = {
    [`${API}/repos/acme/tool/releases/tags/v1.0.0`]: {
      json: {
        tag_name: "v1.0.0",
        html_url: "https://github.com/acme/tool/releases/tag/v1.0.0",
        assets: [name, "checksums.txt"].map((n) => ({
          name: n,
          browser_download_url: `${DL}/tool/${n}`,
        })),
      },
    },
    [`${DL}/tool/${name}`]: { body: bytes },
    [`${DL}/tool/checksums.txt`]: { body: `${sum}  ${name}\n` },
  };
  return routes;
}

const toolArgs = (over: Record<string, unknown> = {}) =>
  RunArgsSchema.parse({ repo: "acme/tool", tag: "v1.0.0", ...over });

Deno.test("a raw (non-archive) asset is installed as is, under the repo name, mode 755", async () => {
  const bytes = enc.encode("#!raw tool binary");
  const name = "tool_1.0.0_darwin_arm64";
  await using f = await fake(await single(name, bytes));
  const r = only(await run(toolArgs({ assetName: name }), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.installPath, `${f.dir}/.local/bin/tool`);
  assertEquals(await Deno.readFile(r.installPath), bytes);
  assertEquals((await Deno.stat(r.installPath)).mode! & 0o777, 0o755);
  // With binary set, the raw file takes that name instead.
  const named = only(
    await run(toolArgs({ assetName: name, binary: "tl" }), {}, f.deps),
  );
  assertEquals(named.installPath, `${f.dir}/.local/bin/tl`);
});

Deno.test("a bare .gz asset is refused, not installed as a binary", async () => {
  const name = "tool_1.0.0_linux_amd64.gz";
  const gz = new Uint8Array(
    await new Response(
      new Blob([enc.encode("binary")]).stream().pipeThrough(
        new CompressionStream("gzip"),
      ),
    ).arrayBuffer(),
  );
  await using f = await fake(await single(name, gz));
  const r = only(await run(toolArgs({ assetName: name }), {}, f.deps));
  assertEquals(r.refused, true);
  assertStringIncludes(r.reason, name);
  assertStringIncludes(r.reason, "cannot unpack");
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
  // The same goes for a .gz picked automatically for the platform.
  const auto = only(
    await run(toolArgs(), {}, {
      ...f.deps,
      platform: { os: "Linux", arch: "x86_64" },
    }),
  );
  assertEquals(auto.refused, true, auto.reason);
  assertEquals(await listDir(`${f.dir}/.local/bin`), []);
});

Deno.test("the version command and gh checks run with time limits", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  for (const c of f.commands.filter((c) => c.bin === "gh")) {
    assertEquals(c.timeoutMs, GH_TIMEOUT_MS);
  }
  assertEquals(f.commands.at(-1)!.timeoutMs, VERSION_TIMEOUT_MS);
});

Deno.test("a version command that times out is recorded as such; the install stands", async () => {
  const b = await beads();
  await using f = await fake(b.routes, { versionTimedOut: true });
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertStringIncludes(r.versionOutput, "did not finish within 10 s");
  assertStringIncludes(r.line, "did not finish within 10 s");
  assertEquals(await Deno.readTextFile(r.installPath), "#!bd binary");
});

Deno.test("the attestation lookup asks for 100 per page", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  await run(args({}), {}, f.deps);
  const lookup = f.fetched.find((u) => u.includes("/attestations/"))!;
  assertMatch(lookup, /\?per_page=100$/);
});

Deno.test("runCmd stops a command at its time limit and closes stdin", async () => {
  const started = Date.now();
  const slow = await runCmd("sleep", ["30"], { timeoutMs: 200 });
  assertEquals(slow.timedOut, true);
  assertEquals(slow.code, 124);
  assert(Date.now() - started < 10_000);
  // cat reads stdin: with stdin closed it ends at once.
  const cat = await runCmd("cat", [], { timeoutMs: 5_000 });
  assertEquals(cat.timedOut, undefined);
  assertEquals(cat.code, 0);
});

Deno.test("each run logs its start and its answer", async () => {
  const b = await beads();
  await using f = await fake(b.routes);
  const logged: string[] = [];
  await model.methods.run.execute(args({}), {
    globalArgs: {},
    logger: {
      info: (msg, props) =>
        logged.push(msg.replace(/\{(\w+)\}/g, (_, k) => String(props?.[k]))),
    },
    writeResource: (_s, name) => Promise.resolve({ name }),
  }, f.deps);
  assertEquals(logged[0], "Installing steveyegge/beads at v1.3.4");
  assertStringIncludes(logged[1], "Installed bd from steveyegge/beads v1.3.4");
});

for (
  const binary of [
    "/../../escaped",
    "../escaped",
    "a/b",
    "a\\b",
    "..",
    ".hidden",
  ]
) {
  Deno.test(`binary ${JSON.stringify(binary)} is refused and nothing is written outside installDir`, async () => {
    const bytes = enc.encode("#!raw tool binary");
    const name = "tool_1.0.0_darwin_arm64";
    await using f = await fake(await single(name, bytes));
    const installDir = `${f.dir}/a/b/bin`;
    const r = only(
      await run(toolArgs({ assetName: name, binary, installDir }), {}, f.deps),
    );
    assertEquals(r.refused, true);
    assertStringIncludes(r.reason, "not a plain file name");
    assertEquals(await listDir(f.dir), []);
    assertEquals(r.installPath, "");
  });
}

for (const ext of ["lz4", "Z", "lzma", "deb", "dmg", "rpm", "pkg"]) {
  Deno.test(`a .${ext} asset is refused, not installed as a binary`, async () => {
    const name = `tool_1.0.0_darwin_arm64.${ext}`;
    await using f = await fake(await single(name, enc.encode("packed")));
    const r = only(await run(toolArgs({ assetName: name }), {}, f.deps));
    assertEquals(r.refused, true);
    assertStringIncludes(r.reason, "cannot unpack");
    assertEquals(await listDir(`${f.dir}/.local/bin`), []);
  });
}

Deno.test("AC5: a verified attestation is recorded with every type found", async () => {
  const b = await beads({ attestations: [SPDX, SLSA] });
  await using f = await fake(b.routes);
  const r = only(await run(args({}), {}, f.deps));
  assertEquals(r.refused, false, r.reason);
  assertEquals(r.attestation, "verified");
  assertEquals(r.attestationTypes, [SPDX, SLSA]);
  assertStringIncludes(r.line, "attestation verified");
  // Only the SLSA one is checked with gh; the SBOM decides nothing.
  const gh = f.commands.filter((c) => c.bin === "gh");
  assertEquals(gh.map((c) => c.args.slice(0, 2).join(" ")), [
    "attestation verify",
  ]);
});

/** Whether no process matches `pattern`, allowing up to 2 s for killed ones to be reaped. */
async function gone(pattern: string): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    const out = await new Deno.Command("pgrep", { args: ["-f", pattern] })
      .output();
    if (new TextDecoder().decode(out.stdout).trim() === "") return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

Deno.test("runCmd kills a forked child and returns at the time limit", async () => {
  const started = Date.now();
  const r = await runCmd("sh", ["-c", "sleep 7.31 & wait"], { timeoutMs: 300 });
  assertEquals(r.timedOut, true);
  assertEquals(r.code, 124);
  assert(Date.now() - started < 300 + 2 * KILL_GRACE_MS + 1_000);
  assert(await gone("sleep 7.31"), "the forked sleep outlived the timeout");
});

Deno.test("runCmd kills a command that ignores SIGTERM", async () => {
  const started = Date.now();
  const r = await runCmd("sh", [
    "-c",
    "trap '' TERM; sleep 7.32 & wait; sleep 7.32",
  ], {
    timeoutMs: 300,
  });
  assertEquals(r.timedOut, true);
  assert(Date.now() - started < 300 + 2 * KILL_GRACE_MS + 1_000);
  assert(await gone("sleep 7.32"), "a process outlived SIGKILL");
});

Deno.test("runCmd keeps output written before the time limit", async () => {
  const r = await runCmd("sh", ["-c", "echo early; sleep 7.33"], {
    timeoutMs: 300,
  });
  assertEquals(r.timedOut, true);
  assertEquals(r.stdout, "early\n");
});
