/**
 * Step 1: the LLM designs the project. Sierra validates the plan hard, because everything after this
 * (commands that get executed, files that get written) is derived from it.
 */
const { safePath } = require("./fileFormat");
const { isAllowed, isArgv } = require("./toolchain");

const SYSTEM = `You are a principal backend engineer (20+ years). You design backends that actually run and are correct.
Reply with ONE JSON object and nothing else, with exactly these keys:
{
  "language": "node|python|go|java|csharp|rust|php|ruby|elixir|other",
  "framework": "name of the framework/library you chose",
  "summary": "2-3 sentences: what this backend does and how it is structured",
  "database": "none|in-memory|sqlite|postgresql|mysql|mongodb|redis|other",
  "files": [{"path": "relative/path", "purpose": "one line"}],
  "install": [["executable","arg",...]],
  "build": [["executable","arg",...]],
  "test": [["executable","arg",...]],
  "start": {"cmd": ["executable","arg",...], "health": "/health"},
  "probes": [{"method":"GET","path":"/health","expectStatus":200},{"method":"POST","path":"/api/things","body":{"name":"x"},"expectStatus":201}],
  "envVars": [{"name":"PORT","description":"...","required":false}]
}
Hard rules:
- Build exactly what the requirement describes, for ANY kind of backend (REST API, GraphQL, WebSocket, queue worker, scheduler, webhook receiver, proxy, auth service, ...). No invented extras: no auth unless asked, no Docker/CI files unless asked.
- Commands are argv arrays (no shell, no && or pipes). Allowed executables: node, npm, npx, yarn, pnpm, bun, deno, python, python3, pip, pip3, pytest, go, cargo, java, mvn, gradle, dotnet, php, composer, ruby, bundle, mix, sbt.
- "test" is REQUIRED and must run real automated tests of the behaviour (at least one test file listed in "files", containing real assertions). Tests must pass OFFLINE with no external service running: use SQLite / an embedded or in-memory store for tests. If the requirement needs PostgreSQL/MySQL/MongoDB/Redis in production, put it behind a small data-access layer, configure it through environment variables, and test against the in-memory/SQLite implementation.
- "install" must install everything (dependency versions must be real, published versions; prefer ranges like ^4 for npm over exact patch versions you are unsure of).
- If the program is a network server: "start.cmd" must read its port from the PORT environment variable, and listen on 0.0.0.0/localhost. "probes" are HTTP checks Sierra runs against the running server, in order, on a fresh process: include a health check and at least the main create/read operations with realistic bodies and the exact status codes your code returns. If it is not a server (a CLI, a worker), omit "start" and "probes".
- Keep it focused: at most 40 files. List EVERY file you will create (manifests, source, tests, .env.example, README.md).
- Secrets only via environment variables; never hard-code them.`;

