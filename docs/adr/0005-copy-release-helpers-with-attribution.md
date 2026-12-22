# 5. Copy the release helpers with attribution

## Status

Accepted, 2026-11-29 (option (c) for Capture request #140).

## Context

@svendowideit/github-release-install already has working code for reading
releases, choosing an asset for the platform, finding checksums files and
resolving a GitHub token. Depending on it as an extension would tie this
extension's security checks to another collective's release schedule and
behaviour, and it installs without the attestation and exact-tag rules this
extension needs.

## Decision

Copy those helpers, at commit f75d2dd, into
`extensions/models/_lib/github_release.ts` under their MIT licence, kept in
`extensions/models/_lib/LICENSE-github-release-install.txt` and credited in the
README. Changes to the copy (time limits, closed stdin) are made here, and the
install rules live in `verified_install.ts`.

## Consequences

- Fixes upstream are not picked up automatically; they have to be compared
  and copied by hand.
- Known quirks of the copy, such as patterns that accept a bare `.gz`, are
  handled in this extension's code (see ADR 3) rather than by editing the
  patterns.
