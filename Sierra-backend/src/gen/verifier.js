/**
 * Step 3: prove it. Installs, builds and runs the generated project's own tests with the real toolchain, then starts
 * the server and checks the HTTP contract the plan promised. Honest by construction:
 *   passed  -> everything ran and succeeded (and there really were tests)
 *   failed  -> something ran and failed (output returned so it can be repaired)
 *   skipped -> a tool is missing on this machine, nothing is claimed
 */
const fs = require("fs");
const path = require("path");
const net = require("net");
const tc = require("./toolchain");

const NO_TESTS = /no tests? (found|ran|were run)|collected 0 items|ran 0 tests|0 tests? (run|executed)|no test files found|\[no test files\]|tests?:\s+0 total/i;
const CASE_RE = [
  [/\.(js|jsx|ts|tsx|mjs|cjs)$/, /(?:^|[^\w.])(?:it|test)(?:\.(?:each|only|concurrent))?\s*(?:\(|`)/g],
  [/\.py$/, /^\s*(?:async\s+)?def\s+test_\w*/gm],
  [/\.go$/, /^func\s+Test\w+\s*\(/gm],
  [/\.(java|kt|scala)$/, /@Test\b/g],
  [/\.cs$/, /\[(?:Fact|Theory|Test|TestMethod)\]/g],
  [/\.rs$/, /#\[test\]/g],
  [/\.php$/, /function\s+test\w+|@test\b/gi],
  [/\.rb$/, /^\s*(?:it|specify|test)\s+['"]/gm],
  [/\.(exs?)$/, /^\s*test\s+"/gm],
];
const ASSERT_RE = /(assert|expect\s*\(|\.should|\bt\.(Error|Fatal|Fail)|Assert\.|assertEquals|XCTAssert|\.Equal\(|\.toBe|\.toEqual|\.Equals?\b)/i;

function countCases(file, text) {
  for (const [ext, re] of CASE_RE) if (ext.test(file)) return (text.match(re) || []).length;
  return 0;
}

function inspectTests(workspace, testFiles) {
  let cases = 0;
  let asserting = 0;
  const empty = [];
  for (const f of testFiles) {
    let t = "";
    try { t = fs.readFileSync(path.join(workspace, f), "utf8"); } catch { empty.push(f); continue; }
    const n = countCases(f, t);
    cases += n;
    if (ASSERT_RE.test(t)) asserting++;
    if (n === 0) empty.push(f);
  }
  return { cases, asserting, empty };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on("error", reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (s, n = 400) => (String(s).length > n ? String(s).slice(0, n) + "..." : String(s));

async function http(method, url, body, timeoutMs = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    return { status: r.status, text: await r.text() };
  } finally { clearTimeout(t); }
}

async function verify({ workspace, plan, onStep = () => {}, timeouts = {}, deps = {} }) {
  const hasTool = deps.hasTool || tc.hasTool;
  const run = deps.run || tc.run;
  const startProc = deps.start || tc.start;
  const getPort = deps.freePort || freePort;
  const request = deps.http || http;
  const steps = [];
  const result = (status, extra = {}) => ({ status, steps, ...extra });

  const needed = [...new Set([...plan.install, ...plan.build, ...plan.test, ...(plan.start ? [plan.start.cmd] : [])].map((c) => c[0]))];
  const missing = needed.filter((t) => !hasTool(t));
  if (missing.length) return result("skipped", { reason: `required tool(s) not installed on this machine: ${missing.join(", ")}`, missingTools: missing });

  for (const phase of ["install", "build", "test"]) {
    for (const argv of plan[phase]) {
      onStep(`${phase}: ${argv.join(" ")}`);
      let r = await run(argv, { cwd: workspace, timeoutMs: timeouts[phase] || (phase === "test" ? 180000 : 300000) });
      // A lagging npm mirror can claim a just-published version does not exist; retry against older metadata.
      if (r.code !== 0 && phase === "install" && /^npm(\.cmd)?$/.test(argv[0]) && /ETARGET|notarget|No matching version/i.test(r.output)) {
        for (const days of [14, 45]) {
          const before = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
          onStep(`install: npm reported ETARGET, retrying with --before=${before}`);
          r = await run([...argv, "--prefer-online", `--before=${before}`], { cwd: workspace, timeoutMs: timeouts.install || 300000 });
          if (r.code === 0) break;
        }
      }
      const noTests = phase === "test" && r.code === 0 && NO_TESTS.test(r.output);
      const ok = r.code === 0 && !noTests;
      steps.push({ name: phase, command: argv.join(" "), status: ok ? "passed" : "failed", code: r.code, timedOut: r.timedOut, durationMs: r.durationMs, output: r.output });
      if (!ok) return result("failed", { failedStep: phase, failure: noTests ? `${r.output}\n[Sierra] the test command ran zero tests` : r.output, command: argv.join(" ") });
    }
    if (phase === "test") {
      const q = inspectTests(workspace, plan.testFiles);
      const okQ = q.cases > 0 && q.asserting > 0;
      steps.push({ name: "test-quality", command: `inspect ${plan.testFiles.join(", ")}`, status: okQ ? "passed" : "failed", output: `${q.cases} test case(s) in ${plan.testFiles.length} file(s); ${q.asserting} file(s) with assertions${q.empty.length ? `; no test cases found in: ${q.empty.join(", ")}` : ""}` });
      if (!okQ) return result("failed", { failedStep: "test-quality", failure: `The test files contain no real test cases/assertions (${q.cases} cases, ${q.asserting} files with assertions). Tests: ${plan.testFiles.join(", ")}`, command: "test-quality" });
    }
  }
  const testCases = inspectTests(workspace, plan.testFiles).cases;

  let probes = [];
  if (plan.start) {
    const port = await getPort();
    const env = { PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "test" };
    for (const e of plan.envVars) if (e.required && !env[e.name]) env[e.name] = "sierra-probe-value-0123456789abcdef";
    onStep(`start: ${plan.start.cmd.join(" ")} (PORT=${port})`);
    const proc = startProc(plan.start.cmd, { cwd: workspace, env });
    const base = `http://127.0.0.1:${port}`;
    const stepBase = { name: "probe", command: `${plan.start.cmd.join(" ")}  then ${plan.probes.length} HTTP check(s)` };
    try {
      if (proc.error) { steps.push({ ...stepBase, status: "failed", output: proc.error }); return result("failed", { failedStep: "probe", failure: proc.error, command: stepBase.command }); }
      let up = false;
      const t0 = Date.now();
      while (Date.now() - t0 < (timeouts.boot || 45000)) {
        if (proc.exited() !== null) break;
        try { const h = await request("GET", base + plan.start.health, undefined, 2000); if (h.status < 500) { up = true; break; } } catch { /* not up yet */ }
        await sleep(400);
      }
      if (!up) {
        const why = proc.exited() !== null ? `the server exited with code ${proc.exited()} during start-up` : `the server did not answer ${plan.start.health} within ${(timeouts.boot || 45000) / 1000}s`;
        const logs = proc.logs();
        steps.push({ ...stepBase, status: "failed", output: `${why}\n${logs}` });
        return result("failed", { failedStep: "probe", failure: `${why}\nServer output:\n${logs}`, command: stepBase.command });
      }
      for (const p of plan.probes) {
        let got, text = "", err = null;
        try { const r = await request(p.method, base + p.path, p.body); got = r.status; text = r.text; } catch (e) { err = e.message; }
        const ok = got === p.expectStatus;
        probes.push({ method: p.method, path: p.path, expect: p.expectStatus, got: got === undefined ? null : got, ok });
        if (!ok) {
          const detail = `${p.method} ${p.path} expected ${p.expectStatus}, got ${got === undefined ? `no response (${err})` : got}${text ? `; body: ${short(text)}` : ""}`;
          const logs = proc.logs();
          steps.push({ ...stepBase, status: "failed", output: `${detail}\nServer output:\n${logs}` });
          return result("failed", { failedStep: "probe", failure: `${detail}\nServer output:\n${logs}`, command: stepBase.command, probes });
        }
      }
      steps.push({ ...stepBase, status: "passed", output: probes.map((x) => `${x.method} ${x.path} -> ${x.got}`).join("\n") });
    } finally { proc.stop(); }
  }
  return result("passed", { testCases, probes });
}

module.exports = { verify, inspectTests, countCases };
