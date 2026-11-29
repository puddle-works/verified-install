<!-- BEGIN swamp managed section - DO NOT EDIT -->
# Swamp

This repository is managed with [swamp](https://github.com/swamp-club/swamp).

## Rules

1. **Search before you build.** When automating AWS, APIs, or any external service: (a) search community extensions with `swamp extension search <query>` — prefer `@swamp/*` official extensions first, (b) search local/installed types with `swamp behavior type search <query>`, (c) if a community extension exists, install it with `swamp extension pull <package>` instead of building from scratch, (d) extend an existing type if it covers the domain but lacks the method you need, (e) only create a custom extension behavior in `extensions/models/` as a last resort. Use the `swamp` skill for guidance. The `command/shell` behavior is ONLY for ad-hoc one-off shell commands, NEVER for wrapping CLI tools or building integrations.
2. **Extend, don't be clever.** When a behavior covers the domain but lacks the method you need, extend it with `export const extension` — don't bypass it with shell scripts, CLI tools, or multi-step hacks. One method, one purpose. Use `swamp behavior type describe <type> --json` to check available methods.
3. **Use the data model.** Once data exists in a behavior (via `lookup`, `start`, `sync`, etc.), reference it with CEL expressions. Don't re-fetch data that's already available.
4. **CEL expressions everywhere.** Wire behaviors together with CEL expressions. Always prefer `data.latest("<name>", "<dataName>").attributes.<field>` over the deprecated `model.<name>.resource.<spec>.<instance>.attributes.<field>` pattern.
5. **Verify before destructive operations.** Always `swamp behavior get <name> --json` and verify resource IDs before running delete/stop/destroy methods.
6. **Prefer fan-out methods over loops.** When operating on multiple targets, use a single method that handles all targets internally (factory pattern) rather than looping N separate `swamp behavior run` calls against the same behavior. Multiple parallel calls against the same behavior contend on the per-behavior lock, causing timeouts. A single fan-out method acquires the lock once and produces all outputs in one execution. Check `swamp behavior type describe` for methods that accept filters or produce multiple outputs.
7. **Extension npm deps are bundled; pin them.** Swamp's bundler inlines all npm packages (except zod) into extension bundles at bundle time. When the extension has a `deno.json`, the `deno.lock` beside it decides which versions are bundled; otherwise the registry's current release does. Always pin explicit versions in `npm:` and `jsr:` import specifiers (e.g., `npm:lodash-es@4.17.21`) — `swamp extension push` warns on unpinned and range specifiers.
8. **Reports for reusable data pipelines.** When the task involves building a repeatable pipeline to transform, aggregate, or analyze behavior output (security reports, cost analysis, compliance checks, summaries), create a report extension. Use the `swamp` skill for guidance.
9. **"Workflow" means a swamp workflow.** In this repository the word "workflow" (and "create/run/execute/validate/debug workflow", "automate", "orchestrate", "automated/nightly job") refers to a swamp workflow — a declarative YAML DAG of behavior-method steps authored via `swamp workflow create`. Load and follow the `swamp` skill for these requests. Do NOT interpret these as a request to build an agent task list, spin up worktrees, or schedule a cron/remote agent. Only use those orchestration mechanisms when the user explicitly names one (e.g. "task list", "subagent", "worktree", "cron", "remote agent") or explicitly asks you to do the work yourself step by step rather than author a swamp workflow.
10. **Use swamp, don't bypass it.** Always work through swamp commands — don't go around them with raw shell tools. Use `swamp data query` to find data, not `grep`/`find` on `.swamp/` files. Use behavior methods to interact with resources, not `curl`/`aws`/`gcloud`/`kubectl` when a behavior type already wraps that API — check with `swamp behavior type search`. Use `swamp help` for CLI discovery, not guesswork. Composing with swamp output is fine (e.g. piping `--json` through `jq`) — the anti-pattern is bypassing swamp entirely.
11. **Inspect reports after failures.** When a behavior method or workflow run fails, inspect its generated reports before retrying or changing definitions. Reports run even on failure and capture structured diagnostics — error messages, execution status, arguments, and data output pointers. Use `swamp report get @swamp/method-summary --model <model> --json` for method failures or `swamp report get @swamp/workflow-summary --workflow <workflow> --json` for workflow failures. Run `swamp help report get` to confirm current retrieval syntax.

## Skills

**IMPORTANT:** Always load swamp skills, even when in plan mode. The skills provide
essential context for working with this repository.

- `swamp` - Swamp CLI — behaviors, workflows, data, vaults, extensions, publishing, repos, reports, issues, and troubleshooting
- `swamp-getting-started` - Interactive onboarding for new swamp users

## Getting Started

If you were asked to read a task brief under `tasks/` (a file whose first
line is `<!-- swamp start brief v1 -->`), read that brief, then invoke the
`swamp-getting-started` skill and follow it from its brief entry point.

If the user is new to swamp or asks to get started, or a swamp command you
run shows this repository has no behaviors yet, invoke the
`swamp-getting-started` skill. It checks for existing behaviors itself and walks
new users through an interactive onboarding tutorial.

Otherwise, use the `swamp` skill to work with swamp behaviors.

## Commands

Use `swamp --help` to see available commands. For a machine-readable JSON
schema of the CLI (commands, options, arguments) intended for agent
consumption, run `swamp help [<command>...]` — e.g. `swamp help` returns
the full tree, and `swamp help behavior run` scopes to a subtree.

Behaviors (formerly models) are managed with `swamp behavior` — e.g.
`swamp behavior run <name> <method>` (or
`swamp behavior run @<type> <method> <name>` to run against a type
directly). Every `swamp model …` spelling remains supported.
<!-- END swamp managed section -->

## Puddle repo

This repo is a puddle made from `puddle-works/puddle-template` ([ADR-004][adr]).
It holds one puddle: one extension with one bounded purpose.

- `make test` runs every test in `extensions/models/`. One of them checks that
  each workflow is a `workflow-*.yaml` file with its own UUID `id`; swamp skips
  any other file without a word.
- `make contracts-check` and `make guardrails-check` run the shared checks from
  puddle-tooling. Every workflow in `workflows/` needs `maxReruns` and
  `maxWallClock` tags, and a workflow that reads another model's data with
  `data.latest` needs an entry in `contracts.ts`.
- `make publish VISIBILITY=private DRY_RUN=1` runs the publish dry run. Never
  push with `--yes`; `VISIBILITY` must equal `visibility:` in `manifest.yaml`.
- Review reports live in `swamp-extension-review/` and are committed with the
  version they review. `.claude/settings.json` asks before each adversarial
  review round starts, since a round costs a fresh agent: a build has two at
  most, publish included, as Factory's `round` counts them.
- `example.ts`, its test and `workflows/workflow-example.yaml` are
  placeholders. Replace them; do not extend them.
- A web UI is Preact rendered on the server, written with `h()` in `.ts`,
  because the swamp registry rejects `.tsx`. Capture's page works this way
  ([ADR-006][ui]).

[adr]: https://github.com/puddle-works/puddleworks-apps/blob/main/docs/adr/ADR-004-one-repo-per-puddle.md
[ui]: https://github.com/puddle-works/puddleworks-capture/blob/main/docs/adr/ADR-006-preact-on-the-server.md

<!-- BEGIN puddleworks-factory app section -->
# verified-install

Install a pinned CLI with verification. Built by puddleworks-factory from the app spec `verified-install`;
the specification below was agreed before it was handed over.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/377b1276-cf00-4f5f-a59f-99a588961f57), version 2, hash `1d8ebc349715d9a9870abb50ad53cb550c92f3b4f78f1dae11fc05c3c4953ab9`.

