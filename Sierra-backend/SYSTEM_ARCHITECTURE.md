# System architecture

```
UI / API  ->  runGenPipeline(projectId)                      src/gen/pipeline.js
                |
                |-- planner.js     LLM -> JSON plan, validated; rejected plans are re-prompted
                |-- generator.js   LLM -> files (delimited blocks), batched, with context of earlier files
                |-- verifier.js    install, build, test, test-quality, start server, HTTP probes (real toolchain)
                |-- repair.js      real failure output -> LLM -> changed files (test-gutting guard)
                |-- toolchain.js   allow-listed argv runner, no shell, scrubbed env, timeouts
                '-- fileFormat.js  untrusted-output parser: path safety, size caps
  statuses: VERIFIED | NOT_VERIFIED | FAILED      (report.attempts records every repair round)

src/agents/llm.js   Gemini -> Groq -> Anthropic with automatic fallback; askForJSON / askText
src/design/         system-design engine and diagrams (separate tool)
src/models, src/localStorage.js   MongoDB or in-memory store
```
