/**
 * @puddleworks/verified-install — Install a pinned CLI with verification
 *
 * Install a CLI from a GitHub repository's release at an exact tag, only after its checksum matches and its GitHub attestation, when one exists, verifies, and record what was installed.
 *
 * Output: One install record: repository, tag, file name, checksum and its algorithm, attestation result (verified or none found), install path, the binary's version output and the time. A refused install records why and installs nothing.
 *
 * Out of scope:
 * - Installing from "latest" or choosing a version automatically
 * - Install scripts such as swamp.club's install.sh
 * - Package managers (npm, Homebrew, apt) and npm provenance
 * - Releases with no checksums file: they are refused, not installed
 * - Private repositories needing extra credentials beyond gh's sign-in
 * - Uninstalling or upgrading on a schedule
 *
 * First drafted by puddleworks-factory from the app spec `verified-install`.
 * The release, asset-selection and checksum helpers in `_lib/github_release.ts`
 * are copied from @svendowideit/github-release-install (MIT, see that file).
 *
 * @module
 */
import { z } from "npm:zod@4";
import { UntarStream } from "jsr:@std/tar@0.1.10/untar-stream";
import {
  checksumsUrlFor,
  type CommandRunner,
  digestHex,
  expandHome,
  githubHeaders,
  mapAssets,
  mapUnameArch,
  mapUnameOs,
  parseChecksumsDetailed,
  perFileChecksumAsset,
  type ReleaseAsset,
  resolveToken,
  runCmd,
  selectAssetAnyPattern,
  sha256Hex,
  webCryptoAlgorithm,
} from "./_lib/github_release.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  repo: z.string().min(1).describe(
    "The GitHub repository, as owner/name, whose release holds the CLI.",
  ),
  tag: z.string().min(1).describe(
    "The exact release tag, such as v1.3.4. latest and version ranges are refused.",
  ),
  assetName: z.string().default("").describe(
    "The release file to install. Blank picks the file for this machine's OS and architecture.",
  ),
  binary: z.string().default("").describe(
    "The binary to install from the file. Blank uses the repository's name.",
  ),
  installDir: z.string().default("~/.local/bin").describe(
    "Where the binary is installed, with mode 755.",
  ),
  versionArgs: z.string().default("--version").describe(
    "The arguments that make the installed binary print its version.",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/**
 * One install record. A refused install has `refused` true, the `reason`, and
 * nothing installed; the other fields hold what was found before it stopped.
 */
export const InstallRecordSchema = z.object({
  refused: z.boolean(),
  reason: z.string(),
  /** One line saying what happened, for the recipe's answer. */
  line: z.string(),
  repo: z.string(),
  /** The repository's current owner/name, from the release's page URL. */
  canonicalRepo: z.string(),
  tag: z.string(),
  assetName: z.string(),
  binary: z.string(),
  checksum: z.string(),
  algorithm: z.string(),
  /** The release file the checksum came from. */
  checksumSource: z.string(),
  attestation: z.enum(["verified", "none", ""]),
  attestationTypes: z.array(z.string()),
  installPath: z.string(),
  versionOutput: z.string(),
  installedAt: z.string(),
});
/** One install record. */
export type InstallRecord = z.infer<typeof InstallRecordSchema>;

/**
 * One run's result. One install record: repository, tag, file name, checksum and its algorithm, attestation result (verified or none found), install path, the binary's version output and the time. A refused install records why and installs nothing.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(InstallRecordSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** What `run` reaches the outside world through. Tests pass fakes. */
export interface Deps {
  /** Fetch a URL (the GitHub API, release downloads). */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The GitHub API's base URL. */
  apiBase: string;
  /** Runs `gh`, `uname` and the installed binary. */
  run: CommandRunner;
  /** This machine's OS and architecture; probed with `uname` when left out. */
  platform?: { os: string; arch: string };
  /** The home directory `~` stands for. */
  home?: string;
  /** A GitHub token; resolved from the environment or `gh auth token` when left out. */
  token?: string;
}

/** The real fetch, GitHub, command runner and home directory. */
export function realDeps(): Deps {
  return {
    fetch: (url, init) => fetch(url, init),
    apiBase: "https://api.github.com",
    run: runCmd,
    home: Deno.env.get("HOME") ?? "",
  };
}

const USER_AGENT = "puddleworks-verified-install/1.0";
const SLSA_PROVENANCE = "https://slsa.dev/provenance/";
const RELEASE_ATTESTATION = "https://in-toto.io/attestation/release/";
/** How long the installed binary's version command may run. */
export const VERSION_TIMEOUT_MS = 10_000;
/** How long one `gh` attestation check may run. */
export const GH_TIMEOUT_MS = 120_000;

/**
 * Files that are compressed or packaged, not a binary: installing their bytes
 * would leave a file that cannot run. Only .tar.gz, .tgz and .zip are unpacked.
 */
const COMPRESSED =
  /\.(gz|bz2|xz|zst|lz4|lzma|lz|z|7z|rar|tar|deb|rpm|dmg|pkg|msi|apk|appimage)$/;

/** Why an install stopped, said to the person; nothing has been installed. */
class Refusal extends Error {}

/**
 * Why a tag is not an exact release tag, or `null` when it is one. `latest`,
 * ranges and wildcards are refused; an `x` counts only as a whole component
 * (`1.x`), so `v2.0.0-linux-x64` is an exact tag.
 */
export function tagProblem(tag: string): string | null {
  const t = tag.trim();
  const bad = t === "" || /^latest$/i.test(t) || /^[\^~><=]/.test(t) ||
    /[*\s]|\|\|/.test(t) || t.split(".").some((part) => /^[xX]$/.test(part));
  return bad
    ? `"${tag}" is not an exact release tag; give one such as v1.3.4, not latest or a range.`
    : null;
}

/** The `owner/name` in a release's page URL, which follows a repo's rename. */
function canonicalFrom(htmlUrl: unknown, fallback: string): string {
  const m = String(htmlUrl ?? "").match(
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\//,
  );
  return m ? m[1] : fallback;
}

/** The predicate type of one attestation from the API, or "unknown". */
function predicateType(att: unknown): string {
  try {
    const payload = (att as {
      bundle?: { dsseEnvelope?: { payload?: string } };
    }).bundle?.dsseEnvelope?.payload;
    if (!payload) return "unknown";
    const statement = JSON.parse(atob(payload)) as { predicateType?: string };
    return statement.predicateType ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** One file found in an asset. */
interface Member {
  /** The file name, without any directory. */
  base: string;
  /** Whether its mode has an execute bit. */
  executable: boolean;
  /** Its bytes, kept only for files that could be the binary. */
  data?: Uint8Array;
}

/** An archive path with any leading `./` removed; refuses one that escapes. */
function safePath(path: string): string {
  const p = path.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (p.startsWith("/") || p.split("/").includes("..")) {
    throw new Refusal(
      `The asset holds an unsafe path "${path}", so it was not unpacked.`,
    );
  }
  return p;
}

/** The files in a tar.gz; `keep` says which to read into memory. */
async function tarMembers(
  bytes: Uint8Array,
  keep: (m: Member) => boolean,
): Promise<Member[]> {
  const members: Member[] = [];
  const stream = new Blob([new Uint8Array(bytes)]).stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new UntarStream());
  for await (const entry of stream) {
    const path = safePath(entry.path);
    const regular = entry.header.typeflag === "0" ||
      entry.header.typeflag === "" || entry.header.typeflag === "\0";
    if (!regular || !entry.readable || path === "" || path.endsWith("/")) {
      await entry.readable?.cancel();
      continue;
    }
    const m: Member = {
      base: path.split("/").pop()!,
      executable: (entry.header.mode & 0o111) !== 0,
    };
    if (keep(m)) {
      m.data = new Uint8Array(await new Response(entry.readable).arrayBuffer());
    } else {
      await entry.readable.cancel();
    }
    members.push(m);
  }
  return members;
}

/** The files in a zip, read from its central directory; `keep` as above. */
async function zipMembers(
  bytes: Uint8Array,
  keep: (m: Member) => boolean,
): Promise<Member[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Refusal("The asset is not a readable zip file.");
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  if (count === 0xffff || at === 0xffffffff) {
    throw new Refusal("The asset is a ZIP64 file, which this cannot unpack.");
  }
  const decoder = new TextDecoder();
  const members: Member[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) {
      throw new Refusal("The asset's zip directory is damaged.");
    }
    const host = view.getUint16(at + 4, true) >> 8;
    const method = view.getUint16(at + 10, true);
    const compSize = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const mode = host === 3 ? view.getUint32(at + 38, true) >>> 16 : 0;
    const local = view.getUint32(at + 42, true);
    const rawName = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    const path = safePath(rawName);
    const type = mode & 0o170000;
    if (
      path === "" || path.endsWith("/") || (type !== 0 && type !== 0o100000)
    ) {
      continue;
    }
    const m: Member = {
      base: path.split("/").pop()!,
      executable: (mode & 0o111) !== 0,
    };
    if (keep(m)) {
      const start = local + 30 + view.getUint16(local + 26, true) +
        view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + compSize);
      if (method === 0) m.data = new Uint8Array(data);
      else if (method === 8) {
        m.data = new Uint8Array(
          await new Response(
            new Blob([new Uint8Array(data)]).stream().pipeThrough(
              new DecompressionStream("deflate-raw"),
            ),
          ).arrayBuffer(),
        );
      } else {
        throw new Refusal(
          `The asset's zip uses compression method ${method}, which this cannot unpack.`,
        );
      }
    }
    members.push(m);
  }
  return members;
}

