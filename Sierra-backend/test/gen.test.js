const test = require("node:test");
const assert = require("node:assert/strict");
global.__SIERRA_LOCAL_MODE__ = true;
const { v4: uuid } = require("uuid");
const { parseFiles, safePath } = require("../src/gen/fileFormat");
const { validatePlan, makePlan } = require("../src/gen/planner");
const { guardTests } = require("../src/gen/repair");
const { run, isAllowed, cleanEnv } = require("../src/gen/toolchain");
const { runGenPipeline } = require("../src/gen/pipeline");
const { Project, ProjectFile } = require("../src/models");

const { PLAN, SERVER, block, scripted } = require("./fake-llm");
async function newProject(requirement = "Items API with create and list") {
  return Project.create({ projectId: uuid(), name: "t", requirement, techStack: { stack: "auto" } });
}

test("file format: parses blocks, rejects traversal and secrets, flags truncation", () => {
  const r = parseFiles("noise\n=== FILE: a/b.js ===\n1\n=== END FILE ===\n=== FILE: ../x ===\n2\n=== END FILE ===\n=== FILE: .env ===\nS=1\n=== END FILE ===\n=== FILE: .env.example ===\nS=\n=== END FILE ===\n=== FILE: c.py ===\n```python\nprint(1)\n```\n=== END FILE ===\n=== FILE: d.txt ===\nabc");
  assert.deepEqual(Object.keys(r.files).sort(), [".env.example", "a/b.js", "c.py"]);
  assert.equal(r.files["c.py"], "print(1)\n");
  assert.equal(r.truncated, true);
  assert.ok(r.problems.some((p) => /unsafe path: \.\.\/x/.test(p)));
  for (const bad of ["/etc/passwd", "a/../b", "C:/x", "a\\b", "node_modules/x/y.js", ".git/config", "a b.js", ""]) assert.equal(safePath(bad), null, bad);
});

test("plan validation: allow-listed executables only, tests required, probes sane", () => {
  const ok = validatePlan(PLAN);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.plan.testFiles, ["test/items.test.js"]);
  const bad = validatePlan({ ...PLAN, install: [["rm", "-rf", "/"]], test: [], files: [{ path: "../evil" }] });
  assert.ok(bad.errors.some((e) => /not allowed/.test(e)));
  assert.ok(bad.errors.some((e) => /test is required/.test(e)));
  assert.ok(bad.errors.some((e) => /unsafe/.test(e)));
  assert.ok(validatePlan({ ...PLAN, files: PLAN.files.filter((f) => !/test/.test(f.path)) }).errors.some((e) => /at least one test file/.test(e)));
  assert.ok(validatePlan({ ...PLAN, probes: [{ method: "TRACE", path: "/x", expectStatus: 200 }] }).errors.length);
});

test("planner sends validation errors back to the LLM and retries", async () => {
  let n = 0;
  const llm = { json: async ({ prompt }) => { n++; if (n === 1) return { ...PLAN, test: [] }; assert.match(prompt, /test is required/); return PLAN; } };
  const r = await makePlan({ llm, requirement: "x", toolchains: ["node"] });
  assert.equal(r.attempts, 2);
});

test("runner: refuses non-allow-listed commands, scrubs secrets from the environment", async () => {
  assert.equal(isAllowed("rm"), false);
  assert.equal(isAllowed("node"), true);
  assert.match((await run(["rm", "-rf", "/tmp/nothing"])).output, /refused/);
  process.env.GEMINI_API_KEY = "secret-key-123"; process.env.MONGODB_URI = "mongodb://x";
  const r = await run(["node", "-e", "console.log(String(process.env.GEMINI_API_KEY)+String(process.env.MONGODB_URI))"]);
  delete process.env.GEMINI_API_KEY; delete process.env.MONGODB_URI;
  assert.equal(r.output.trim(), "undefinedundefined");
  assert.equal(cleanEnv().CI, "1");
  const t = await run(["node", "-e", "setTimeout(()=>{},60000)"], { timeoutMs: 600 });
  assert.equal(t.timedOut, true);
});

test("repair guard refuses to gut tests", () => {
  const before = { "test/a.test.js": 'test("a",()=>{expect(1).toBe(1)});test("b",()=>{expect(2).toBe(2)});', "src/x.js": "1" };
  const r = guardTests(before, { "test/a.test.js": "// removed", "src/x.js": "2" });
  assert.deepEqual(Object.keys(r.accepted), ["src/x.js"]);
  assert.match(r.refused[0], /fix the code, not the tests/);
});

