# 4. Time limits on external commands

## Status

Accepted, 2026-12-22 (first code review, finding C1-2; tightened after the
second review, finding M2).

## Context

The extension runs `gh attestation verify`, `gh release verify-asset` and,
after installing, the binary's own version command. None had a time limit and
all inherited stdin. A binary that starts a REPL or a server on `--version`,
or waits for input, would hang the method until the workflow's wall-clock
limit, after the install had already happened.

## Decision

- Every command runs with stdin closed.
- A command with a time limit runs in its own process group. When the time is
  up, the whole group is sent SIGTERM, then SIGKILL after one second if it is
  still there, and the group is sent SIGKILL even when the command itself has
  gone, so a child it forked cannot keep running. Output read so far is kept,
  and the pipes are no longer waited on, so a child that holds them open
  cannot delay the result.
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
- A timed-out command returns within its limit plus about two seconds, even
  when it ignores SIGTERM or forks children.
- Signalling the process group needs Deno's unrestricted run permission
  (`--allow-run` with no list). Where only named commands may run, Deno
  refuses the group signal; the command itself is still killed and the result
  still returns on time, but a child it forked can be left running.
- A child that starts its own process group escapes the group signal.
- A command that exits normally within its limit is never timed out, so a
  daemon it started in the background keeps running after the run. The group
  is only signalled when the time limit is hit.
