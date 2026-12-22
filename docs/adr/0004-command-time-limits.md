# 4. Time limits on external commands

## Status

Accepted, 2026-12-22 (first code review, finding C1-2).

## Context

The extension runs `gh attestation verify`, `gh release verify-asset` and,
after installing, the binary's own version command. None had a time limit and
all inherited stdin. A binary that starts a REPL or a server on `--version`,
or waits for input, would hang the method until the workflow's wall-clock
limit, after the install had already happened.

## Decision

- Every command runs with stdin closed.
- The version command gets 10 seconds. One that runs longer is stopped and its
  `versionOutput` says it did not finish in time. The install is kept: by
  then the checksum and attestations have been verified and the file is in
  place, and the version output only describes it.
- Each `gh` attestation check gets 2 minutes. A check that times out counts as
  not verified, so the install is refused before anything is installed. A
  verification that cannot finish is never taken as a pass.

## Consequences

- A binary that prints its version slowly, beyond 10 seconds, is recorded as
  timed out even though it works.
- A slow network or Sigstore outage longer than 2 minutes refuses installs
  that have attestations.
- Stopping uses SIGTERM; a command that ignores it can still delay the run.
