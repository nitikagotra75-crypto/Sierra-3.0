/**
 * Sierra 3 pipeline: requirement -> LLM plan -> LLM writes every file -> real toolchain verifies it ->
 * failures go back to the LLM until it passes or the attempts run out. There are no prewritten project templates.
 *
 * Statuses: VERIFIED (everything ran and passed) | NOT_VERIFIED (a required tool is missing here; files delivered)
 *           | FAILED (it ran and still fails after the attempts, or nothing could be generated).
 */
const fs = require("fs/promises");
const path = require("path");
const { Project, ProjectFile } = require("../models");
const { emitEvent } = require("../sse");
const tc = require("./toolchain");
const { makePlan } = require("./planner");
const { generateFiles } = require("./generator");
const { verify } = require("./verifier");
const { repairFiles } = require("./repair");
const exec = require("../execution/executionManager");
const { computeLevels } = require("./levels");
const { PRESETS } = require("./presets");

const MAX_LLM_CALLS = 60;
const TOOLS = ["node", "npm", "python3", "python", "go", "java", "mvn", "dotnet", "cargo", "php", "ruby"];

function defaultLLM() {
  const l = require("../agents/llm");
  if (!l.hasLLM) return null;
  return { json: (o) => l.askForJSON(o), text: (o) => l.askText(o) };
}

async function writeWorkspace(root, files) {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.resolve(root, rel);
    if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`refusing to write outside the workspace: ${rel}`);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }
}

function stackHintFor(stack) {
  const preset = PRESETS.find((p) => p.id === stack);
  return !stack || stack === "auto" ? "auto" : preset ? `${preset.label}` : stack;
}

async function persist(projectId, files) {
  await ProjectFile.deleteMany({ projectId });
  await ProjectFile.insertMany(Object.entries(files).map(([p, content]) => ({ projectId, path: p, content })));
}

