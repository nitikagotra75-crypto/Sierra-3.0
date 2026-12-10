# Implementation status (Sierra 3, branch `sierra-3.0-generative`)

Vocabulary: IMPLEMENTED / STATICALLY VALIDATED / INTEGRATION TESTED / END-TO-END VERIFIED / BLOCKED.

| Capability | Status | Evidence |
|---|---|---|
| LLM planner with strict plan validation (allow-listed executables, tests required, probes sane) and re-prompt on rejection | INTEGRATION TESTED | `test/gen.test.js` |
| LLM file writer in batches with context, delimited file format, path/secret/size safety, truncation detection | INTEGRATION TESTED | `test/gen.test.js` |
| Verifier: install, build, test, test-quality gate, server start, health wait, HTTP probes; skipped when a tool is missing | INTEGRATION TESTED (Node toolchain) | `test/gen.test.js`, `test/api-generate.test.js` |
| Repair loop with real error output, early stop on repeated failure, guard against gutting tests, LLM call budget | INTEGRATION TESTED | `test/gen.test.js` |
| Whole product over HTTP (create, generate, status, files, download, schema) | END-TO-END VERIFIED against a fake Gemini server | `test/api-generate.test.js` |
| UI flow in a real browser (create, generate, Verified, report with repair history) | END-TO-END VERIFIED against a fake Gemini server | Playwright run, screenshots reviewed |
| Provider chain Gemini, Groq, Anthropic | INTEGRATION TESTED (fake servers) | `test/llm-fallback.test.js` |
| System design engine and diagrams (unchanged) | INTEGRATION TESTED | `test/design.test.js`, `test/diagrams.test.js` |
| Quality of code written by a real Gemini/Groq/Claude | **NOT VERIFIED here** (no API key available in the build environment) | try it with your key |
| Verification of Python / Go / Java / .NET / Rust output | IMPLEMENTED, **not exercised by tests** | same runner and rules as Node |
| Running Docker files the LLM writes | NOT IMPLEMENTED | never executed |

Removed in Sierra 3: the whole prewritten-template engine (stack generators, Redis/RabbitMQ/read-write-split templates, requirement parser) and its tests. They remain in git history on branch `sierra-2.0-engine`.