/**
 * The binary in an asset: the file named `binary` when given; otherwise the
 * file named after the repository, or else the asset's only executable.
 */
async function pickBinary(
  asset: string,
  bytes: Uint8Array,
  binary: string,
  repoName: string,
): Promise<{ name: string; data: Uint8Array }> {
  // The name becomes a path under installDir, so it must be one plain file name.
  if (binary && !/^[\w][\w.+-]*$/.test(binary)) {
    throw new Refusal(
      `"${binary}" is not a plain file name (no /, \\ or .. and nothing hidden), so it was not installed.`,
    );
  }
  const lower = asset.toLowerCase();
  const isTar = lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
  const isZip = lower.endsWith(".zip");
  if (!isTar && !isZip) {
    // A bare .gz is compressed, not a binary: installing its bytes would leave
    // a file that cannot run.
    if (COMPRESSED.test(lower)) {
      throw new Refusal(
        `${asset} is a compressed file this cannot unpack (only .tar.gz, .tgz and .zip are), so it was not installed; name another file with assetName.`,
      );
    }
    return { name: binary || repoName, data: bytes };
  }
  const keep = (m: Member) =>
    binary ? m.base === binary : m.base === repoName || m.executable;
  const members = isTar
    ? await tarMembers(bytes, keep)
    : await zipMembers(bytes, keep);
  const names = members.map((m) => m.base).join(", ");
  if (binary) {
    const named = members.find((m) => m.base === binary && m.data);
    if (!named) {
      throw new Refusal(
        `${asset} holds no file named ${binary}; it holds ${
          names || "nothing"
        }.`,
      );
    }
    return { name: binary, data: named.data! };
  }
  const own = members.find((m) => m.base === repoName && m.data);
  if (own) return { name: own.base, data: own.data! };
  const executables = members.filter((m) => m.executable && m.data);
  if (executables.length === 1) {
    return { name: executables[0].base, data: executables[0].data! };
  }
  throw new Refusal(
    executables.length === 0
      ? `${asset} holds no executable (it holds ${
        names || "nothing"
      }); name the binary with binary.`
      : `${asset} holds several executables (${
        executables.map((m) => m.base).join(", ")
      }); name the one to install with binary.`,
  );
}

