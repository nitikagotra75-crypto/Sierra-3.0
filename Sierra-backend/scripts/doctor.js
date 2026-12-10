// npm run doctor : checks everything Sierra needs, with a plain verdict per item.
require("dotenv").config();
const net = require("net");
const { hasTool } = require("../src/gen/toolchain");
const rows = [];
const add = (name, level, detail) => rows.push({ name, level, detail });
const tcp = (host, port) => new Promise((res) => { const s = net.connect({ host, port, timeout: 2000 }, () => { s.destroy(); res(true); }); s.on("error", () => res(false)); s.on("timeout", () => { s.destroy(); res(false); }); });

(async () => {
  const major = Number(process.versions.node.split(".")[0]);
  add("Node.js", major >= 18 ? "ok" : "fail", `v${process.versions.node}${major >= 18 ? "" : " (need 18+)"}`);
  const llm = ["GEMINI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY"].filter((k) => process.env[k]);
  add("LLM key", llm.length ? "ok" : "fail", llm.length ? `${llm.join(" -> ")} (tried in this order)` : "none set. Sierra writes code with an LLM and has no template fallback: set GEMINI_API_KEY or GROQ_API_KEY in .env");
  const sec = process.env.SIERRA_AUTH_SECRET || "";
  add("SIERRA_AUTH_SECRET", sec.length >= 16 ? "ok" : "fail", sec.length >= 16 ? "set" : "missing or shorter than 16 chars (login/signup will return 503)");
  const uri = (process.env.MONGODB_URI || "").trim();
  if (!uri) add("MONGODB_URI", "warn", "not set: Sierra keeps its own data in memory (lost on restart)");
  else if (/[<>]/.test(uri) || !/^mongodb(\+srv)?:\/\//.test(uri)) add("MONGODB_URI", "fail", "placeholder or invalid value");
  else add("MONGODB_URI", "ok", "looks valid (connection is tested when the server starts)");
  // Toolchains decide which generated backends Sierra can VERIFY here. Missing ones give NOT_VERIFIED, not failure.
  const tools = [["node", "JavaScript/TypeScript"], ["python3", "Python"], ["go", "Go"], ["java", "Java"], ["mvn", "Java (Maven)"], ["dotnet", ".NET"], ["cargo", "Rust"], ["php", "PHP"], ["ruby", "Ruby"]];
  for (const [t, why] of tools) add(t, hasTool(t) ? "ok" : "warn", hasTool(t) ? `found: ${why} backends can be verified` : `not found: ${why} backends will be NOT_VERIFIED (files still generated)`);
  const reg = require("child_process").spawnSync("npm", ["config", "get", "registry"], { encoding: "utf8", shell: process.platform === "win32" }).stdout.trim();
  add("npm registry", /registry\.npmjs\.org/.test(reg) ? "ok" : "warn", reg || "unknown");
  add("MongoDB local :27017", "warn", (await tcp("127.0.0.1", 27017)) ? "reachable (optional)" : "not running (optional)");
  for (const r of rows) console.log(`${r.level === "ok" ? "OK  " : r.level === "warn" ? "WARN" : "FAIL"}  ${r.name.padEnd(22)} ${r.detail}`);
  const fails = rows.filter((r) => r.level === "fail");
  console.log(fails.length ? `\n${fails.length} problem(s) must be fixed.` : "\nReady. Run: npm start");
  process.exit(fails.length ? 1 : 0);
})();
