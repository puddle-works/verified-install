# 2. Check attestations when they exist; every known type must verify

## Status

Accepted, 2026-11-29 (spec version 3 of Capture request #140, "every known type
must verify").

## Context

Many releases now carry GitHub attestations, but many do not, and a release can
carry several kinds at once: SLSA build provenance, GitHub release
attestations, and others such as SPDX SBOMs that say nothing about where the
bytes came from. Repositories also get renamed (steveyegge/beads is now
gastownhall/beads), and attestations live under the current name. A lookup can
fail for reasons unrelated to the asset, such as a rate limit.

## Decision

- Attestations are looked up by the asset's SHA-256, whatever algorithm the
  checksums file used, under the repository's current name taken from the
  release's page URL. The lookup asks for 100 per page.
- None found (404 or an empty list): the record says `none` and the install
  goes on. The spec asks for an attestation when one is available, not always.
- Found: every SLSA provenance attestation is checked with `gh attestation
  verify` and every release attestation with `gh release verify-asset`, each
  against the current repository name. All of them must pass; one passing type
  does not cover another that fails.
- Other types are recorded in `attestationTypes` but decide nothing. A file
  whose attestations are all of unknown types is refused, since something was
  attested that this cannot check.
- A lookup that fails for any other reason refuses the install. It is never
  taken to mean "none".

## Consequences

- Verification needs `gh` signed in.
- New attestation types are refused until this extension learns them, which
  is the safe direction.
- More than 100 attestations for one file would not all be seen; no real
  release comes close.
