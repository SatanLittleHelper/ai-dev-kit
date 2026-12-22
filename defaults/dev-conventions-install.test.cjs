// Covers the merge engine against the kit defaults (the `sidecar` block) and the installer
// script's .gitignore handling for .claude/dev-conventions.local.json.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("node:child_process");
const { merge } = require("./merge-dev-conventions.cjs");

const DEFAULTS = path.join(__dirname, "dev-conventions.defaults.json");
const INSTALLER = path.join(__dirname, "install-dev-conventions.sh");
const LOCAL_ENTRY = ".claude/dev-conventions.local.json";
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dc-")), ".claude", "dev-conventions.json");
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const countLine = (text, line) => text.split(/\r?\n/).filter((l) => l === line).length;

test("creates the file with the sidecar defaults when missing", () => {
  const t = tmp();
  const added = merge(DEFAULTS, t);
  const cfg = read(t);
  assert.ok(added.length > 0);
  assert.deepStrictEqual(Object.keys(cfg.sidecar).sort(), ["profile", "profiles"]);
  assert.deepStrictEqual(Object.keys(cfg.sidecar.profiles).sort(), ["codex", "local"]);
  assert.strictEqual(cfg.sidecar.profile, "codex");
  assert.strictEqual(cfg.sidecar.profiles.codex.agent, "codex");
  assert.strictEqual(cfg.sidecar.profiles.local.provider.envKey, "LOCAL_LLM_API_KEY");
});

test("an empty project ends up with the full defaults block verbatim", () => {
  const t = tmp();
  merge(DEFAULTS, t);
  assert.deepStrictEqual(read(t).sidecar, read(DEFAULTS).sidecar);
});

test("never writes a secret: only an env var name, no key material", () => {
  const t = tmp();
  merge(DEFAULTS, t);
  assert.ok(!/api[_-]?key"\s*:\s*"/i.test(fs.readFileSync(t, "utf8")));
});

test("keeps unrelated keys and does not overwrite a project's own sidecar values", () => {
  const t = tmp();
  fs.mkdirSync(path.dirname(t), { recursive: true });
  fs.writeFileSync(t, JSON.stringify({
    ticketPrefix: "ABC",
    sidecar: { profile: "local", profiles: { local: { agent: "codex", model: "my-model" } } },
  }));
  const added = merge(DEFAULTS, t);
  const cfg = read(t);
  assert.strictEqual(cfg.ticketPrefix, "ABC");
  assert.strictEqual(cfg.sidecar.profile, "local", "existing profile choice must not be overwritten");
  assert.strictEqual(cfg.sidecar.profiles.local.model, "my-model", "existing model must not be overwritten");
  assert.ok(cfg.sidecar.profiles.codex, "missing codex profile is added");
  assert.ok(!added.includes("sidecar.profile"));
  assert.ok(!added.includes("sidecar.profiles.local.model"));
});

test("is idempotent", () => {
  const t = tmp();
  merge(DEFAULTS, t);
  const before = fs.readFileSync(t, "utf8");
  assert.deepStrictEqual(merge(DEFAULTS, t), []);
  assert.strictEqual(fs.readFileSync(t, "utf8"), before);
});

test("malformed JSON is reported and the file is left untouched", () => {
  const t = tmp();
  fs.mkdirSync(path.dirname(t), { recursive: true });
  fs.writeFileSync(t, "{ not json");
  assert.throws(() => merge(DEFAULTS, t), /not valid JSON/);
  assert.strictEqual(fs.readFileSync(t, "utf8"), "{ not json");
});

// install-dev-conventions.sh runs from the project root (git toplevel); the shell tests mirror
// the repo's install-script pattern (rules/hooks/install-*.test.mjs).
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dci-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}
const install = (cwd) => spawnSync("bash", [INSTALLER], { cwd, encoding: "utf8" });

