/**
 * Running code an LLM wrote. Safety model (honest about its limits):
 *  - only allow-listed executables, started WITHOUT a shell (argv arrays), inside the project workspace;
 *  - a scrubbed environment: no API keys, no database URLs;
 *  - hard timeouts and capped output, process tree killed on timeout.
 * This is NOT a security boundary against hostile code: run Sierra in a container/VM if you do not trust the prompt.
 */
const { spawn, spawnSync } = require("child_process");

const ALLOWED = new Set(["node", "npm", "npx", "yarn", "pnpm", "bun", "deno", "python", "python3", "pip", "pip3", "pytest", "go", "cargo", "rustc", "java", "javac", "mvn", "gradle", "dotnet", "php", "composer", "ruby", "bundle", "gem", "mix", "elixir", "swift", "kotlinc", "sbt"]);
const SECRET_KEY = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|MONGODB_URI|DATABASE_URL|REDIS_URL|AMQP)/i;
const PASS_THROUGH = /^(PATH|HOME|USERPROFILE|TEMP|TMP|TMPDIR|SystemRoot|SYSTEMROOT|ComSpec|PATHEXT|LANG|LC_.*|APPDATA|LOCALAPPDATA|ProgramFiles.*|npm_config_.*|NPM_CONFIG_.*|GO.*|PIP_.*|PYTHON.*|JAVA_HOME|MAVEN_.*|M2.*|CARGO.*|RUSTUP.*|DOTNET.*|NUGET.*|COMPOSER.*|GEM_.*|NODE_EXTRA_CA_CERTS|SSL_CERT_.*|HTTPS?_PROXY|NO_PROXY|http_proxy|https_proxy)$/;

function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (PASS_THROUGH.test(k) && !SECRET_KEY.test(k)) env[k] = v;
  env.CI = "1";
  return { ...env, ...extra };
}

const isAllowed = (cmd) => ALLOWED.has(String(cmd).replace(/\.(cmd|exe|bat)$/i, ""));
const isArgv = (a) => Array.isArray(a) && a.length > 0 && a.every((x) => typeof x === "string" && x.length < 300 && !/[\0]/.test(x));

const toolCache = new Map();
function hasTool(cmd) {
  const name = String(cmd).replace(/\.(cmd|exe|bat)$/i, "");
  if (toolCache.has(name)) return toolCache.get(name);
  const probe = process.platform === "win32" ? spawnSync("where", [name], { encoding: "utf8" }) : spawnSync("sh", ["-c", `command -v ${name.replace(/[^A-Za-z0-9._-]/g, "")}`], { encoding: "utf8" });
  const ok = probe.status === 0;
  toolCache.set(name, ok);
  return ok;
}

function tail(s, max) {
  return s.length > max ? "...[truncated]...\n" + s.slice(s.length - max) : s;
}

/** Runs argv, resolves { code, output, timedOut, durationMs }. Never rejects. */
function run(argv, { cwd, env = {}, timeoutMs = 180000, maxOutput = 24000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    if (!isArgv(argv) || !isAllowed(argv[0])) return resolve({ code: -1, output: `refused to run: ${JSON.stringify(argv)}`, timedOut: false, durationMs: 0 });
    const win = process.platform === "win32";
    if (win && argv.some((a) => /[&|<>^%"]/.test(a))) return resolve({ code: -1, output: "refused: shell metacharacters in arguments", timedOut: false, durationMs: 0 });
    let out = "";
    let done = false;
    const child = spawn(argv[0], argv.slice(1), { cwd, env: cleanEnv(env), shell: win, detached: !win, windowsHide: true });
    const finish = (code, timedOut, extra = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, output: tail(out + extra, maxOutput), timedOut, durationMs: Date.now() - started });
    };
    const kill = () => {
      try { win ? spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]) : process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
    };
    const timer = setTimeout(() => { kill(); finish(-1, true, `\n[TIMEOUT] exceeded ${timeoutMs}ms`); }, timeoutMs);
    const add = (d) => { out += d.toString(); if (out.length > maxOutput * 4) out = out.slice(out.length - maxOutput * 2); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("error", (e) => finish(-1, false, `\n${e.message}`));
    child.on("close", (code) => finish(code === null ? -1 : code, false));
  });
}

/** Start a long-running process (the generated server). Returns { stop, logs }. */
function start(argv, { cwd, env = {} }) {
  if (!isArgv(argv) || !isAllowed(argv[0])) return { error: `refused to run: ${JSON.stringify(argv)}`, stop() {}, logs: () => "" };
  const win = process.platform === "win32";
  let out = "";
  const child = spawn(argv[0], argv.slice(1), { cwd, env: cleanEnv(env), shell: win, detached: !win, windowsHide: true });
  const add = (d) => { out += d.toString(); if (out.length > 200000) out = out.slice(out.length - 100000); };
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  let exited = null;
  child.on("close", (c) => { exited = c; });
  child.on("error", (e) => { out += "\n" + e.message; exited = -1; });
  return {
    stop() { try { win ? spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]) : process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } },
    logs: () => tail(out, 12000),
    exited: () => exited,
  };
}

module.exports = { ALLOWED, isAllowed, isArgv, hasTool, run, start, cleanEnv, tail };
