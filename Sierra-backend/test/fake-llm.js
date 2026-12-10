// Shared fixtures: a scripted "LLM" that first writes a buggy server, then fixes it when shown the real failure.
const assert = require("node:assert/strict");
const http = require("node:http");
const SERVER = (status) => `const http = require("http");
const items = [];
const server = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.url === "/health") return send(200, { ok: true });
  if (req.url === "/api/items" && req.method === "GET") return send(200, items);
  if (req.url === "/api/items" && req.method === "POST") {
    let b = ""; req.on("data", (d) => (b += d));
    return req.on("end", () => { let o; try { o = JSON.parse(b); } catch { return send(400, { error: "invalid json" }); }
      if (!o.name) return send(400, { error: "name required" }); items.push(o); send(${status}, o); });
  }
  send(404, { error: "not found" });
});
module.exports = server;
if (require.main === module) server.listen(process.env.PORT || 3000, "127.0.0.1");
`;
const TEST = `const test = require("node:test");
const assert = require("node:assert/strict");
const server = require("../src/server");
test("create then list", async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const r = await fetch(base + "/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "a" }) });
    assert.equal(r.status, 201);
    assert.equal((await (await fetch(base + "/api/items")).json()).length, 1);
    assert.equal((await fetch(base + "/api/items", { method: "POST", body: "{}" })).status, 400);
  } finally { server.close(); }
});
`;
const PLAN = { language: "node", framework: "node:http", summary: "Items API", database: "in-memory",
  files: [{ path: "package.json", purpose: "manifest" }, { path: "src/server.js", purpose: "server" }, { path: "test/items.test.js", purpose: "tests" }],
  install: [], build: [["node", "--check", "src/server.js"]], test: [["node", "--test"]],
  start: { cmd: ["node", "src/server.js"], health: "/health" },
  probes: [{ method: "GET", path: "/health", expectStatus: 200 }, { method: "POST", path: "/api/items", body: { name: "x" }, expectStatus: 201 }, { method: "GET", path: "/api/items", expectStatus: 200 }] };
const block = (p, c) => `=== FILE: ${p} ===\n${c}=== END FILE ===\n`;

function scripted({ buggyFirst = true, plan = PLAN } = {}) {
  const calls = { json: 0, text: 0, repair: 0 };
  return { calls,
    json: async () => { calls.json++; return plan; },
    text: async ({ system, prompt }) => {
      calls.text++;
      if (/FIXING/.test(system)) { calls.repair++; assert.match(prompt, /expected 201|AssertionError|201/); return block("src/server.js", SERVER(201)); }
      const out = [];
      if (/package\.json/.test(prompt.split("write exactly these files")[1] || "")) out.push(block("package.json", '{"name":"items","version":"1.0.0","scripts":{"test":"node --test"}}\n'));
      if (/src\/server\.js/.test(prompt.split("write exactly these files")[1] || "")) out.push(block("src/server.js", SERVER(buggyFirst ? 200 : 201)));
      if (/test\/items\.test\.js/.test(prompt.split("write exactly these files")[1] || "")) out.push(block("test/items.test.js", TEST));
      return out.join("");
    } };
}

/** A local fake of Gemini's generateContent endpoint, driven by the same scripted model. */
function fakeGemini({ buggyFirst = true } = {}) {
  const llm = scripted({ buggyFirst });
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const j = JSON.parse(b);
      const system = (j.systemInstruction && j.systemInstruction.parts[0].text) || "";
      const prompt = j.contents[0].parts[0].text;
      const isPlan = j.generationConfig && j.generationConfig.responseMimeType === "application/json";
      const out = isPlan ? JSON.stringify(await llm.json({ system, prompt })) : await llm.text({ system, prompt });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: out }] } }] }));
    });
  });
  return { server, calls: llm.calls };
}

module.exports = { SERVER, TEST, PLAN, block, scripted, fakeGemini };
