const { v4: uuid } = require("uuid");
const { Project, ProjectFile, TestRun } = require("../models");
const { runPipeline } = require("../orchestrator");

const bad = (msg, code = 400) => Object.assign(new Error(msg), { statusCode: code });
const hint = (v, name) => {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || v.length > 80 || /[\n\r]/.test(v)) throw bad(`${name} must be a short text`);
  return v.trim();
};

/**
 * stack and database are free-text hints for the LLM ("auto" lets it choose). They are not a menu of templates:
 * Sierra can plan any backend the LLM can write and the toolchain can run.
 */
async function createProject({ name, requirement, stack, database, architecture, features }) {
  if (!name || !requirement) throw bad("name and requirement are required");
  if (features != null && (typeof features !== "object" || Array.isArray(features))) throw bad("features must be an object");
  const stackHint = hint(stack, "stack") || "auto";
  return Project.create({
    projectId: uuid(),
    name,
    requirement,
    techStack: { backend: stackHint === "auto" ? "chosen by the AI" : stackHint, stack: stackHint, architecture: hint(architecture, "architecture") || undefined, database: hint(database, "database"), testing: "generated tests, run by Sierra", features: features || {} },
  });
}

async function listProjects() {
  return Project.find().sort({ createdAt: -1 }).limit(50);
}

async function getProject(projectId) {
  const project = await Project.findOne({ projectId });
  if (!project) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  return project;
}

async function startGeneration(projectId) {
  // Confirms the project exists, then fires the pipeline in the background.
  // Progress is delivered over SSE at /:id/events, not in this response.
  await getProject(projectId);
  runPipeline(projectId).catch((e) => console.error("[pipeline] fatal", e));
}

async function listFiles(projectId) {
  const files = await ProjectFile.find({ projectId }, "path -_id").sort({ path: 1 });
  return files.map((f) => f.path);
}

async function getFile(projectId, filePath) {
  const file = await ProjectFile.findOne({ projectId, path: filePath });
  if (!file) {
    const err = new Error("file not found");
    err.statusCode = 404;
    throw err;
  }
  return file;
}

async function getTestResults(projectId) {
  return TestRun.find({ projectId }).sort({ createdAt: 1 });
}

async function listRecentRuns(limit = 50) {
  const runs = await TestRun.find({}).sort({ createdAt: -1 }).limit(limit);
  const projects = await Project.find({});
  const nameById = Object.fromEntries(projects.map((p) => [p.projectId, p.name]));
  return runs.map((r) => {
    const plain = typeof r.toObject === "function" ? r.toObject() : r;
    return { ...plain, projectName: nameById[plain.projectId] || plain.projectId };
  });
}

async function getStatus(projectId) {
  const project = await getProject(projectId);
  return { status: project.finalStatus, report: project.report };
}

async function getSchema(projectId) {
  const project = await getProject(projectId);
  const plan = project.analysis && project.analysis.plan;
  return {
    stack: plan ? `${plan.language} / ${plan.framework}` : project.techStack && project.techStack.stack,
    database: plan ? plan.database : project.techStack && project.techStack.database,
    needsAuth: null,
    entities: [],
    summary: plan ? plan.summary : null,
    endpoints: project.apisCreated || [],
    files: plan ? plan.files : [],
  };
}

async function getZip(projectId) {
  const { createZip } = require("../utils/zip");
  const project = await getProject(projectId);
  const files = await ProjectFile.find({ projectId });
  if (!files.length) { const err = new Error("no generated files yet"); err.statusCode = 404; throw err; }
  return { name: project.name, buffer: createZip(Object.fromEntries(files.map((f) => [f.path, f.content]))) };
}

module.exports = {
  getSchema,
  getZip,
  createProject,
  listProjects,
  getProject,
  startGeneration,
  listFiles,
  getFile,
  getTestResults,
  listRecentRuns,
  getStatus,
};