/**
 * The wire format for LLM-written code. Whole files inside JSON strings are fragile (escaping, truncation), so the
 * model answers with plain delimited blocks:
 *
 *   === FILE: src/app.js ===
 *   ...raw file content...
 *   === END FILE ===
 *
 * Everything an LLM returns is untrusted: paths are validated, sizes and counts are capped, secrets files refused.
 */
const MAX_FILE_BYTES = 200 * 1024;
const MAX_FILES = 120;

const OPEN = /^=== FILE: (.+?) ===\s*$/;
const CLOSE = /^=== END FILE ===\s*$/;

function safePath(p) {
  if (typeof p !== "string") return null;
  let s = p.trim().replace(/^`+|`+$/g, "");
  if (!s || s.length > 200) return null;
  if (/[\\\0]/.test(s) || s.startsWith("/") || /^[A-Za-z]:/.test(s)) return null;
  if (!/^[A-Za-z0-9._@+\-/]+$/.test(s)) return null;
  const parts = s.split("/");
  if (parts.some((x) => x === "" || x === "." || x === "..")) return null;
  if (parts[0] === ".git" || parts.includes("node_modules")) return null;
  if (/^\.env(\..+)?$/.test(parts[parts.length - 1]) && !/\.(example|sample|template)$/.test(parts[parts.length - 1])) return null; // never write real secrets files
  return s;
}

function stripWrappingFence(body) {
  const m = /^\s*```[A-Za-z0-9_+-]*\n([\s\S]*?)\n```\s*$/.exec(body);
  return m ? m[1] : body;
}

/** Returns { files, problems, truncated }. */
function parseFiles(text) {
  const files = {};
  const problems = [];
  let truncated = false;
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let cur = null;
  let buf = [];
  for (const line of lines) {
    if (cur === null) {
      const m = OPEN.exec(line);
      if (m) {
        const p = safePath(m[1]);
        cur = { raw: m[1], path: p };
        buf = [];
        if (!p) problems.push(`rejected unsafe path: ${m[1]}`);
      }
    } else if (CLOSE.test(line)) {
      if (cur.path) {
        let body = stripWrappingFence(buf.join("\n")).replace(/\n+$/, "") + "\n";
        if (Buffer.byteLength(body) > MAX_FILE_BYTES) problems.push(`${cur.path} is larger than ${MAX_FILE_BYTES} bytes`);
        else if (Object.keys(files).length >= MAX_FILES) problems.push(`too many files (limit ${MAX_FILES})`);
        else files[cur.path] = body;
      }
      cur = null;
    } else {
      buf.push(line);
    }
  }
  if (cur !== null) {
    truncated = true;
    problems.push(`output ended inside ${cur.raw} (truncated)`);
  }
  return { files, problems, truncated };
}

module.exports = { parseFiles, safePath, MAX_FILE_BYTES, MAX_FILES };