async function runGenPipeline(projectId, { llm, maxAttempts = Number(process.env.SIERRA_MAX_FIX_ATTEMPTS || 4), verifyDeps, timeouts } = {}) {
  const project = await Project.findOne({ projectId });
  const ev = (type, icon, text, extra) => emitEvent(projectId, { type, icon, text, ...extra });
  const base = { engine: "v3-generative", verifiedAt: null };
  const finish = async (status, report) => {
    const full = { ...base, ...report, status, verifiedAt: new Date().toISOString() };
    project.finalStatus = status;
    project.report = full;
    await project.save();
    ev("final", status === "VERIFIED" ? "✓" : status === "FAILED" ? "✗" : "!", `Backend ${status}${full.reason ? `: ${full.reason}` : ""}`, { report: full });
    return full;
  };

  project.finalStatus = "RUNNING";
  await project.save();
  const engine = llm || defaultLLM();
  if (!engine) {
    ev("error", "✗", "No LLM configured");
    return finish("FAILED", { reason: "No LLM is configured. Sierra writes code with an LLM and has no template fallback: set GEMINI_API_KEY or GROQ_API_KEY in .env and generate again.", blocked: "llm", filesGenerated: 0 });
  }
  let calls = 0;
  const counted = {
    json: async (o) => { if (++calls > MAX_LLM_CALLS) throw Object.assign(new Error(`LLM call budget (${MAX_LLM_CALLS}) exhausted`), { code: "BUDGET" }); return engine.json(o); },
    text: async (o) => { if (++calls > MAX_LLM_CALLS) throw Object.assign(new Error(`LLM call budget (${MAX_LLM_CALLS}) exhausted`), { code: "BUDGET" }); return engine.text(o); },
  };

  let plan = null;
  let files = {};
  const attempts = [];
  try {
    const toolchains = TOOLS.filter((t) => tc.hasTool(t));
    ev("step", "›", "Planning the backend with the LLM...");
    const planned = await makePlan({ llm: counted, requirement: project.requirement, stackHint: stackHintFor(project.techStack && project.techStack.stack), database: project.techStack && project.techStack.database, toolchains });
    plan = planned.plan;
    project.analysis = { plan };
    project.apisCreated = (plan.probes || []).map((p) => `${p.method} ${p.path}`);
    project.modelsCreated = [];
    project.techStack = { ...(project.techStack || {}), backend: `${plan.language} / ${plan.framework}`, database: plan.database };
    project.markModified && project.markModified("techStack");
    await project.save();
    ev("ok", "✓", `Plan: ${plan.language} / ${plan.framework}, ${plan.files.length} files, database ${plan.database}`);

    ev("step", "›", `Writing ${plan.files.length} files...`);
    const gen = await generateFiles({ llm: counted, requirement: project.requirement, plan, onProgress: (p) => p.batch.length && ev("step", "›", `Writing ${p.batch.join(", ")} (${p.done}/${p.total})`) });
    files = gen.files;
    if (gen.missing.length) ev("error", "✗", `The LLM did not produce: ${gen.missing.join(", ")}`);
    if (Object.keys(files).length === 0) return finish("FAILED", { reason: "The LLM produced no files.", plan: planSummary(plan), filesGenerated: 0, problems: gen.problems });
    await persist(projectId, files);
    project.generatedFiles = Object.keys(files);
    const root = path.join(exec.WORKSPACES_ROOT, projectId);
    project.workspacePath = root;
    await project.save();
    ev("ok", "✓", `Files written (${Object.keys(files).length})`);

    let validation = null;
    let lastFailure = "";
    for (let n = 1; n <= maxAttempts + 1; n++) {
      await writeWorkspace(root, files);
      ev("step", "›", n === 1 ? "Verifying with the real toolchain..." : `Re-verifying after fix ${n - 1}...`);
      validation = await verify({ workspace: root, plan, onStep: (t) => ev("step", "›", t), timeouts, deps: verifyDeps });
      attempts.push({ attempt: n, status: validation.status, failedStep: validation.failedStep || null, reason: validation.reason || null });
      if (validation.status !== "failed") break;
      ev("error", "✗", `Verification failed at ${validation.failedStep}`);
      if (n > maxAttempts) break;
      if (validation.failure === lastFailure) { ev("error", "✗", "The same failure repeated; stopping early."); break; }
      lastFailure = validation.failure;
      ev("step", "›", `Asking the LLM to fix it (attempt ${n}/${maxAttempts})...`);
      let fix;
      try { fix = await repairFiles({ llm: counted, requirement: project.requirement, plan, files, failure: validation, attempt: n }); }
      catch (e) { ev("error", "✗", `Repair call failed: ${e.message}`); attempts[attempts.length - 1].repairError = e.message; break; }
      attempts[attempts.length - 1].changedFiles = fix.changed;
      attempts[attempts.length - 1].repairProblems = fix.problems;
      if (!fix.changed.length) { ev("error", "✗", "The LLM returned no usable change."); break; }
      files = { ...files, ...fix.files };
      await persist(projectId, files);
      project.generatedFiles = Object.keys(files);
      await project.save();
      ev("ok", "✓", `Fix applied: ${fix.changed.join(", ")}`);
    }

    const status = validation.status === "passed" ? "VERIFIED" : validation.status === "skipped" ? "NOT_VERIFIED" : "FAILED";
    const lastStep = validation.steps && validation.steps[validation.steps.length - 1];
    return finish(status, {
      stack: `${plan.language} / ${plan.framework}`,
      database: plan.database,
      reason: status === "VERIFIED" ? undefined : validation.reason || `${validation.failedStep} still failing after ${attempts.length - 1} fix attempt(s)`,
      detail: status === "FAILED" && lastStep ? lastStep.output : undefined,
      filesGenerated: Object.keys(files).length,
      plan: planSummary(plan),
      validation: { status: validation.status, steps: validation.steps, testCases: validation.testCases, probes: validation.probes, reason: validation.reason },
      levels: computeLevels({ validation: { status: validation.status, reason: validation.reason, steps: validation.steps }, staticChecks: [], smoke: validation.status === "passed" && validation.probes && validation.probes.length ? { status: "passed" } : null }),
      attempts,
      llmCalls: calls,
      apisCreated: project.apisCreated,
      modelsCreated: [],
      disclaimer: "VERIFIED means the generated project's own tests ran and passed here, and (for servers) the HTTP checks in the plan passed against the running process. It does not mean production-ready: no load test, security audit or real-database integration test was performed.",
    });
  } catch (err) {
    ev("error", "✗", `Pipeline error: ${err.message}`);
    return finish("FAILED", { reason: err.message, plan: plan ? planSummary(plan) : null, filesGenerated: Object.keys(files).length, attempts, llmCalls: calls });
  }
}

const planSummary = (p) => ({ language: p.language, framework: p.framework, summary: p.summary, database: p.database, files: p.files, install: p.install, build: p.build, test: p.test, start: p.start || null, probes: p.probes || [], envVars: p.envVars });

module.exports = { runGenPipeline };
