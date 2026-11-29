/**
 * Tests for the recipe workflow and the manifest: the recipe is read the way
 * @puddleworks/recipes reads a pack's workflow (one model_method step, its
 * inputs fed only by declared captures that pass the engine's shapes), its
 * pattern is held to the whole turn ignoring case, and its answer is rendered
 * from a `result` the way the engine renders it.
 *
 * Run with: make test
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { parse } from "jsr:@std/yaml@1";
import type { InstallRecord } from "./verified_install.ts";

const root = new URL("../../", import.meta.url);
const read = async (path: string) =>
  parse(await Deno.readTextFile(new URL(path, root))) as Record<
    string,
    unknown
  >;

const REQUEST =
  "http://127.0.0.1:3002/requests/377b1276-cf00-4f5f-a59f-99a588961f57";

/** The engine's input shapes (@puddleworks/recipes, _lib/config.ts). */
const SHAPES: Record<string, RegExp> = {
  int: /^\d{1,9}$/,
  repo: /^[\w.-]+\/[\w.-]+$/,
  word: /^[\w.-]{1,64}$/,
};

interface Recipe {
  id: string;
  extension: string;
  pattern: string;
  dataName: string;
  inputs: Record<string, { capture: number; as: string }>;
  each: { path: string; line: string };
  template: string;
  empty: string;
  source: { url: string; version: number };
}

async function recipe() {
  const wf = await read("workflows/workflow-verified-install-recipe.yaml");
  const tags = wf.tags as Record<string, string>;
  const r = JSON.parse(tags.puddlerouterRecipe) as Recipe;
  const steps =
    (wf.jobs as Array<{ steps: Array<{ task: Record<string, unknown> }> }>)
      .flatMap((j) => j.steps);
  const whole = new RegExp(`^(?:${r.pattern})$`, "i");
  return { wf, tags, r, steps, whole };
}

/** The captures a turn gives, by input name, checked against their shapes. */
function captures(r: Recipe, whole: RegExp, text: string) {
  const m = whole.exec(text);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const [name, { capture, as }] of Object.entries(r.inputs)) {
    const value = m[capture];
    assert(SHAPES[as].test(value), `${name} "${value}" is not a ${as}`);
    out[name] = value;
  }
  return out;
}

function fill(template: string, data: Record<string, unknown>): string {
  return template.replace(
    /\{([\w.]+)\}/g,
    (_w, k: string) => String(data[k] ?? ""),
  );
}
function render(r: Recipe, attrs: Record<string, unknown>): string {
  const list = attrs[r.each.path] as Array<Record<string, unknown>>;
  if (list.length === 0) return r.empty;
  const lines = list.map((i) => fill(r.each.line, i)).join("\n");
  return fill(r.template, { ...attrs, count: list.length, lines });
}

Deno.test("the recipe: one run step on verified-install-model, fed only by its two captures", async () => {
  const { wf, tags, r, steps } = await recipe();
  assertEquals(wf.name, "@puddleworks/verified-install-recipe");
  assert(tags.maxReruns && tags.maxWallClock);
  assertEquals(r.id, "verified-install");
  assertEquals(r.extension, "@puddleworks/verified-install");
  assertEquals(r.dataName, "result");
  assertEquals(r.inputs, {
    repo: { capture: 1, as: "repo" },
    tag: { capture: 2, as: "word" },
  });
  assertEquals(r.each, { path: "items", line: "{line}" });
  assertEquals(r.empty, "Nothing was installed.");
  assertEquals(r.source, { url: REQUEST, version: 3 });
  assertEquals(steps.length, 1);
  assertEquals(steps[0].task, {
    type: "model_method",
    modelIdOrName: "verified-install-model",
    methodName: "run",
    inputs: { repo: "${{ inputs.repo }}", tag: "${{ inputs.tag }}" },
  });
});

Deno.test("the recipe matches the agreed phrases and their variants", async () => {
  const { r, whole } = await recipe();
  const cases: Array<[string, string, string]> = [
    ["install steveyegge/beads v1.3.4", "steveyegge/beads", "v1.3.4"],
    ["install denoland/deno v2.9.7", "denoland/deno", "v2.9.7"],
    ["Install denoland/deno v2.9.7.", "denoland/deno", "v2.9.7"],
    ["install cli/cli v2.60.1?", "cli/cli", "v2.60.1"],
    ["install caddyserver/caddy v2.11.4!", "caddyserver/caddy", "v2.11.4"],
  ];
  for (const [text, repo, tag] of cases) {
    assertEquals(captures(r, whole, text), { repo, tag }, text);
  }
});

Deno.test("the recipe leaves other turns alone", async () => {
  const { whole } = await recipe();
  for (
    const text of [
      "",
      "install beads",
      "install steveyegge/beads",
      "please install steveyegge/beads v1.3.4",
      "install steveyegge/beads v1.3.4 into /tmp",
      "uninstall steveyegge/beads v1.3.4",
      "install the latest deno",
      "how do I install denoland/deno v2.9.7?",
    ]
  ) {
    assertEquals(whole.test(text), false, text);
  }
});

Deno.test("the answer is the record's line, installed or refused", async () => {
  const { r } = await recipe();
  const line =
    "Installed bd from steveyegge/beads v1.3.4 into ~/.local/bin: checksum verified (sha256), attestation verified, bd version 1.3.4.";
  const installed = { line } as Partial<InstallRecord>;
  assertEquals(render(r, { items: [installed] }), line);
  const refused = {
    line: "Nothing was installed: denoland/deno has no release tagged v0.",
  } as Partial<InstallRecord>;
  assertEquals(render(r, { items: [refused] }), refused.line);
  assertEquals(render(r, { items: [] }), "Nothing was installed.");
});

Deno.test("the manifest lists the recipe, labels it, and ships the copied code's licence", async () => {
  const m = await read("manifest.yaml");
  assert(
    (m.workflows as string[]).includes("workflow-verified-install-recipe.yaml"),
  );
  const labels = m.labels as string[];
  assert(labels.includes("puddlerouter-recipe"));
  assert(labels.includes("effects-write"));
  assert(!labels.includes("effects-read"));
  assert(
    (m.additionalFiles as string[]).some((f) =>
      f.endsWith("LICENSE-github-release-install.txt")
    ),
  );
});
