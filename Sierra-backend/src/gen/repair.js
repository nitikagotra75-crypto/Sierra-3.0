/**
 * Step 4: when verification fails, the LLM sees the real error output and the code, and returns corrected files.
 * Guard: a "fix" that deletes or guts tests is refused, because that would make failing code look correct.
 */
const fs = require("fs");
const { parseFiles } = require("./fileFormat");
const { SYSTEM: GEN_SYSTEM } = require("./generator");
const { countCases } = require("./verifier");

const SYSTEM = `${GEN_SYSTEM}
You are now FIXING a project whose verification failed. You are given the failing command, its real output and the code.
- Find the root cause and fix the code. Do NOT weaken, delete or skip tests to make them pass; fix the implementation (or a wrong test expectation only if the test is clearly wrong).
- If a dependency or version does not exist, choose a real published one.
- Return ONLY the files that change or are new, each COMPLETE, in the strict file format.`;

const assertCount = (t) => (t.match(/assert|expect\s*\(|\.should|\bt\.(Error|Fatal)|\.Equal\(|\.toBe|\.toEqual/gi) || []).length;
const isTestPath = (p) => /(^|\/)(tests?|__tests__|spec)(\/|$)|(\.|_)(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.go$|Test\.java$|Tests?\.cs$/i.test(p);

function pickContext(files, failure, budget = 80000) {
  const mentioned = (p) => failure.includes(p) || failure.includes(p.split("/").pop());
  const rank = (p) => (/(package\.json|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml|Cargo\.toml|composer\.json)$/.test(p) ? 0 : mentioned(p) ? 1 : isTestPath(p) ? 2 : 3);
  const out = [];
  let used = 0;
  for (const p of Object.keys(files).sort((a, b) => rank(a) - rank(b))) {
    const c = files[p];
    if (used + c.length > budget) { out.push(`(file ${p} omitted for size: ${c.length} bytes)`); continue; }
    used += c.length;
    out.push(`=== FILE: ${p} ===\n${c}=== END FILE ===`);
  }
  return out.join("\n");
}

function guardTests(before, after) {
  const accepted = {};
  const refused = [];
  for (const [p, content] of Object.entries(after)) {
    if (before[p] !== undefined && isTestPath(p)) {
      const c0 = countCases(p, before[p]), c1 = countCases(p, content);
      const a0 = assertCount(before[p]), a1 = assertCount(content);
      if ((c0 > 0 && c1 < c0 * 0.6) || (a0 > 0 && a1 < a0 * 0.6)) { refused.push(`${p}: refused (test cases ${c0}->${c1}, assertions ${a0}->${a1}); fix the code, not the tests`); continue; }
    }
    accepted[p] = content;
  }
  return { accepted, refused };
}

async function repairFiles({ llm, requirement, plan, files, failure, attempt }) {
  const prompt = `Requirement:\n${requirement}\n\nPlan: ${plan.language} / ${plan.framework}; database ${plan.database}.\nCommands: install=${JSON.stringify(plan.install)} build=${JSON.stringify(plan.build)} test=${JSON.stringify(plan.test)} start=${JSON.stringify(plan.start || null)}\n\nVerification failed at step "${failure.failedStep}" running: ${failure.command}\n(this is fix attempt ${attempt})\n\nReal output:\n${String(failure.failure).slice(-10000)}\n\nCurrent project files:\n${pickContext(files, failure.failure)}\n\nReturn the corrected files.`;
  const text = await llm.text({ system: SYSTEM, prompt, maxTokens: Number(process.env.SIERRA_MAX_OUTPUT_TOKENS || 16000) });
  const parsed = parseFiles(text);
  const { accepted, refused } = guardTests(files, parsed.files);
  const changed = Object.keys(accepted).filter((p) => files[p] !== accepted[p]);
  return { files: accepted, changed, problems: [...parsed.problems, ...refused] };
}

module.exports = { repairFiles, guardTests };