test("pipeline: buggy first draft is caught by the real tests, repaired from the real error, then VERIFIED", async () => {
  const p = await newProject();
  const llm = scripted();
  const events = [];
  const { subscribe } = require("../src/sse");
  const report = await runGenPipeline(p.projectId, { llm, maxAttempts: 3 });
  assert.equal(report.status, "VERIFIED", JSON.stringify(report.attempts) + (report.detail || ""));
  assert.equal(llm.calls.repair, 1);
  assert.equal(report.attempts[0].status, "failed");
  assert.equal(report.attempts[1].status, "passed");
  assert.deepEqual(report.attempts[0].changedFiles, ["src/server.js"]);
  assert.ok(report.validation.testCases >= 1);
  assert.equal(report.validation.probes.length, 3);
  const stored = await ProjectFile.findOne({ projectId: p.projectId, path: "src/server.js" });
  assert.match(stored.content, /send\(201, o\)/);
  assert.match(report.disclaimer, /does not mean production-ready/);
});

test("pipeline: correct first draft needs no repair", async () => {
  const p = await newProject();
  const llm = scripted({ buggyFirst: false });
  const report = await runGenPipeline(p.projectId, { llm });
  assert.equal(report.status, "VERIFIED");
  assert.equal(llm.calls.repair, 0);
});

test("pipeline: a model that cannot fix it ends FAILED with the real error, files still delivered", async () => {
  const p = await newProject();
  const llm = scripted();
  llm.text = ((orig) => async (o) => (/FIXING/.test(o.system) ? block("src/server.js", SERVER(200)) : orig(o)))(llm.text);
  const report = await runGenPipeline(p.projectId, { llm, maxAttempts: 2 });
  assert.equal(report.status, "FAILED");
  assert.match(report.reason, /still failing|repeated/);
  assert.ok(report.filesGenerated >= 3);
});

test("pipeline: missing toolchain gives NOT_VERIFIED (never a pass) with files delivered", async () => {
  const p = await newProject();
  const plan = { ...PLAN, install: [["cargo", "fetch"]], test: [["cargo", "test"]] };
  const report = await runGenPipeline(p.projectId, { llm: scripted({ plan }), verifyDeps: { hasTool: (t) => t !== "cargo" } });
  assert.equal(report.status, "NOT_VERIFIED");
  assert.match(report.reason, /cargo/);
});

test("pipeline: tests with no real test cases are not accepted as verification", async () => {
  const p = await newProject();
  const llm = scripted({ buggyFirst: false });
  const base = llm.text;
  llm.text = async (o) => (/FIXING/.test(o.system) ? base(o) : (await base(o)).replace(/test\("create then list"[\s\S]*?\n\}\);\n/, "// no tests\n"));
  const report = await runGenPipeline(p.projectId, { llm, maxAttempts: 0 });
  assert.equal(report.status, "FAILED");
  assert.equal(report.validation.steps.at(-1).name, "test-quality");
});

test("pipeline: no LLM configured means a clear failure, never a template", async () => {
  const p = await newProject();
  const saved = { ...process.env };
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY; delete process.env.GROQ_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  delete require.cache[require.resolve("../src/agents/llm")];
  const report = await runGenPipeline(p.projectId, {});
  Object.assign(process.env, saved);
  assert.equal(report.status, "FAILED");
  assert.equal(report.blocked, "llm");
  assert.equal(report.filesGenerated, 0);
});

test("pipeline: a server that never answers its health check fails the probe step", async () => {
  const p = await newProject();
  const llm = scripted({ buggyFirst: false });
  const base = llm.text;
  llm.text = async (o) => (/FIXING/.test(o.system) ? base(o) : (await base(o)).replace('if (require.main === module) server.listen(process.env.PORT || 3000, "127.0.0.1");', "if (require.main === module) setInterval(() => {}, 1000);"));
  const report = await runGenPipeline(p.projectId, { llm, maxAttempts: 0, timeouts: { boot: 1500 } });
  assert.equal(report.status, "FAILED");
  assert.equal(report.validation.steps.at(-1).name, "probe");
});
