## Sierra 3.0

**Describe a backend in plain English. Sierra writes it, runs it, and tells you honestly whether it works.**

Sierra is an open-source AI backend generator. There are no prewritten project templates. For every request the LLM plans the project, writes every file, and Sierra then checks the result with the real toolchain on your machine. If something fails, the real error output goes back to the model to fix.

```
Your description ──► PLAN ──► WRITE ──► VERIFY ──► VERIFIED / NOT_VERIFIED / FAILED
                                ▲          │
                                └─ REPAIR ◄┘  (real error output → LLM, up to N attempts)
```

## How it works

1. **Plan.** The LLM reads your requirement and returns a plan: language, framework, file list, commands, tests, and the HTTP checks the finished server must pass. Sierra validates the plan (allow-listed commands only, tests required, safe paths) and asks again if it is rejected.
2. **Write.** The LLM writes every file in small batches. Each batch sees the plan and the files written so far.
3. **Verify.** Sierra runs, on your machine: install, build, the project's own tests, a test-quality check (zero tests or tests without assertions are rejected), then it **starts the server and calls it over HTTP** using the checks from the plan.
4. **Repair.** If any step fails, the real error output is sent back to the LLM, which fixes the files. A "fix" that deletes or guts tests is refused.
5. **Report.** You get one of three honest results:

| Status | Meaning |
|---|---|
| `VERIFIED` | Everything ran and passed: install, build, real tests, server start, HTTP checks. |
| `NOT_VERIFIED` | The code was written, but a required tool (for example `cargo`) is not installed here, so it could not be checked. |
| `FAILED` | The attempts ran out. The files are still delivered, together with the real error output. |

`VERIFIED` does not mean production-ready. Sierra does not load-test, security-audit or test against your production database.

## Features

- **Any backend you can describe**, not a fixed menu of project types.
- **Let the AI choose the stack, or choose your own.** Type any language, framework and database as free text (for example `Go + Gin` and `PostgreSQL`). Leave it on "Let the AI choose" and the planner picks a stack it can verify on your machine.
- **Only what you ask for.** No auth, Docker or CI is added unless your description asks for it. Docker and CI files are written by the LLM when requested, but Sierra does not build or run Docker.
- **Live progress** while it plans, writes, tests and repairs, then a **verification report** and a **repair history** showing what failed and what was changed.
- **File browser and zip download** for every generated project.
- **Provider fallback:** Gemini → Groq → Anthropic. If one fails (quota, outage, wrong model name), the next is used automatically.
- **System design workspace** and a **diagrams** tool for architecture sketches.

## Repository layout

| Folder | What it is |
|---|---|
| `Sierra-backend/` | Node.js + Express API: planner, generator, verifier, repair loop, LLM providers |
| `Sierra-frontend/` | React + Vite web app |

## Quick start

You need **Node.js 18+** and **an LLM API key** (Sierra cannot write code without one). Toolchains for the languages you want verified (Python, Go, Java, .NET, Rust, PHP, Ruby) are optional.

### 1. Backend

```bash
cd Sierra-backend
cp .env.example .env        # Windows: copy .env.example .env
```

Edit `.env`:

```env
PORT=5001
SIERRA_AUTH_SECRET=<at least 16 characters>   # protects Sierra logins
GEMINI_API_KEY=<your key>                     # one of Gemini / Groq / Anthropic is required
SIERRA_LLM_MODEL=<model name your key can use>

# Optional fallback
# GROQ_API_KEY=<your key>
# GROQ_MODEL=<model name>

# Optional
# MONGODB_URI=mongodb://localhost:27017/sierra   # store projects in MongoDB
# SIERRA_MAX_FIX_ATTEMPTS=4                      # repair rounds per project
# SIERRA_MAX_OUTPUT_TOKENS=8000                  # lower it if your provider rejects larger values
```

Delete any line you have no value for and never leave `<placeholders>` in the file. Then:

```bash
npm install
npm run doctor      # checks Node, LLM key, toolchains and .env
npm start           # http://localhost:5001
```

### 2. Frontend

```bash
cd Sierra-frontend
echo VITE_API_BASE=http://localhost:5001 > .env
npm install
npm run dev         # http://localhost:5173
```

Open http://localhost:5173, create an account, and describe a backend.

## Try these prompts

Start small, then go bigger. Leave the stack on "Let the AI choose".