test("installer adds the sidecar block and gitignores the local config", () => {
  const dir = repo();
  const run = install(dir);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /added sidecar/);
  const cfg = read(path.join(dir, ".claude", "dev-conventions.json"));
  assert.deepStrictEqual(cfg.sidecar, read(DEFAULTS).sidecar);
  const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  assert.equal(countLine(gi, LOCAL_ENTRY), 1);
});

test("installer keeps the gitignore entry exactly once across reruns", () => {
  const dir = repo();
  assert.equal(install(dir).status, 0);
  assert.equal(install(dir).status, 0);
  const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  assert.equal(countLine(gi, LOCAL_ENTRY), 1);
});

test("installer appends to an existing .gitignore without touching its content", () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n");
  assert.equal(install(dir).status, 0);
  const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  assert.ok(gi.startsWith("node_modules\n"));
  assert.equal(countLine(gi, LOCAL_ENTRY), 1);
});

test("installer does not corrupt a .gitignore whose last line has no trailing newline", () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules");
  assert.equal(install(dir).status, 0);
  const gi = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  assert.equal(countLine(gi, "node_modules"), 1, "node_modules stays its own line");
  assert.equal(countLine(gi, LOCAL_ENTRY), 1);
});

test("installer never reads or writes dev-conventions.local.json", () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  const local = path.join(dir, LOCAL_ENTRY);
  fs.writeFileSync(local, JSON.stringify({ sidecar: { profile: "local" } }));
  assert.equal(install(dir).status, 0);
  assert.strictEqual(
    fs.readFileSync(local, "utf8"),
    JSON.stringify({ sidecar: { profile: "local" } }),
    "the personal file must stay byte-identical",
  );
});

test("adds the default review.hide globs when the review block is missing", () => {
  const t = tmp();
  merge(DEFAULTS, t);
  const hide = read(t).review.hide;
  assert.deepStrictEqual(Object.keys(hide).sort(), ["docs", "generated", "lockfiles", "roadmap", "tests"]);
  assert.strictEqual(read(t).review.context, 15);
});

test("keeps an existing review.hide set and adds only the missing categories", () => {
  const t = tmp();
  fs.mkdirSync(path.dirname(t), { recursive: true });
  fs.writeFileSync(t, JSON.stringify({ review: { hide: { tests: ["custom/**"], docs: false } } }));
  merge(DEFAULTS, t);
  const hide = read(t).review.hide;
  assert.deepStrictEqual(hide.tests, ["custom/**"]);
  assert.strictEqual(hide.docs, false);
  assert.ok(Array.isArray(hide.lockfiles) && hide.lockfiles.length > 0);
});

test("never adds the features.forgejoPrReview flag", () => {
  const t = tmp();
  merge(DEFAULTS, t);
  assert.strictEqual(read(t).features, undefined);
  assert.ok(!fs.readFileSync(t, "utf8").includes("forgejoPrReview"));
});

function installed(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dc-git-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  if (initial !== undefined) fs.writeFileSync(path.join(dir, ".gitignore"), initial);
  const install = () => assert.strictEqual(spawnSync("bash", [INSTALLER], { cwd: dir }).status, 0);
  install();
  return { dir, install };
}

test("I3: план шага игнорируется, спека нет", () => {
  const { dir } = installed();
  const step = path.join(dir, "docs/rm/steps/a");
  fs.mkdirSync(step, { recursive: true });
  fs.mkdirSync(path.join(dir, "tmp"));
  for (const name of ["2026-01-01-a-design.md", "2026-01-01-K-1-a.md", "2026-01-01-K-1-a-tests.md"]) fs.writeFileSync(path.join(step, name), "x");
  fs.writeFileSync(path.join(dir, "tmp/note.md"), "x");
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf8" }).stdout;
  assert.match(status, /a-design\.md/);
  assert.doesNotMatch(status, /K-1-a|tmp\//);
});

test("I4: повторная установка не меняет .gitignore", () => {
  for (const initial of [undefined, "node_modules"]) {
    const { dir, install } = installed(initial);
    const first = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    install();
    assert.strictEqual(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), first);
    if (initial) assert.strictEqual(countLine(first, initial), 1);
  }
});
