# Sierra 3 — Backend

Sierra writes a backend **for whatever you describe** and then **proves it works**. There are no prewritten project templates.

1. An LLM reads your requirement and **plans** the project: language, framework, files, commands, tests, and the HTTP checks the finished server must pass.
2. The LLM **writes every file**, in small batches, each batch seeing the plan and the files already written.
3. Sierra **verifies it with the real toolchain**: install, build, run the project's own tests, then start the server and call it over HTTP.
4. If anything fails, the **real error output goes back to the LLM**, which fixes the code. This repeats until it passes or the attempts run out.
5. The result is reported honestly: `VERIFIED`, `NOT_VERIFIED` (a required tool is missing here) or `FAILED`.

> Example: `A library API: books (title, author, isbn), members, loans, borrowing rules (max 3 books per member), JWT login for members.`
> Or: `A webhook receiver that verifies HMAC signatures, de-duplicates events and forwards them to a queue worker.`
> Or: `A GraphQL service for a blog with comments and tags.` Any backend you can describe.

Frontend: https://github.com/nitikagotra75-crypto/Sierra-frontend

## What "correct" means here

`VERIFIED` is only reported when **all** of this happened on the machine running Sierra:

- dependencies installed and the project built,
- the project's own test command ran **and passed**, and the tests contain real test cases and assertions (zero tests, or tests with no assertions, are rejected),
- for servers: the process started, answered its health check, and **every HTTP probe in the plan returned the promised status** (a check that does not depend on the LLM-written tests).

The repair loop cannot cheat: a "fix" that deletes or guts tests is refused. A missing toolchain is `NOT_VERIFIED`, never a pass. If every attempt fails, you get `FAILED` with the real output, and the files stay downloadable.

`VERIFIED` does not mean production-ready: Sierra does not load-test, security-audit or test against a real production database.

## Quick start

Requirements: **Node.js 18+** and **an LLM API key** (Sierra cannot write code without one). Toolchains for the languages you want verified (Python, Go, Java, .NET, ...) are optional.

```bash
cd Sierra-backend
cp .env.example .env        # Windows: copy .env.example .env
# edit .env: set SIERRA_AUTH_SECRET and GEMINI_API_KEY (or GROQ_API_KEY)
npm install
npm run doctor              # checks Node, LLM key, toolchains, registry, .env
npm start                   # http://localhost:5001
```

