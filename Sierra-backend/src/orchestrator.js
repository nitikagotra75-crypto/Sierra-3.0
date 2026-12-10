// Sierra 3: one pipeline for every backend. See src/gen/pipeline.js.
const { runGenPipeline } = require("./gen/pipeline");

const runPipeline = (projectId, opts) => runGenPipeline(projectId, opts);

module.exports = { runPipeline };
