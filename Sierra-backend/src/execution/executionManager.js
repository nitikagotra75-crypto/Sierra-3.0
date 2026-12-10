const fs = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");

const WORKSPACES_ROOT = path.join(__dirname, "..", "..", "workspaces");

async function writeFiles(workspacePath, files) {
  await fs.mkdir(workspacePath, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.resolve(workspacePath, rel);
    if (!full.startsWith(path.resolve(workspacePath) + path.sep)) throw new Error(`refusing to write outside the workspace: ${rel}`);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }
}

function runCommand(cmd, args, { cwd, env, timeoutMs = 120000 }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, shell: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: -1, stdout, stderr: stderr + "\n[TIMEOUT] command exceeded " + timeoutMs + "ms", timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut: false }); });
    child.on("error", (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + "\n" + err.message, timedOut: false }); });
  });
}

module.exports = { WORKSPACES_ROOT, writeFiles, runCommand };