Then start the frontend (`Sierra-frontend`: `npm install`, `npm run dev`, open http://localhost:5173).

### `.env`

```env
PORT=5001
SIERRA_AUTH_SECRET=<at least 16 characters>        # Sierra login/signup
GEMINI_API_KEY=<your key>                          # REQUIRED: one of Gemini / Groq / Anthropic
SIERRA_LLM_MODEL=gemini-2.5-flash                  # the Gemini model name to use
# GROQ_API_KEY=            GROQ_MODEL=llama-3.3-70b-versatile     # fallback if Gemini fails
# MONGODB_URI=mongodb://localhost:27017/sierra     # optional: store projects in MongoDB (default: in memory)
# SIERRA_MAX_FIX_ATTEMPTS=4                        # repair rounds per project
# SIERRA_MAX_OUTPUT_TOKENS=16000                   # per LLM call; lower it if your provider rejects this value
```

Delete lines you have no value for; never leave `<placeholders>`. The frontend needs `VITE_API_BASE=http://localhost:5001` in its own `.env`.

Providers are tried in order Gemini → Groq → Anthropic, using whichever keys are set; if one errors (quota, outage, bad model name) the next is used.

## Which languages can be verified?

Any language the LLM can write can be **generated**. Sierra can **verify** it if the toolchain is installed on the machine running Sierra:

| Toolchain on this machine | Verified languages |
|---|---|
| `node` + `npm` | JavaScript / TypeScript (Express, Fastify, NestJS, ...) |
| `python3` | Python (FastAPI, Flask, Django, ...) |
| `go` | Go |
| `java` + `mvn` or `gradle` | Java / Kotlin (Spring Boot, ...) |
| `dotnet` | C# / ASP.NET Core |
| `cargo` | Rust |
| `php` + `composer`, `ruby` + `bundle` | PHP, Ruby |

Leave the stack on **"Let the AI choose"** and the planner picks a language whose toolchain is installed, so the result can be verified. If you ask for a stack whose tools are missing, you still get the files, with status `NOT_VERIFIED` and the reason.

## Safety of running generated code

Generated code is run to verify it. Sierra only starts allow-listed executables (`node`, `npm`, `python3`, `go`, `mvn`, ...) with **no shell**, inside a per-project workspace, with hard timeouts and a **scrubbed environment** (no API keys, no database URLs). This is not a sandbox against hostile code: **run Sierra in a container or VM** if you do not trust the prompts it receives.

## API

Base URL `http://localhost:5001`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login`, GET `/api/auth/me` | Sierra account |
| GET | `/api/projects/stacks` | Quick-pick hints (`auto`, Express, FastAPI, Go, Spring, ...). Not a menu: any free-text stack is accepted |
| POST | `/api/projects` | Create `{name, requirement, stack?, database?}` |
| POST | `/api/projects/:id/generate` | Plan, write, verify, repair |
| GET | `/api/projects/:id/events` | Live progress (server-sent events) |
| GET | `/api/projects/:id/status` | `{status, report}` |
| GET | `/api/projects/:id/files`, `/files/*` | List / read generated files |
| GET | `/api/projects/:id/schema` | The plan: stack, database, files, endpoints |
| GET | `/api/projects/:id/download` | Zip of the generated project |
| POST | `/api/design`, `/api/design/infra` | System design and deployment-file suggestions |
| GET/POST/PUT/DELETE | `/api/diagrams` | Saved diagrams with versions |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `FAILED: No LLM is configured` | Set `GEMINI_API_KEY` or `GROQ_API_KEY` in `.env`, restart. |
| `All LLM providers failed ... 404` | `SIERRA_LLM_MODEL` is not a model your key can use. Copy the exact model name from your provider. |
| `... 400 ... max_tokens` | Lower `SIERRA_MAX_OUTPUT_TOKENS` (for example 8000). |
| `NOT_VERIFIED: required tool(s) not installed` | Install that toolchain, or choose a stack you have. |
| `querySrv EBADNAME _mongodb._tcp.<cluster>...` | `MONGODB_URI` holds a placeholder. Use a real URI or delete the line. |
| `npm error code ETARGET` | Stale npm cache or lagging mirror: `npm cache clean --force`, or `npm install --before=<date ~2 weeks ago>`. Sierra retries this itself for generated projects. |
| Login returns 503 | `SIERRA_AUTH_SECRET` missing or shorter than 16 characters. |

## Tests

```bash
npm test
```
The suite uses a **scripted fake LLM** (a model that first writes a buggy server, then fixes it when shown the real failure) and runs the real Node toolchain: planning, file parsing and path safety, command allow-listing, environment scrubbing, the repair loop, the test-gutting guard, every status outcome, and the whole product over HTTP. See `TESTING_REPORT.md`.

## Honest limits

- **The quality of the generated code is the quality of your LLM.** The tests here prove Sierra's loop is correct (verify, repair, report truthfully); they do not measure how good Gemini or Groq are at your prompts. That is your first real check: use a real key and try your own requirements.
- Verification of languages other than Node was not exercised in this repository's tests (no Python/Go/Java fixtures); it uses the same runner and rules.
- Docker is never run by Sierra. If you ask for Docker files, the LLM writes them, but they are not built.
- Probes check status codes only, not response bodies.

Details: `IMPLEMENTATION_STATUS.md`, `TESTING_REPORT.md`.

## Author

Nitika Gotra — [@nitikagotra75-crypto](https://github.com/nitikagotra75-crypto)