function validatePlan(raw, { maxFiles = 60 } = {}) {
  const errors = [];
  const plan = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { errors: ["plan must be a JSON object"] };
  for (const k of ["language", "framework", "summary"]) {
    if (typeof raw[k] !== "string" || !raw[k].trim()) errors.push(`${k} is required`);
    else plan[k] = raw[k].trim().slice(0, 400);
  }
  plan.database = typeof raw.database === "string" ? raw.database.slice(0, 40) : "none";

  const files = [];
  const seen = new Set();
  if (!Array.isArray(raw.files) || raw.files.length === 0) errors.push("files must be a non-empty array");
  else {
    if (raw.files.length > maxFiles) errors.push(`too many files (${raw.files.length} > ${maxFiles})`);
    for (const f of raw.files.slice(0, maxFiles)) {
      const p = safePath(f && f.path);
      if (!p) errors.push(`unsafe or invalid file path: ${JSON.stringify(f && f.path)}`);
      else if (!seen.has(p)) { seen.add(p); files.push({ path: p, purpose: String((f && f.purpose) || "").slice(0, 200) }); }
    }
  }
  plan.files = files;

  const cmds = (key, required) => {
    const v = raw[key] == null ? [] : raw[key];
    if (!Array.isArray(v)) { errors.push(`${key} must be an array of argv arrays`); return []; }
    if (required && v.length === 0) errors.push(`${key} is required`);
    const out = [];
    for (const argv of v) {
      if (!isArgv(argv)) errors.push(`${key}: each command must be an array of strings`);
      else if (!isAllowed(argv[0])) errors.push(`${key}: executable '${argv[0]}' is not allowed`);
      else out.push(argv);
    }
    return out;
  };
  plan.install = cmds("install", false);
  plan.build = cmds("build", false);
  plan.test = cmds("test", true);

  const testFiles = files.filter((f) => /(^|\/)(tests?|__tests__|spec)(\/|$)|(\.|_)(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.go$|Test\.java$|Tests?\.cs$/i.test(f.path));
  if (plan.test.length && testFiles.length === 0) errors.push("files must include at least one test file");
  plan.testFiles = testFiles.map((f) => f.path);

  if (raw.start != null) {
    const s = raw.start;
    if (!s || !isArgv(s.cmd) || !isAllowed(s.cmd[0])) errors.push("start.cmd must be an allowed argv array");
    else {
      plan.start = { cmd: s.cmd, health: typeof s.health === "string" && s.health.startsWith("/") ? s.health : "/health" };
      const probes = [];
      for (const pr of Array.isArray(raw.probes) ? raw.probes.slice(0, 30) : []) {
        const method = String((pr && pr.method) || "GET").toUpperCase();
        if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) { errors.push(`probe method ${method} not allowed`); continue; }
        if (typeof pr.path !== "string" || !pr.path.startsWith("/") || /\s/.test(pr.path)) { errors.push(`probe path invalid: ${JSON.stringify(pr.path)}`); continue; }
        const st = Number(pr.expectStatus);
        if (!Number.isInteger(st) || st < 100 || st > 599) { errors.push(`probe ${method} ${pr.path}: expectStatus must be an HTTP status`); continue; }
        probes.push({ method, path: pr.path, body: pr.body && typeof pr.body === "object" ? pr.body : undefined, expectStatus: st });
      }
      if (probes.length === 0) errors.push("a server needs at least one probe");
      plan.probes = probes;
    }
  }
  plan.envVars = (Array.isArray(raw.envVars) ? raw.envVars : []).filter((e) => e && /^[A-Z][A-Z0-9_]*$/.test(e.name)).slice(0, 30).map((e) => ({ name: e.name, description: String(e.description || "").slice(0, 200), required: !!e.required }));
  return { plan, errors };
}

function userPrompt({ requirement, stackHint, database, toolchains }) {
  return [
    `Requirement:\n${requirement}`,
    stackHint && stackHint !== "auto" ? `The user asked for this stack: ${stackHint}. Use it.` : `No stack was specified: choose the best fit. Prefer a language whose toolchain is installed on this machine, so the result can be verified here.`,
    database ? `Preferred database: ${database}.` : "",
    `Toolchains installed on the machine that will verify your code: ${toolchains.length ? toolchains.join(", ") : "none detected"}.`,
  ].filter(Boolean).join("\n\n");
}

async function makePlan({ llm, requirement, stackHint, database, toolchains }) {
  let prompt = userPrompt({ requirement, stackHint, database, toolchains });
  let lastErrors = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    let raw;
    try { raw = await llm.json({ system: SYSTEM, prompt, maxTokens: 6000 }); }
    catch (e) { if (e.code === "NO_LLM_KEY" || e.code === "LLM_FAILED") throw e; lastErrors = [`the answer was not valid JSON (${e.message})`]; prompt += `\n\nYour previous answer was rejected: ${lastErrors[0]}. Return ONE valid JSON object only.`; continue; }
    const { plan, errors } = validatePlan(raw);
    if (!errors.length) return { plan, attempts: attempt };
    lastErrors = errors;
    prompt = `${userPrompt({ requirement, stackHint, database, toolchains })}\n\nYour previous plan was rejected for these reasons. Fix them and return the full corrected JSON:\n- ${errors.join("\n- ")}`;
  }
  const err = new Error(`could not obtain a valid plan: ${lastErrors.join("; ")}`);
  err.code = "BAD_PLAN";
  throw err;
}

module.exports = { makePlan, validatePlan, SYSTEM };
