# Change plan: verified-install, spec version 2 to 3

Request: http://127.0.0.1:3002/requests/377b1276-cf00-4f5f-a59f-99a588961f57

Why it changed: A recipe calls one method, so the method must download the release itself. It reuses @svendowideit/github-release-install by copying its release, asset and checksum helpers with attribution under their MIT licence, rather than importing them from a URL (which blocks a public release) or composing a workflow (which no recipe can call).

## What changed

- constraints, added: Reuses the release, asset-selection and checksum code of @svendowideit/github-release-install (MIT), copied with attribution and its licence, rather than writing its own
- constraints, removed: Builds on @svendowideit/github-release-install for resolving the release, picking the asset and verifying the checksum, rather than reimplementing them

## What it affects

- constraints: Check the code meets each constraint, and add tests where one can be tested.

## Every revision

- Agree with the user any change to inputs, settings, output or delivery in spec/app-spec.json; do not guess.
- Update the app's section of CLAUDE.md (purpose, inputs, settings, out of scope) and the README to match.
- Bump the manifest's version.
- Change the finished code only where this plan says; keep everything else as it is.
