/**
 * Step 2: the LLM writes every file in the plan, in small batches, each batch seeing the plan and the files already
 * written (so imports, names and signatures line up).
 */
const { parseFiles } = require("./fileFormat");

const SYSTEM = `You are a principal backend engineer writing production-quality code. You write COMPLETE files, never snippets.
Output format (strict): for every file, exactly
=== FILE: relative/path ===
<raw file content, no markdown fences>
=== END FILE ===
and nothing else outside those blocks.
Rules:
- Implement the requirement fully and correctly. No TODO, no placeholders, no pseudo-code, no "implement here".
- Validate inputs, return correct HTTP status codes and JSON error bodies, handle errors, never leak stack traces.
- Configuration from environment variables (document them in .env.example). Never hard-code secrets.
- A server reads its port from the PORT environment variable.
- Tests must make real assertions about behaviour and must pass OFFLINE with no external service (in-memory/SQLite).
- Imports, function names, routes and field names MUST match the other files in the plan and the files already written.
- Dependency manifests must only list real, published packages with valid version ranges.`;

const ORDER = (p) => (/(^|\/)(package\.json|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml|build\.gradle|Cargo\.toml|composer\.json|Gemfile|.*\.csproj)$/.test(p) ? 0 : /test|spec/i.test(p) ? 3 : /\.(md|example)$|README/i.test(p) ? 4 : 1);

function context(plan, written, budget = 70000) {
  let used = 0;
  const parts = [];
  for (const [p, c] of Object.entries(written)) {
    const text = c.length > 6000 ? c.slice(0, 6000) + "\n...[rest omitted]...\n" : c;
    if (used + text.length > budget) { parts.push(`(file ${p} omitted for size)`); continue; }
    used += text.length;
    parts.push(`=== FILE: ${p} ===\n${text}=== END FILE ===`);
  }
  return parts.join("\n");
}

function batchPrompt({ requirement, plan, written, paths }) {
  const planText = JSON.stringify({ language: plan.language, framework: plan.framework, summary: plan.summary, database: plan.database, files: plan.files, install: plan.install, build: plan.build, test: plan.test, start: plan.start, probes: plan.probes, envVars: plan.envVars }, null, 1);
  return `Requirement:\n${requirement}\n\nProject plan:\n${planText}\n\n${Object.keys(written).length ? `Files already written (match their names and signatures):\n${context(plan, written)}\n\n` : ""}Now write exactly these files, in this order: ${paths.join(", ")}`;
}

async function generateFiles({ llm, requirement, plan, onProgress, batchSize = 5 }) {
  const ordered = [...plan.files].sort((a, b) => ORDER(a.path) - ORDER(b.path)).map((f) => f.path);
  const written = {};
  const problems = [];
  for (let i = 0; i < ordered.length; i += batchSize) {
    const batch = ordered.slice(i, i + batchSize);
    onProgress && onProgress({ done: i, total: ordered.length, batch });
    let pending = batch;
    for (let attempt = 1; attempt <= 2 && pending.length; attempt++) {
      const text = await llm.text({ system: SYSTEM, prompt: batchPrompt({ requirement, plan, written, paths: pending }), maxTokens: Number(process.env.SIERRA_MAX_OUTPUT_TOKENS || 16000) });
      const parsed = parseFiles(text);
      problems.push(...parsed.problems);
      for (const p of pending) if (parsed.files[p] !== undefined) written[p] = parsed.files[p];
      pending = pending.filter((p) => written[p] === undefined);
    }
    for (const p of pending) problems.push(`the model did not produce ${p}`);
  }
  onProgress && onProgress({ done: ordered.length, total: ordered.length, batch: [] });
  return { files: written, problems, missing: ordered.filter((p) => written[p] === undefined) };
}

module.exports = { generateFiles, SYSTEM };
