# Testing report (Sierra 3)

Run: `npm test` (Node's built-in runner). Backend: last run: 40/40 passing.
Frontend: `npm test` (23 tests), `npx eslint .` clean, `npm run build` succeeds.

## What the backend tests prove

Using a scripted fake LLM (no network, no key) and the **real Node toolchain**:

- file format: delimited blocks parsed; `../x`, absolute paths, `.git`, `node_modules`, real `.env` refused; truncated output detected
- plan validation: non-allow-listed executables (`rm`), missing tests, unsafe paths, bad probes rejected; rejected plans are re-prompted with the reasons
- runner: refuses non-allow-listed commands, scrubs `GEMINI_API_KEY` / `MONGODB_URI` from the child environment, enforces timeouts
- repair guard: a "fix" that guts a test file is refused
- pipeline: a buggy first draft is caught by the real tests, the failure goes to the LLM, the fix is applied, final status VERIFIED; correct first draft needs no repair; a model that cannot fix it ends FAILED with files delivered; missing toolchain is NOT_VERIFIED; tests with no test cases are rejected; no LLM key is a clear FAILED (never a template); a server that never answers its health check fails the probe step
- HTTP API end to end: create, generate, poll, files, download (zip), schema, stacks hints

## What they do not prove

Real LLM output quality; Python/Go/Java/.NET verification; Docker. See `IMPLEMENTATION_STATUS.md`.
