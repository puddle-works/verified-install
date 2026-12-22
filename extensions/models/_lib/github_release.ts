/*!
 * Release, asset-selection and checksum helpers for @puddleworks/verified-install.
 *
 * Everything above the "Added for verified-install" section is copied from
 * extensions/models/github-release-install/github_release.ts in
 * https://github.com/svendowideit/swamp-extensions at commit
 * f75d2dd57a3c7c46d881e76e4129d65eb1ca1089 (@svendowideit/github-release-install),
 * Copyright (c) 2026 Sven Dowideit, under the MIT licence in
 * LICENSE-github-release-install.txt beside this file. Only unused parts were
 * left out, and the GitHub API's per-asset `digest` was removed: a checksum
 * must come from a file the release publishes.
 *
 * @license MIT
 * @module
 */

// ---------------------------------------------------------------------------
// Release constants
// ---------------------------------------------------------------------------

/**
 * Default pattern an archive asset's **file name** must match.
 *
 * Named groups:
 *   - `stem`    — the product name, including any flavor suffix
 *                 (`tuios` or `tuios-ghostty`, `deno`).
 *   - `version` — the release version, with an optional leading `v`.
 *   - `os`      — the release OS token (`Linux`, `Darwin`, …).
 *   - `arch`    — the release architecture token (`x86_64`, `arm64`, …).
 *   - `ext`     — the archive extension, when present (a bare binary has none).
 *
 * The shape matches `tuios_0.8.0_Linux_x86_64.tar.gz`,
 * `tuios-ghostty_0.8.0_Linux_x86_64.tar.gz` and a raw
 * `tuios_0.8.0_Linux_x86_64`; a different publisher overrides this global.
 */
export const DEFAULT_ASSET_PATTERN =
  "^(?<stem>[^/]+?)_(?<version>v?\\d[0-9A-Za-z.+-]*)_(?<os>[A-Za-z0-9]+)_(?<arch>[A-Za-z0-9_]+)(?:\\.(?<ext>tar\\.gz|tgz|zip|gz|exe|bin))?$";

/** The default name of the release asset that lists every archive's SHA-256. */
export const CHECKSUMS_NAME = "checksums.txt";

/** Archive formats this extension can recognise. `raw` is a bare executable. */
export const ARCHIVE_TYPES = ["auto", "tar.gz", "zip", "raw"] as const;

/** A recognised archive format, or `auto` to derive it from the file name. */
export type ArchiveType = typeof ARCHIVE_TYPES[number];

/**
 * The hash algorithms recognised in a checksums file (or a GitHub per-asset
 * `digest`), keyed by digest length in hex characters. `sha512` (128) covers
 * projects such as caddy that publish SHA-512 only; `sha256` (64) is the
 * GoReleaser default.
 */
export const CHECKSUM_ALGORITHMS: Record<number, string> = {
  40: "sha1",
  64: "sha256",
  96: "sha384",
  128: "sha512",
};

/**
 * Operating-system tokens grouped into families of equivalent names, so a host
 * probe (`Linux`, from `uname`) matches a publisher that names its assets
 * differently (`linux`, as caddy does). A token absent from every family is
 * only matched by an equal token.
 */
export const OS_FAMILIES: Record<string, readonly string[]> = {
  linux: ["linux", "linux-gnu", "linux-musl"],
  darwin: ["darwin", "macos", "macosx", "osx", "apple"],
  windows: ["windows", "win", "win32", "win64", "mingw", "msys", "cygwin"],
  freebsd: ["freebsd"],
  openbsd: ["openbsd"],
  netbsd: ["netbsd"],
  dragonfly: ["dragonfly"],
};

/**
 * Architecture tokens grouped into families of equivalent names, so a host
 * probe (`x86_64`, from `uname -m`) matches a publisher that names its assets
 * `amd64` (caddy, gh) or `x64`.
 */
export const ARCH_FAMILIES: Record<string, readonly string[]> = {
  x86_64: ["x86_64", "x86-64", "amd64", "x64"],
  arm64: ["arm64", "aarch64", "armv8"],
  armv7: ["armv7", "armv7l", "armhf", "arm"],
  armv6: ["armv6", "armv6l"],
  i386: ["i386", "i686", "386", "x86", "ia32"],
  riscv64: ["riscv64"],
  ppc64le: ["ppc64le", "ppc64"],
  s390x: ["s390x"],
  mips: ["mips", "mipsle"],
  mips64: ["mips64", "mips64le"],
};