- `A todo API: create, list, update, mark done and delete tasks.`
- `An expense tracker API. Categories have a monthly budget. Expenses have an amount, description, category and date and can be filtered by category and date range. GET /summary?month=2026-01 returns total spent and, per category, budget, spent, remaining and an over_budget flag. A category with expenses cannot be deleted. Store data in memory.`
- `A URL shortener: create short codes, redirect, count clicks, expired links return 410.`
- `A webhook receiver that verifies HMAC signatures, ignores duplicate event ids and passes valid events to an in-memory queue worker.`

## Which languages can be verified?

Any language the LLM can write can be generated. Sierra can verify it only if the toolchain is installed on the machine running Sierra:

| Installed tools | Verifiable output |
|---|---|
| `node`, `npm` | JavaScript / TypeScript (Express, Fastify, NestJS, ...) |
| `python3` | Python (FastAPI, Flask, Django, ...) |
| `go` | Go |
| `java` + `mvn` / `gradle` | Java / Kotlin (Spring Boot, ...) |
| `dotnet` | C# / ASP.NET Core |
| `cargo` | Rust |
| `php` + `composer`, `ruby` + `bundle` | PHP, Ruby |

If you ask for a stack whose tools are missing, you still get the files, with status `NOT_VERIFIED` and the reason. `npm run doctor` lists what is installed.

## Safety

To verify code, Sierra runs the code it just generated. It only starts allow-listed executables, with no shell, inside a per-project workspace, with hard timeouts, and with a scrubbed environment (no API keys or database URLs are passed on). This is **not** a sandbox against hostile code. **Run Sierra in a container or VM** if you do not fully trust the prompts it receives.

Never commit your `.env`. It is listed in `.gitignore`.

## API

Base URL `http://localhost:5001`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | Create an account / log in |
| GET | `/api/projects/stacks` | Quick-pick stack hints (any free-text stack is also accepted) |
| POST | `/api/projects` | Create a project `{name, requirement, stack?, database?}` |
| POST | `/api/projects/:id/generate` | Plan, write, verify, repair |
| GET | `/api/projects/:id/events` | Live progress (server-sent events) |
| GET | `/api/projects/:id/status` | Status and report |
| GET | `/api/projects/:id/files` | List and read generated files |
| GET | `/api/projects/:id/download` | Zip of the generated project |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `No LLM is configured` | Set `GEMINI_API_KEY` or `GROQ_API_KEY` in `.env` and restart the backend. |
| `All LLM providers failed ... 404` | The model name is wrong for your key. Copy the exact name from your provider's dashboard. |
| `... 400 ... max_tokens` | Lower `SIERRA_MAX_OUTPUT_TOKENS`, for example to 8000. |
| `429` / quota errors | You hit the provider's rate limit. Wait and generate again, or add a second provider. Free tiers allow only a few projects a day. |
| `NOT_VERIFIED: required tool(s) not installed` | Install that toolchain, or choose a stack you have. |
| `querySrv EBADNAME _mongodb._tcp...` | `MONGODB_URI` contains a placeholder. Use a real URI or delete the line. |
| `npm error code ETARGET` | Stale npm cache or lagging mirror: `npm cache clean --force`. |
| Login returns 503 | `SIERRA_AUTH_SECRET` is missing or shorter than 16 characters. |

## Tests

```bash
cd Sierra-backend && npm test
cd Sierra-frontend && npm test
```

The backend suite uses a scripted fake LLM (a model that first writes a buggy server and fixes it when shown the real failure) together with the real Node toolchain. It covers plan validation, file parsing and path safety, command allow-listing, environment scrubbing, the repair loop, the test-gutting guard, every status outcome, and the full flow over HTTP.

## Limitations

- **Code quality is your LLM's quality.** The tests prove that Sierra's loop (verify, repair, report truthfully) works. They do not measure how well a particular model writes code for your prompt.
- The automated tests exercise the Node toolchain. Verification for Python, Go, Java, .NET, Rust, PHP and Ruby uses the same runner and rules but is not covered by the test suite.
- HTTP checks compare status codes only, not response bodies.
- Docker, CI and cloud files can be generated on request but are not built or run by Sierra.

## Contributing

Issues and pull requests are welcome. Please run `npm test` in the folder you changed before opening a PR, and never include API keys or `.env` files.

## License

MIT. See `LICENSE`.

## Author

Nitika Gotra · [@nitikagotra75-crypto](https://github.com/nitikagotra75-crypto)
