import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../services/api";
import { getSettings } from "../lib/settings";
import StackPicker from "../components/StackPicker";
import DesignSummary from "../components/DesignSummary";

const STEPS = ["Describe", "Stack", "Architecture", "Generate"];

export default function CreateProject() {
  const prefs = getSettings();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [requirement, setRequirement] = useState("");
  const [stacks, setStacks] = useState([]);
  const [stack, setStack] = useState(prefs.defaultStack);
  const [database, setDatabase] = useState(prefs.defaultDatabase);
  const [rps, setRps] = useState("");
  const [customStack, setCustomStack] = useState("");
  const [design, setDesign] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const navigate = useNavigate();

  useEffect(() => { api.listStacks().then((d) => setStacks(d.stacks)).catch((e) => setError(`Could not load stacks: ${e.message}`)); }, []);
  const def = stacks.find((s) => s.id === stack);
  const stackValue = customStack.trim() || stack;
  const stackLabel = customStack.trim() || def?.label || stack;

  async function reviewArchitecture() {
    setBusy(true); setError(null);
    try {
      setDesign(await api.design({ description: requirement, options: rps ? { expectedRps: Number(rps) } : {} }));
      setStep(2);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  async function generate() {
    setBusy(true); setError(null);
    try {
      const project = await api.createProject({ name, requirement, stack: stackValue, database: database.trim() || undefined });
      await api.generate(project.projectId);
      navigate(`/project/${project.projectId}`);
    } catch (e) { setError(e.message); setBusy(false); }
  }

  const canNext0 = name.trim() && requirement.trim().length >= 10;

  return (
    <div className="page page--narrow">
      <h1 className="page-title">Generate a backend</h1>
      <p className="page-subtitle">Describe it, choose a stack (or let the AI choose), review the architecture, then generate.</p>

      <div className="stepper">
        {STEPS.map((s, i) => (
          <div key={s} className={`step${i === step ? " is-active" : ""}${i < step ? " is-done" : ""}`}>
            <span className="step-num">{i < step ? "✓" : i + 1}</span><span>{s}</span>
          </div>
        ))}
      </div>

      {error && <div className="error-box" style={{ marginBottom: 16 }}>{error}</div>}

      {step === 0 && (
        <div className="form">
          <div>
            <label className="field-label">Project name</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Task Manager API" />
          </div>
          <div>
            <label className="field-label">Describe your backend</label>
            <textarea className="textarea" rows={7} value={requirement} onChange={(e) => setRequirement(e.target.value)} placeholder="Task management API with user registration, login and CRUD for tasks and categories." />
            <div className="hint">Describe any backend: entities and fields, auth, integrations, rules. The AI writes the code from this text, so be specific. At least one sentence.</div>
          </div>
          <div><button className="btn btn-primary" disabled={!canNext0} onClick={() => setStep(1)}>Continue</button></div>
        </div>
      )}

      {step === 1 && (
        <div className="form">
          <StackPicker stacks={stacks} value={stack} onChange={(id) => { setStack(id); setCustomStack(""); }} />
          <div>
            <label className="field-label">Or type any stack</label>
            <input className="input" value={customStack} onChange={(e) => setCustomStack(e.target.value)} placeholder="e.g. Kotlin + Ktor, Elixir + Phoenix, Go + Chi" />
            <div className="hint">Sierra writes the code with an LLM, so it is not limited to the cards above. It can only verify languages whose toolchain is installed on the server; otherwise the result is NOT_VERIFIED.</div>
          </div>
          <div className="grid-2">
            <div>
              <label className="field-label">Database</label>
              <input className="input" value={database} onChange={(e) => setDatabase(e.target.value)} placeholder="optional, e.g. PostgreSQL, SQLite, MongoDB" />
            </div>
            <div>
              <label className="field-label">Architecture</label>
              <input className="input" disabled value="Decided from your description" readOnly />
            </div>
          </div>
          <div>
            <label className="field-label">Expected traffic (requests/second, optional)</label>
            <input className="input input--mono" type="number" min="1" value={rps} onChange={(e) => setRps(e.target.value)} placeholder="e.g. 2000" style={{ maxWidth: 220 }} />
            <div className="hint">Used for the architecture review; the AI also sees it only if you mention it in the description.</div>
          </div>
          {def?.notes && <div className="note-box">{def.notes}</div>}
          <div className="row">
            <button className="btn" onClick={() => setStep(0)}>Back</button>
            <button className="btn btn-primary" disabled={busy || !stackValue} onClick={reviewArchitecture}>{busy ? "Analyzing…" : "Review architecture"}</button>
          </div>
        </div>
      )}

      {step === 2 && design && (
        <div className="form">
          <DesignSummary design={design} />
          <div className="note-box">This design is a recommendation for deployment. The AI will write the code for <span className="mono">{stackLabel}</span>{database ? <> with <span className="mono">{database}</span></> : null}; infrastructure files can be generated in the System design workspace.</div>
          <div className="row">
            <button className="btn" onClick={() => setStep(1)}>Back</button>
            <button className="btn" onClick={() => navigate("/design", { state: { description: requirement, design } })}>Open in design workspace</button>
            <button className="btn btn-primary" onClick={() => setStep(3)}>Approve and continue</button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="form">
          <div className="panel panel-pad">
            <div className="kv"><label>name</label><span>{name}</span></div>
            <div className="kv"><label>stack</label><span className="mono">{stackLabel}</span></div>
            <div className="kv"><label>database</label><span className="mono">{database || "chosen by the AI"}</span></div>
          </div>
          <div className="note-box">The AI plans the project, writes every file, then Sierra installs, builds and runs the project&apos;s own tests and starts the server to check it over HTTP. Failures go back to the AI to fix. The result is reported exactly as it happens: verified, failed, or not verified if a toolchain is missing.</div>
          <div className="row">
            <button className="btn" onClick={() => setStep(2)}>Back</button>
            <button className="btn btn-primary" disabled={busy} onClick={generate}>{busy ? "Starting…" : "Generate backend"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