/** Fetch a URL, refusing with what went wrong when it does not answer 200. */
async function get(
  deps: Deps,
  url: string,
  accept: string,
  token: string | undefined,
  what: string,
): Promise<Response> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      headers: githubHeaders(USER_AGENT, accept, token),
    });
  } catch (err) {
    throw new Refusal(
      `Could not fetch ${what}: ${err instanceof Error ? err.message : err}.`,
    );
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Refusal(
      `Could not fetch ${what}: GitHub answered ${res.status}.`,
    );
  }
  return res;
}

/** The checksum the release publishes for an asset, and the file it is in. */
async function publishedChecksum(
  deps: Deps,
  assets: ReleaseAsset[],
  asset: ReleaseAsset,
  token: string | undefined,
): Promise<{ checksum: string; source: string } | null> {
  const files: ReleaseAsset[] = [];
  // Only a checksums file the release really has; never a guessed URL.
  const url = checksumsUrlFor(assets);
  const listed = assets.find((a) => a.url === url && a.name !== asset.name);
  if (listed) files.push(listed);
  const own = perFileChecksumAsset(assets, asset.name);
  if (own) files.push(own);
  for (const file of files) {
    const res = await get(
      deps,
      file.url,
      "application/octet-stream",
      token,
      file.name,
    );
    const { sums } = parseChecksumsDetailed(await res.text());
    const checksum = sums[asset.name] ?? sums[`./${asset.name}`];
    if (checksum) return { checksum, source: file.name };
  }
  return null;
}

