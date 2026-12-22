# 1. Require a checksum the release publishes

## Status

Accepted, 2026-11-29 (spec version 3 of Capture request #140).

## Context

An install is only as trustworthy as the thing its bytes are checked against.
GitHub lists a per-asset `digest` for every release file, but GitHub computes
it from whatever was uploaded, so it proves nothing about what the project
meant to ship. Releases publish their own checksums in different ways: one
`checksums.txt` (or a version-prefixed name), or a `<file>.sha256sum` per file,
with SHA-1, SHA-256, SHA-384 or SHA-512.

## Decision

An asset is installed only when a checksum for it appears in a file the
release itself publishes, and the downloaded bytes match it. GitHub's
per-asset digest is never used as a fallback. A release with no checksum for
the chosen file, or a checksums file that does not list it, is refused.

## Consequences

- Releases that publish no checksums cannot be installed with this extension,
  even when they are otherwise sound. That is listed as out of scope.
- The algorithm is taken from the checksum's length, so all four common
  algorithms work without configuration.
- A mismatch refuses the install and reports the expected and actual values.