## Bounded purpose

Install a CLI from a GitHub repository's release at an exact tag, only after its checksum matches and its GitHub attestation, when one exists, verifies, and record what was installed.

## Inputs (the run form)

- `repo` (string, required) — The GitHub repository, as owner/name, whose release holds the CLI.
- `tag` (string, required) — The exact release tag, such as v1.3.4. latest and version ranges are refused.
- `assetName` (string, empty) — The release file to install. Blank picks the file for this machine's OS and architecture.
- `binary` (string, empty) — The binary to install from the file. Blank uses the repository's name.
- `installDir` (string, `"~/.local/bin"`) — Where the binary is installed, with mode 755.
- `versionArgs` (string, `"--version"`) — The arguments that make the installed binary print its version.

## Settings (set once per model instance)

None.

## Output

One install record: repository, tag, file name, checksum and its algorithm, attestation result (verified or none found), install path, the binary's version output and the time. A refused install records why and installs nothing.

## Out of scope

- Installing from "latest" or choosing a version automatically
- Install scripts such as swamp.club's install.sh
- Package managers (npm, Homebrew, apt) and npm provenance
- Releases with no checksums file: they are refused, not installed
- Private repositories needing extra credentials beyond gh's sign-in
- Uninstalling or upgrading on a schedule

Anything on this list, or anything beyond the purpose above, needs a new
spec. Do not add it here, and do not add permissions or secrets the
settings above do not name.

## How it is built

- `extensions/models/verified_install.ts`: `run` does the whole install in one
  method (the recipe calls one method), through a `Deps` object (fetch, the API
  base, a command runner, platform, home, token) that tests replace. It never
  throws: a refusal is a record with `refused: true` and a `line`.
- `extensions/models/_lib/github_release.ts`: helpers copied from
  @svendowideit/github-release-install at f75d2dd (MIT, attributed in the
  file). Keep the copied part as it is; additions go in the marked section at
  the end. The GitHub API's per-asset digest was removed on purpose: never
  use it as a checksum.
- Every known attestation type present must verify (decided with the outcome
  owner). Attestations are looked up by SHA-256 whatever the checksums file
  uses, under the repo's current name from the release's `html_url`.
- Tests: `install_test.ts` (one or more per acceptance criterion, fixtures
  shaped like the real beads v1.3.4 and deno v2.9.7 releases),
  `recipes_test.ts` (the recipe tag as the engine reads it), and the generated
  `verified_install_test.ts`. They need `--allow-read --allow-write`.

## Recipe

`workflows/workflow-verified-install-recipe.yaml` answers these agreed phrases
by calling `run` with `repo` and `tag` only (the other inputs take their
defaults, so it installs into `~/.local/bin`):

- "install steveyegge/beads v1.3.4": Installed bd from steveyegge/beads v1.3.4 into ~/.local/bin: checksum verified, the attestation result, and bd's version output.
- "install denoland/deno v2.9.7": Installed deno from denoland/deno v2.9.7 into ~/.local/bin: checksum verified, the attestation result, and deno's version output.

Each answer is the record's `line`. The manifest labels it `effects-write`, so
the router asks before it runs. A recipe has 10 s; each phrase downloads
40–50 MB and verifies an attestation, which the outcome owner chose to time
for real rather than redesign.

<!-- END puddleworks-factory app section -->