/** The family a token belongs to, or the lowercased token when ungrouped. */
function familyOf(
  families: Record<string, readonly string[]>,
  token: string,
): string {
  const t = token.trim().toLowerCase();
  for (const [family, members] of Object.entries(families)) {
    if (members.includes(t)) return family;
  }
  return t;
}

/** Whether two OS tokens name the same OS family (case-insensitively). */
export function sameOs(a: string, b: string): boolean {
  if (!a || !b) return false;
  return familyOf(OS_FAMILIES, a) === familyOf(OS_FAMILIES, b);
}

/** Whether two architecture tokens name the same architecture family. */
export function sameArch(a: string, b: string): boolean {
  if (!a || !b) return false;
  return familyOf(ARCH_FAMILIES, a) === familyOf(ARCH_FAMILIES, b);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One asset attached to a release. */
export interface ReleaseAsset {
  /** Asset file name, e.g. `tuios_0.8.0_Linux_x86_64.tar.gz`. */
  name: string;
  /** Download URL for the asset. */
  url: string;
  /** Asset size in bytes, when the API reports it. */
  size?: number;
  /** Version parsed from the archive name (no `v` prefix), when parseable. */
  version?: string;
}

/** A release with its assets, as the model stores it. */
export interface ReleaseInfo {
  /** Git tag, e.g. `v0.8.0`. */
  tag: string;
  /** Bare version, e.g. `0.8.0`. */
  version: string;
  /** Release title as shown on GitHub. */
  name: string;
  /** Publication timestamp (ISO 8601). */
  publishedAt: string;
  /** Whether GitHub marks this release a prerelease. */
  prerelease: boolean;
  /** GitHub HTML URL for the release. */
  htmlUrl: string;
  /** Release notes body (Markdown), when present. */
  body?: string;
  /** The assets attached to the release, including checksums.txt. */
  assets: ReleaseAsset[];
  /** The raw GitHub API payload, preserved for rendering and extra fields. */
  payload: Record<string, unknown>;
}

/** The parts parsed from an asset file name by {@link parseAssetName}. */
export interface ParsedAsset {
  /** Product name, including any flavor suffix, when the pattern captures it. */
  stem: string;
  /** Bare version (no `v`). */
  version: string;
  /** Release OS token. */
  os: string;
  /** Release architecture token. */
  arch: string;
  /** Archive extension without the leading dot, when captured. */
  ext: string;
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Strip a leading `v` and surrounding whitespace, so `v0.8.0` == `0.8.0`. */
export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, "");
}

// ---------------------------------------------------------------------------
// Asset names
// ---------------------------------------------------------------------------

/**
 * Compile an asset-name pattern, asserting it has the named groups the model
 * needs. Fails loudly on an invalid regex or a missing group rather than
 * silently selecting nothing.
 *
 * `version` is **optional**: some publishers (opencode) do not put the version
 * in the asset name (the release tag carries it), so a pattern may omit the
 * group. `os` and `arch` remain required.
 */