/** The first line of a command's output, for the one-line answer. */
function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
}

/**
 * Install a CLI from a GitHub repository's release at an exact tag, only after its checksum matches and its GitHub attestation, when one exists, verifies, and record what was installed.
 *
 * It never throws: a refusal is returned as a record with `refused` true and
 * nothing installed, so a recipe can say why.
 */
export async function run(
  args: RunArgs,
  _settings: GlobalArgs,
  deps: Deps = realDeps(),
): Promise<InstallRecord[]> {
  const record: InstallRecord = {
    refused: false,
    reason: "",
    line: "",
    repo: args.repo,
    canonicalRepo: "",
    tag: args.tag,
    assetName: "",
    binary: "",
    checksum: "",
    algorithm: "",
    checksumSource: "",
    attestation: "",
    attestationTypes: [],
    installPath: "",
    versionOutput: "",
    installedAt: "",
  };
  let scratch: string | undefined;
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(args.repo)) {
      throw new Refusal(
        `"${args.repo}" is not a GitHub repository as owner/name.`,
      );
    }
    const problem = tagProblem(args.tag);
    if (problem) throw new Refusal(problem);

    const token = deps.token ??
      (await resolveToken(undefined, { runner: deps.run })).token;
    const releaseUrl = `${deps.apiBase}/repos/${args.repo}/releases/tags/${
      encodeURIComponent(args.tag)
    }`;
    const res = await deps.fetch(releaseUrl, {
      headers: githubHeaders(USER_AGENT, "application/vnd.github+json", token),
    }).catch((err) => {
      throw new Refusal(
        `Could not reach GitHub: ${err instanceof Error ? err.message : err}.`,
      );
    });
    if (res.status === 404) {
      await res.body?.cancel();
      throw new Refusal(`${args.repo} has no release tagged ${args.tag}.`);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Refusal(
        `Could not read the ${args.tag} release of ${args.repo}: GitHub answered ${res.status}.`,
      );
    }
    const release = await res.json() as Record<string, unknown>;
    const canonical = canonicalFrom(release.html_url, args.repo);
    record.canonicalRepo = canonical;
    const repoName = canonical.split("/")[1];
    const assets = mapAssets(release.assets);

    let platform = deps.platform;
    if (!platform) {
      const s = await deps.run("uname", ["-s"]);
      const m = await deps.run("uname", ["-m"]);
      platform = { os: mapUnameOs(s.stdout), arch: mapUnameArch(m.stdout) };
    }
    const asset = args.assetName
      ? assets.find((a) => a.name === args.assetName) ?? null
      : selectAssetAnyPattern(assets, { ...platform, repo: canonical });
    if (!asset) {
      throw new Refusal(
        args.assetName
          ? `The ${args.tag} release of ${args.repo} has no file named ${args.assetName}.`
          : `The ${args.tag} release of ${args.repo} has no file for ${platform.os}/${platform.arch}; name one with assetName.`,
      );
    }
    record.assetName = asset.name;

    const published = await publishedChecksum(deps, assets, asset, token);
    if (!published) {
      throw new Refusal(
        `The ${args.tag} release of ${args.repo} publishes no checksum for ${asset.name}, so it was not installed.`,
      );
    }
    record.checksum = published.checksum;
    record.checksumSource = published.source;
    const webAlgo = webCryptoAlgorithm(published.checksum.length)!;
    record.algorithm = webAlgo.toLowerCase().replace("-", "");

    const download = await get(
      deps,
      asset.url,
      "application/octet-stream",
      token,
      asset.name,
    );
    const bytes = new Uint8Array(await download.arrayBuffer());
    const actual = await digestHex(bytes, webAlgo);
    if (actual !== published.checksum) {
      throw new Refusal(
        `${asset.name} does not match its ${record.algorithm} checksum in ${published.source} (expected ${published.checksum}, got ${actual}).`,
      );
    }

    // Attestations are keyed by SHA-256 whatever the checksums file used.
    const digest = webAlgo === "SHA-256" ? actual : await sha256Hex(bytes);
    const attRes = await deps.fetch(
      `${deps.apiBase}/repos/${canonical}/attestations/sha256:${digest}?per_page=100`,
      {
        headers: githubHeaders(
          USER_AGENT,
          "application/vnd.github+json",
          token,
        ),
      },
    ).catch((err) => {
      throw new Refusal(
        `Could not check ${asset.name}'s attestations: ${
          err instanceof Error ? err.message : err
        }.`,
      );
    });
    let attestations: unknown[] = [];
    if (attRes.status === 404) {
      await attRes.body?.cancel();
    } else if (attRes.ok) {
      attestations = ((await attRes.json()) as { attestations?: unknown[] })
        .attestations ?? [];
    } else {
      await attRes.body?.cancel();
      throw new Refusal(
        `Could not check ${asset.name}'s attestations: GitHub answered ${attRes.status}, so it was not installed.`,
      );
    }
    const types = attestations.map(predicateType);
    record.attestationTypes = types;
    if (types.length === 0) {
      record.attestation = "none";
    } else {
      const known = [...new Set(types)].filter((t) =>
        t.startsWith(SLSA_PROVENANCE) || t.startsWith(RELEASE_ATTESTATION)
      );
      if (known.length === 0) {
        throw new Refusal(
          `${asset.name} has attestations of types ${
            types.join(", ")
          }, none of which can be verified, so it was not installed.`,
        );
      }
      scratch = await Deno.makeTempDir({ prefix: "verified-install-" });
      const file = `${scratch}/${asset.name}`;
      await Deno.writeFile(file, bytes);
      // Every known type present must verify.
      for (const type of known) {
        const argv = type.startsWith(SLSA_PROVENANCE)
          ? ["attestation", "verify", file, "--repo", canonical]
          : ["release", "verify-asset", args.tag, file, "--repo", canonical];
        const out = await deps.run("gh", argv, { timeoutMs: GH_TIMEOUT_MS });
        if (out.code !== 0) {
          throw new Refusal(
            `${asset.name}'s ${type} attestation did not verify (${
              firstLine(out.stderr) || `gh exited ${out.code}`
            }), so it was not installed.`,
          );
        }
      }
      record.attestation = "verified";
    }

    const picked = await pickBinary(asset.name, bytes, args.binary, repoName);
    record.binary = picked.name;
    const dir = expandHome(args.installDir, deps.home);
    await Deno.mkdir(dir, { recursive: true });
    const target = `${dir.replace(/\/+$/, "")}/${picked.name}`;
    // A name from an archive or the repo is a plain base name, but check the
    // final path anyway: nothing is written outside installDir.
    if (
      !/^[\w][\w.+-]*$/.test(picked.name) ||
      target.slice(0, target.lastIndexOf("/")) !== dir.replace(/\/+$/, "")
    ) {
      throw new Refusal(
        `"${picked.name}" would be written outside ${args.installDir}, so it was not installed.`,
      );
    }
    const temp = `${
      dir.replace(/\/+$/, "")
    }/.${picked.name}.verified-install-${crypto.randomUUID()}`;
    try {
      await Deno.writeFile(temp, picked.data, { mode: 0o755 });
      await Deno.chmod(temp, 0o755);
      await Deno.rename(temp, target);
    } catch (err) {
      await Deno.remove(temp).catch(() => {});
      throw new Refusal(
        `Could not write ${target}: ${
          err instanceof Error ? err.message : err
        }.`,
      );
    }
    record.installPath = target;
    record.installedAt = new Date().toISOString();

    const version = await deps.run(
      target,
      args.versionArgs.split(/\s+/).filter(Boolean),
      { timeoutMs: VERSION_TIMEOUT_MS },
    );
    record.versionOutput = version.timedOut
      ? `the version command did not finish within ${
        VERSION_TIMEOUT_MS / 1000
      } s`
      : version.stdout.trim() || version.stderr.trim();
    record.line =
      `Installed ${picked.name} from ${args.repo} ${args.tag} into ${args.installDir}: checksum verified (${record.algorithm}), attestation ${
        record.attestation === "verified" ? "verified" : "none found"
      }, ${firstLine(record.versionOutput) || "no version output"}.`;
    return [record];
  } catch (err) {
    const reason = err instanceof Refusal
      ? err.message
      : `Stopped by an unexpected error: ${
        err instanceof Error ? err.message : err
      }.`;
    return [{
      ...record,
      refused: true,
      reason,
      line: `Nothing was installed: ${reason}`,
      binary: "",
      installPath: "",
      versionOutput: "",
      installedAt: "",
    }];
  } finally {
    if (scratch) {
      await Deno.remove(scratch, { recursive: true }).catch(() => {});
    }
  }
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: { info: (message: string, props?: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/verified-install` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/verified-install",
  version: "2026.12.22.2",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.11.29.2",
      description:
        "Result items are typed install records. Never published; no globalArguments changes.",
      upgradeAttributes: (
        old: Record<string, unknown>,
      ): Record<string, unknown> => old,
    },
    {
      toVersion: "2026.12.22.1",
      description:
        "Refuse bare compressed files, time-limit the version and gh commands, log each run. No globalArguments changes.",
      upgradeAttributes: (
        old: Record<string, unknown>,
      ): Record<string, unknown> => old,
    },
    {
      toVersion: "2026.12.22.2",
      description:
        "Refuse binary names that leave installDir and more packaged formats; kill timed-out commands. No globalArguments changes.",
      upgradeAttributes: (
        old: Record<string, unknown>,
      ): Record<string, unknown> => old,
    },
  ],
  resources: {
    result: {
      description:
        "One install record: repository, tag, file name, checksum and its algorithm, attestation result (verified or none found), install path, the binary's version output and the time. A refused install records why and installs nothing.",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "Install a CLI from a GitHub repository's release at an exact tag, only after its checksum matches and its GitHub attestation, when one exists, verifies, and record what was installed.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext, deps?: Deps) => {
        context.logger?.info("Installing {repo} at {tag}", {
          repo: args.repo,
          tag: args.tag,
        });
        // Only tests pass deps; swamp calls execute with two arguments.
        const items = deps
          ? await behaviour.run(args, context.globalArgs, deps)
          : await behaviour.run(args, context.globalArgs);
        for (const item of items) {
          context.logger?.info("{line}", { line: item.line });
        }
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
