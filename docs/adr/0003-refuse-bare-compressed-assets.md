# 3. Refuse bare compressed assets

## Status

Accepted, 2026-12-22 (first code review, finding C1-1).

## Context

The asset-name patterns copied from @svendowideit/github-release-install
accept a bare `.gz` extension, so a release shipping
`tool_1.0_linux_amd64.gz` could be chosen for the platform. The installer only
unpacks `.tar.gz`, `.tgz` and `.zip` and installs anything else as a raw
binary. A gzip file would have been installed, mode 755, as a binary that
cannot run, and recorded as installed.

## Decision

Only `.tar.gz`, `.tgz` and `.zip` are unpacked. Any other file is installed as
it is, except a compressed or packaged file, which is refused with a reason
that suggests naming another file with `assetName`: `.gz`, `.bz2`, `.xz`,
`.zst`, `.lz4`, `.lzma`, `.lz`, `.Z`, `.7z`, `.rar`, `.tar`, and the package
and disk-image formats `.deb`, `.rpm`, `.dmg`, `.pkg`, `.msi`, `.apk` and
`.AppImage` (matched without regard to case). This applies whether the file
was named or picked automatically. The copied patterns are left unchanged, so
the refusal sits in one place. The list was widened after the second code
review (finding L3).

## Consequences

- Releases that ship only bare compressed binaries cannot be installed.
  Decompressing them could be added later as a separate decision.
- The refusal happens after the checksum and attestation checks, so the
  record still shows what was verified before it stopped, and nothing is
  written to the install directory.