export function compileAssetPattern(pattern: string): RegExp {
  let re: RegExp;
  try {
    re = new RegExp(pattern.trim() || DEFAULT_ASSET_PATTERN);
  } catch (err) {
    throw new Error(
      `assetPattern is not a valid regular expression: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  for (const group of ["os", "arch"]) {
    if (!re.source.includes(`?<${group}>`)) {
      throw new Error(
        `assetPattern must define a named group (?<${group}>…); got ${pattern}`,
      );
    }
  }
  return re;
}

/**
 * A pattern for releases whose assets carry **no version** — the OS/arch after
 * the stem and before the extension, e.g. `opencode-linux-x64.tar.gz` or
 * `tool-darwin-arm64.zip`. `stem` is non-greedy so the last `-<os>-<arch>`
 * wins; the version is taken from the release tag instead.
 */
export const NO_VERSION_ASSET_PATTERN =
  "^(?<stem>[^/]+?)[-_](?<os>[A-Za-z0-9]+)[-_](?<arch>[A-Za-z0-9_]+?)(?:\\.(?<ext>tar\\.gz|tgz|zip|gz|exe|bin))?$";

/**
 * Parse an asset file name with a pattern, or `null` when it does not match.
 * `checksums.txt` and other non-archive assets deliberately do not match the
 * default pattern.
 */
export function parseAssetName(
  name: string,
  pattern: string = DEFAULT_ASSET_PATTERN,
): ParsedAsset | null {
  const match = compileAssetPattern(pattern).exec(name);
  if (!match) return null;
  const groups = match.groups ?? {};
  return {
    stem: groups.stem ?? "",
    version: normalizeVersion(groups.version ?? ""),
    os: groups.os ?? "",
    arch: groups.arch ?? "",
    ext: groups.ext ?? "",
  };
}

/**
 * Detect the archive format of an asset from its file name, falling back to
 * `raw` for a bare binary and honouring an explicit `requested` type.
 */
export function detectArchiveType(
  name: string,
  requested: ArchiveType = "auto",
): ArchiveType {
  if (requested !== "auto") return requested;
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".gz")) return "tar.gz";
  return "raw";
}

/** Options for {@link selectAssets}. */
export interface SelectOptions {
  /** Exact asset file name — wins outright over every other filter. */
  assetName?: string;
  /** Asset-name pattern to parse with. */
  pattern?: string;
  /** Required OS token (any family equivalent matches). */
  os?: string;
  /** Required architecture token (any family equivalent matches). */
  arch?: string;
  /** Required asset stem / product name (exact, never family-matched). */
  stem?: string;
  /** Required archive format; `auto` matches any. */
  format?: ArchiveType;
  /**
   * Repository `owner/name` — used to prefer the base archive when several
   * stems match (its last segment, e.g. `tuios`, beats `tuios-ghostty`).
   */
  repo?: string;
}

/** The result of selecting an archive: the winner and every valid candidate. */
export interface AssetSelection {
  /** The chosen archive, or `null` when nothing matched. */
  selected: ReleaseAsset | null;
  /**
   * Every asset that matched the platform filters, in preference order. When
   * `selected` is `null` this is empty; when it has more than one entry the
   * platform has multiple valid archives (e.g. a main build plus variants).
   */
  candidates: ReleaseAsset[];
}

/**
 * Find every archive matching the platform filters, ordered by preference.
 *
 * An exact `assetName` wins outright and is the only candidate. Otherwise each
 * parsed asset is filtered by `os`, `arch` and `stem` (ignored when empty) and
 * by `format` (when concrete). OS/arch match by **family**, so a host probe of
 * `Linux`/`x86_64` matches a publisher that names assets `linux`/`amd64`
 * (caddy); an exact-token match is preferred over a family match. The `stem`
 * filter is always exact, so `tuios` never matches `tuios-ghostty`.
 *
 * Candidates are then ordered so the "main" build wins: a stem equal to the
 * repository name is preferred, then the shortest stem, then the stem that is a
 * prefix of the others (a base name such as `tuios` beats `tuios-web`), then
 * alphabetically — deterministic regardless of the API's asset order.
 */
export function selectAssets(
  assets: ReleaseAsset[],
  opts: SelectOptions,
): AssetSelection {
  const wanted = (opts.assetName ?? "").trim();
  if (wanted) {
    const match = assets.find((a) => a.name === wanted);
    return { selected: match ?? null, candidates: match ? [match] : [] };
  }

  const pattern = opts.pattern ?? DEFAULT_ASSET_PATTERN;
  const os = (opts.os ?? "").trim();
  const arch = (opts.arch ?? "").trim();
  const stem = (opts.stem ?? "").trim();
  const format = opts.format ?? "auto";
  const repoName = (opts.repo ?? "").trim().split("/").pop()?.toLowerCase() ??
    "";

  const scored: { asset: ReleaseAsset; parsed: ParsedAsset; exact: number }[] =
    [];
  for (const asset of assets) {
    const parsed = parseAssetName(asset.name, pattern);
    if (!parsed) continue;
    if (os && !sameOs(parsed.os, os)) continue;
    if (arch && !sameArch(parsed.arch, arch)) continue;
    if (stem && parsed.stem !== stem) continue;
    if (format !== "auto" && detectArchiveType(asset.name, "auto") !== format) {
      continue;
    }
    const exact = (os && parsed.os === os ? 1 : 0) +
      (arch && parsed.arch === arch ? 1 : 0);
    scored.push({ asset, parsed, exact });
  }

  scored.sort((a, b) => {
    // Exact-token matches before family-only matches.
    if (a.exact !== b.exact) return b.exact - a.exact;
    // The repository's own name is the main build.
    const aRepo = repoName && a.parsed.stem.toLowerCase() === repoName ? 1 : 0;
    const bRepo = repoName && b.parsed.stem.toLowerCase() === repoName ? 1 : 0;
    if (aRepo !== bRepo) return bRepo - aRepo;
    // A shorter stem is more likely the base build (`tuios` < `tuios-web`).
    if (a.parsed.stem.length !== b.parsed.stem.length) {
      return a.parsed.stem.length - b.parsed.stem.length;
    }
    return a.parsed.stem.localeCompare(b.parsed.stem);
  });

  const candidates = scored.map((s) => s.asset);
  return { selected: candidates[0] ?? null, candidates };
}

/** Pick the single best archive for a platform, or `null` when none match. */
export function selectAsset(
  assets: ReleaseAsset[],
  opts: SelectOptions,
): ReleaseAsset | null {
  return selectAssets(assets, opts).selected;
}

/**
 * Parse a raw GitHub release payload into the flat release shape the model
 * stores — the tag, version, title, publication time, prerelease flag, HTML
 * URL, notes body and the parsed assets. `checksums.txt` and other non-archive
 * assets are kept; only archive assets carry a parsed `version`.
 */
export function parseReleasePayload(
  payload: Record<string, unknown>,
  pattern: string = DEFAULT_ASSET_PATTERN,
): ReleaseInfo {
  if (
    payload === null || typeof payload !== "object" || Array.isArray(payload)
  ) {
    throw new Error(
      "GitHub releases response is not a release object — check the apiUrl " +
        "(a releases *list* endpoint returns an array of releases).",
    );
  }
  const tag = String(payload.tag_name ?? "");
  if (!tag) {
    throw new Error(
      "GitHub releases response has no tag_name — check the apiUrl points " +
        "at a single release (…/releases/latest or …/releases/tags/<tag>).",
    );
  }
  return {
    tag,
    version: normalizeVersion(tag),
    name: String(payload.name ?? tag),
    publishedAt: String(payload.published_at ?? ""),
    prerelease: Boolean(payload.prerelease),
    htmlUrl: String(payload.html_url ?? ""),
    body: typeof payload.body === "string" ? payload.body : undefined,
    assets: mapAssets(payload.assets, pattern),
    payload,
  };
}

/**
 * Map the GitHub API's asset array into the flat shape the model stores:
 * `name`, `browser_download_url` and `size`, plus the version parsed from the
 * archive name. Non-archive assets (e.g. `checksums.txt`) are kept with no
 * parsed version.
 */
export function mapAssets(
  raw: unknown,
  pattern: string = DEFAULT_ASSET_PATTERN,
): ReleaseAsset[] {
  if (!Array.isArray(raw)) return [];
  const assets: ReleaseAsset[] = [];
  for (const item of raw) {
    const record = item as Record<string, unknown>;
    const name = String(record.name ?? "");
    const url = String(record.browser_download_url ?? "");
    if (!name || !url) continue;
    const parsed = parseAssetName(name, pattern);
    assets.push({
      name,
      url,
      size: typeof record.size === "number" ? record.size : undefined,
      version: parsed?.version,
    });
  }
  return assets;
}

/**
 * The URL for a release's checksums file: an explicit `checksumsUrl` global
 * wins, then the `checksums.txt` asset when present, then a sibling-derived URL
 * (the same directory as any other asset). Returns `null` when nothing is
 * available.
 */
export function checksumsUrlFor(
  assets: ReleaseAsset[],
  name: string = CHECKSUMS_NAME,
  explicit = "",
): string | null {
  const override = explicit.trim();
  if (override) return override;
  // An exact-name match first (the GoReleaser default `checksums.txt`).
  const direct = assets.find((a) => a.name === name);
  if (direct) return direct.url;
  // Then any checksums file, so a version-prefixed name (caddy's
  // `caddy_2.11.4_checksums.txt`) is found without a per-version global. A
  // `.sig`/`.pem`/`.sbom` sidecar of the checksums file is skipped.
  const base = name.replace(/\.[^.]+$/, "").toLowerCase();
  const suffixed = assets.find((a) => {
    const lower = a.name.toLowerCase();
    return lower.endsWith(`${base}.txt`) ||
      (lower.includes(base) && lower.endsWith(".txt") &&
        !/\.(sig|pem|sbom|asc)$/.test(lower));
  });
  if (suffixed) return suffixed.url;
  // Finally derive it from a sibling asset's directory.
  const sibling = assets[0];
  if (!sibling) return null;
  const dir = sibling.url.replace(/\/[^/]+$/, "");
  return dir ? `${dir}/${name}` : null;
}

/** A checksums file parsed into per-asset digests plus their algorithm. */
export interface ParsedChecksums {
  /** `name → hex digest` for every parseable line. */
  sums: Record<string, string>;
  /**
   * The algorithm of the digests found (e.g. `sha256`, `sha512`), or `null`
   * when the file held no parseable line.
   */
  algorithm: string | null;
}

/**
 * Parse a `checksums.txt` body into a digest map, detecting the hash algorithm
 * from the digest lengths. Lines it cannot parse (comments, blanks, `.sig` /
 * `.pem` sidecars that carry no digest) are skipped, so an extra line never
 * fails a verify. Both `sha256sum` (`<hash>  <name>`) and `<hash> *<name>`
 * forms are accepted, and digest lengths of 40/64/96/128 hex are recognised as
 * SHA-1/256/384/512.
 */
export function parseChecksumsDetailed(text: string): ParsedChecksums {
  const sums: Record<string, string> = {};
  const lengths = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-fA-F]{40,128})\s+\*?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    if (!CHECKSUM_ALGORITHMS[digest.length]) continue;
    sums[match[2]] = digest;
    lengths.add(digest.length);
  }
  // Report the strongest algorithm present (a file mixing lengths is unusual).
  const strongest = [...lengths].sort((a, b) => b - a)[0];
  return {
    sums,
    algorithm: strongest ? CHECKSUM_ALGORITHMS[strongest] : null,
  };
}

/** The WebCrypto algorithm name for a digest's hex length, or `null`. */
export function webCryptoAlgorithm(hexLength: number): string | null {
  switch (CHECKSUM_ALGORITHMS[hexLength]) {
    case "sha1":
      return "SHA-1";
    case "sha256":
      return "SHA-256";
    case "sha384":
      return "SHA-384";
    case "sha512":
      return "SHA-512";
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// GitHub release fetch (network)
// ---------------------------------------------------------------------------

/** Build the request headers shared by the releases API and asset downloads. */
export function githubHeaders(
  userAgent: string,
  accept: string,
  token?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Accept": accept,
    "User-Agent": userAgent,
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

/** What a command runner returns: decoded output, exit code, and whether it hit its time limit. */
export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
  timedOut?: boolean;
}

/** A command runner returning decoded stdout/stderr and the exit code. */
export type CommandRunner = (
  bin: string,
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<CommandResult>;

/** How long a timed-out command gets after SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 1_000;

/** A stream read to the end in the background; `cancel` stops reading and keeps what came. */
function collect(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  const done = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch {
      // cancelled or broken pipe: keep what was read
    }
  })();
  const text = () => {
    const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    return new TextDecoder().decode(all);
  };
  const cancel = async () => {
    await reader.cancel().catch(() => {});
    await done;
  };
  return { done, text, cancel };
}

/** Resolves after `ms`; `clear` stops the timer so nothing is left pending. */
function delay(ms: number) {
  let id: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<"timeout">((resolve) => {
    id = setTimeout(() => resolve("timeout"), ms);
  });
  return { promise, clear: () => clearTimeout(id) };
}

/** Signal a command's whole process group, or just the command when that fails. */
function killGroup(child: Deno.ChildProcess, sig: Deno.Signal) {
  try {
    Deno.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      // already gone
    }
  }
}

/**
 * Run a command, capturing stdout/stderr; a missing binary is code 127. Stdin
 * is closed, so a command waiting for input sees end of file.
 *
 * With `timeoutMs`, the command runs in its own process group. If it, or
 * anything it started that still holds its output open, is running when the
 * time is up, the group is sent SIGTERM, then SIGKILL after
 * {@link KILL_GRACE_MS}; the output read so far is kept and the pipes are no
 * longer waited on. The result is code 124 with `timedOut` set.
 */
export async function runCmd(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number } = {},
): Promise<CommandResult> {
  let child: Deno.ChildProcess;
  try {
    // only sources for the host platform and the gh token; argv is fixed by the
    // caller and never shell-interpolated (see README "External commands").
    // swamp-quality-ignore deno-command: `uname` and the optional `gh` CLI are the
    child = new Deno.Command(bin, {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      detached: opts.timeoutMs !== undefined,
    }).spawn();
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      code: 127,
    };
  }
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  const finished = Promise.all([child.status, out.done, err.done]);
  if (opts.timeoutMs === undefined) {
    const [status] = await finished;
    return { stdout: out.text(), stderr: err.text(), code: status.code };
  }
  const limit = delay(opts.timeoutMs);
  const first = await Promise.race([finished, limit.promise]);
  limit.clear();
  if (first !== "timeout") {
    return { stdout: out.text(), stderr: err.text(), code: first[0].code };
  }
  killGroup(child, "SIGTERM");
  const grace = delay(KILL_GRACE_MS);
  const exited = await Promise.race([child.status, grace.promise]);
  grace.clear();
  if (exited === "timeout") {
    killGroup(child, "SIGKILL");
    const last = delay(KILL_GRACE_MS);
    await Promise.race([child.status, last.promise]);
    last.clear();
  } else {
    // The command is gone; make sure nothing it started outlives it.
    killGroup(child, "SIGKILL");
  }
  await out.cancel();
  await err.cancel();
  return {
    stdout: out.text(),
    stderr: `timed out after ${opts.timeoutMs / 1000} s`,
    code: 124,
    timedOut: true,
  };
}

/** Where a resolved token came from — reported to the user, never the value. */
export type TokenSource =
  | "githubToken"
  | "GITHUB_TOKEN"
  | "GH_TOKEN"
  | "gh-cli"
  | "anonymous";

/** A resolved credential: the token (or none) and its source. */
export interface ResolvedToken {
  /** The bearer token, or `undefined` for anonymous access. */
  token?: string;
  /** Which source supplied the token. */
  source: TokenSource;
}

/**
 * Resolve a GitHub token from the local `gh` CLI (`gh auth token`). Returns
 * `undefined` when `gh` is absent or not authenticated. Memoized per process so
 * repeated method calls do not respawn `gh`; pass `fresh` to bypass the cache.
 *
 * Reads the local keyring only — no network request, so it costs nothing
 * against the API rate limit.
 */
let ghTokenCache: string | undefined;
let ghTokenLoaded = false;
export async function ghAuthToken(
  runner: CommandRunner = runCmd,
  fresh = false,
): Promise<string | undefined> {
  if (!fresh && ghTokenLoaded) return ghTokenCache;
  const result = await runner("gh", ["auth", "token"]);
  const token = result.code === 0 ? result.stdout.trim() : "";
  ghTokenCache = token || undefined;
  ghTokenLoaded = true;
  return ghTokenCache;
}

/** Clear the memoized `gh auth token` result (used by tests). */
export function resetGhTokenCache(): void {
  ghTokenCache = undefined;
  ghTokenLoaded = false;
}

/**
 * Resolve the GitHub token for a run, in precedence order:
 *
 *   1. the explicit `githubToken` global (or `--input`);
 *   2. the `GITHUB_TOKEN` environment variable;
 *   3. the `GH_TOKEN` environment variable;
 *   4. the local `gh` CLI (`gh auth token`), when installed and logged in.
 *
 * Returning the source lets the caller tell the user where the token came from
 * (or that the request will be anonymous) without ever printing the value.
 * `env` and `runner` are injectable for testing.
 */
export async function resolveToken(
  explicit?: string,
  opts: { env?: (key: string) => string | undefined; runner?: CommandRunner } =
    {},
): Promise<ResolvedToken> {
  const env = opts.env ?? ((k: string) => Deno.env.get(k));
  const explicitValue = (explicit ?? "").trim();
  if (explicitValue) return { token: explicitValue, source: "githubToken" };
  const githubToken = (env("GITHUB_TOKEN") ?? "").trim();
  if (githubToken) return { token: githubToken, source: "GITHUB_TOKEN" };
  const ghToken = (env("GH_TOKEN") ?? "").trim();
  if (ghToken) return { token: ghToken, source: "GH_TOKEN" };
  const fromCli = await ghAuthToken(opts.runner);
  if (fromCli) return { token: fromCli, source: "gh-cli" };
  return { source: "anonymous" };
}

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

/** Expand a leading `~` to the user's home directory. */
export function expandHome(path: string, home?: string): string {
  const h = home ?? Deno.env.get("HOME") ?? "";
  if (path === "~") return h;
  if (path.startsWith("~/")) return `${h}${path.slice(1)}`;
  return path;
}

/**
 * Map `uname -s` output to a release OS token. The GoReleaser default is
 * capitalised (`Linux`, `Darwin`, …); publishers that differ override the OS
 * token explicitly with the `os` global.
 */
export function mapUnameOs(uname: string): string {
  const s = uname.trim().toLowerCase();
  if (s.startsWith("linux")) return "Linux";
  if (s.startsWith("darwin")) return "Darwin";
  if (
    s.startsWith("windows") || s.startsWith("mingw") || s.startsWith("msys") ||
    s.startsWith("cygwin")
  ) {
    return "Windows";
  }
  if (s.startsWith("freebsd")) return "Freebsd";
  if (s.startsWith("openbsd")) return "Openbsd";
  return "UNKNOWN";
}

/** Map `uname -m` output to a release architecture token, or `unknown`. */
export function mapUnameArch(uname: string): string {
  const a = uname.trim().toLowerCase();
  if (a === "x86_64" || a === "amd64") return "x86_64";
  if (a === "arm64" || a === "aarch64") return "arm64";
  if (a === "armv7l" || a === "armv7" || a === "armhf") return "armv7";
  if (a === "armv6l" || a === "armv6") return "armv6";
  if (a === "i386" || a === "i686") return "i386";
  return "unknown";
}

// ---------------------------------------------------------------------------
// Download + checksum
// ---------------------------------------------------------------------------

/** SHA-256 of a byte array as lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return await digestHex(bytes, "SHA-256");
}

/** Compute a digest of a byte array with the named WebCrypto algorithm. */
export async function digestHex(
  bytes: Uint8Array,
  algorithm: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    algorithm,
    new Uint8Array(bytes),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Added for verified-install (not from github-release-install)
// ---------------------------------------------------------------------------

/**
 * Rust target-triple asset names, as deno publishes them:
 * `deno-aarch64-apple-darwin.zip`, `deno-x86_64-unknown-linux-gnu.zip`.
 * `.sha256sum` and `.bsdiff` siblings do not match, as the extension must end
 * the name.
 */
export const TARGET_TRIPLE_ASSET_PATTERN =
  "^(?<stem>[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*?)-(?<arch>x86_64|aarch64|arm64|armv7|i686|riscv64)-(?<vendor>[a-z]+)-(?<os>darwin|linux|windows|freebsd)(?:-(?<abi>gnu|musl|msvc|gnueabihf))?\\.(?<ext>tar\\.gz|tgz|zip)$";

/**
 * Pick the asset for a platform, trying the GoReleaser pattern, then target
 * triples, then names with no version, and taking the first that selects one.
 */
export function selectAssetAnyPattern(
  assets: ReleaseAsset[],
  opts: Omit<SelectOptions, "pattern">,
): ReleaseAsset | null {
  for (
    const pattern of [
      DEFAULT_ASSET_PATTERN,
      TARGET_TRIPLE_ASSET_PATTERN,
      NO_VERSION_ASSET_PATTERN,
    ]
  ) {
    const found = selectAsset(assets, { ...opts, pattern });
    if (found) return found;
  }
  return null;
}

/** The release asset holding one file's own checksum, `<asset>.sha256sum`. */
export function perFileChecksumAsset(
  assets: ReleaseAsset[],
  assetName: string,
): ReleaseAsset | null {
  return assets.find((a) => a.name === `${assetName}.sha256sum`) ?? null;
}
