// The whole product through its HTTP API: create -> generate -> poll -> files -> download, against a fake Gemini server.
const test = require("node:test");
const assert = require("node:assert/strict");
global.__SIERRA_LOCAL_MODE__ = true;
process.env.SIERRA_AUTH_SECRET = "test-secret-at-least-16-chars";
process.env.GEMINI_API_KEY = "test-key";
const { fakeGemini } = require("./fake-llm");
const { createApp } = require("../src/app");

let app, fake, base, realFetch;
test.before(async () => {
  fake = fakeGemini();
  await new Promise((r) => fake.server.listen(0, "127.0.0.1", r));
  realFetch = global.fetch;
  const fp = fake.server.address().port;
  global.fetch = (u, o) => realFetch(String(u).replace("https://generativelanguage.googleapis.com", `http://127.0.0.1:${fp}`), o);
  await new Promise((r) => { app = createApp().listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${app.address().port}`;
});
test.after(() => { global.fetch = realFetch; app.close(); fake.server.close(); });

const call = async (m, p, body) => { const r = await realFetch(base + p, { method: m, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* binary */ } return { status: r.status, json: j, buf: Buffer.from(t, "binary") }; };

test("stacks endpoint offers hints, starting with 'let the AI choose' (no template menu)", async () => {
  const r = await call("GET", "/api/projects/stacks");
  assert.equal(r.json.stacks[0].id, "auto");
  assert.ok(r.json.stacks.length > 5);
});

test("create validates input; any free-text stack is accepted", async () => {
  assert.equal((await call("POST", "/api/projects", { name: "x", requirement: "too short" })).status, 400);
  const ok = await call("POST", "/api/projects", { name: "Items", requirement: "An items API with create and list.", stack: "Haskell + Servant" });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.techStack.stack, "Haskell + Servant");
});

test("generate over HTTP: LLM writes it, tests catch the bug, LLM repairs, project is VERIFIED and downloadable", async () => {
  const c = await call("POST", "/api/projects", { name: "Items API", requirement: "An items API with create and list.", stack: "auto" });
  const id = c.json.projectId;
  assert.equal((await call("POST", `/api/projects/${id}/generate`)).status, 202);
  let st;
  for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 500)); st = (await call("GET", `/api/projects/${id}/status`)).json; if (!["RUNNING", "PENDING"].includes(st.status)) break; }
  assert.equal(st.status, "VERIFIED", JSON.stringify(st.report && st.report.attempts));
  assert.equal(st.report.engine, "v3-generative");
  assert.equal(st.report.attempts.length, 2);
  assert.equal(st.report.levels.level, "END_TO_END_VERIFIED");
  const files = (await call("GET", `/api/projects/${id}/files`)).json.files;
  assert.deepEqual(files, ["package.json", "src/server.js", "test/items.test.js"]);
  const f = (await call("GET", `/api/projects/${id}/files/src/server.js`)).json;
  assert.match(f.content, /send\(201, o\)/);
  const z = await realFetch(`${base}/api/projects/${id}/download`);
  assert.equal(z.status, 200);
  assert.equal(Buffer.from(await z.arrayBuffer()).subarray(0, 2).toString(), "PK");
  const sc = (await call("GET", `/api/projects/${id}/schema`)).json;
  assert.match(sc.stack, /node/);
  assert.ok(sc.endpoints.includes("POST /api/items"));
  assert.ok(fake.calls.repair >= 1);
});
