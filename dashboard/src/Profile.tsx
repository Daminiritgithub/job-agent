import { useEffect, useState } from "react";

interface Fact {
  id: string;
  section: string;
  text: string;
  evidence: string;
  question?: string;
}

interface ProfileData {
  fullName: string;
  sourceFile: string;
  facts: Fact[];
  confirmedAt: string | null;
}

async function send(method: string, path: string, body?: string) {
  const response = await fetch(`/api/profile${path}`, { method, body });
  if (response.ok) return;
  const problem = await response.json().catch(() => null);
  throw new Error(problem?.error ?? "Something went wrong. Please try again.");
}

export function Profile() {
  const [profile, setProfile] = useState<ProfileData | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch("/api/profile");
    if (!response.ok) throw new Error("Couldn't load your profile. Refresh the page to try again.");
    setProfile(await response.json());
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await load();
      return true;
    } catch (problem) {
      setError((problem as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void run(async () => {}); }, []);

  const message = error && <p className="error" role="alert">{error}</p>;
  if (profile === undefined) return message || <p>Loading your profile…</p>;

  const upload = (
    <label className="button file">
      Choose profile file
      <input type="file" accept="application/json,.json" disabled={busy} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void run(async () => send("PUT", "", await file.text()));
      }} />
    </label>
  );

  if (profile === null) {
    return (
      <>
        <h1>Add your master resume</h1>
        <p>Choose <code>private/profile.json</code> from the project folder. It holds the facts from your resume.</p>
        {message}
        {upload}
      </>
    );
  }

  const open = profile.facts.filter((fact) => fact.question);
  const settled = profile.facts.filter((fact) => !fact.question);
  const sections = [...new Set(settled.map((fact) => fact.section))];
  const save = (fact: Fact, text: string) =>
    run(() => send("PATCH", `/facts/${encodeURIComponent(fact.id)}`, JSON.stringify({ text })));

  return (
    <>
      <h1>{profile.confirmedAt ? "Your profile is confirmed" : "Check your profile"}</h1>
      <p>
        {profile.confirmedAt
          ? "Resumes will use only these facts. If you change one, you'll confirm the profile again."
          : "No resume can be made until you confirm these facts. Resumes will use nothing else."}
      </p>
      {message}

      {open.length > 0 && (
        <section>
          <h2>{open.length === 1 ? "1 question to answer" : `${open.length} questions to answer`}</h2>
          <ul className="facts">{open.map((fact) => <FactItem key={fact.id} fact={fact} busy={busy} onSave={save} />)}</ul>
        </section>
      )}

      {sections.map((section) => (
        <section key={section}>
          <h2>{section}</h2>
          <ul className="facts">
            {settled.filter((fact) => fact.section === section)
              .map((fact) => <FactItem key={fact.id} fact={fact} busy={busy} onSave={save} />)}
          </ul>
        </section>
      ))}

      {!profile.confirmedAt && (
        <section className="confirm">
          <p>{open.length ? "Answer the questions above to continue." : "Confirm only if everything here is true."}</p>
          <button className="button" disabled={busy || open.length > 0} onClick={() => void run(() => send("POST", "/confirm"))}>
            Confirm my profile
          </button>
        </section>
      )}
      <details>
        <summary>Replace this profile</summary>
        <p>A new file replaces every fact and answer here.</p>
        {upload}
      </details>
    </>
  );
}

function FactItem({ fact, busy, onSave }: { fact: Fact; busy: boolean; onSave: (fact: Fact, text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    return (
      <li>
        <form onSubmit={async (event) => {
          event.preventDefault();
          if (await onSave(fact, draft)) setDraft(null);
        }}>
          <label>
            {fact.question ?? "Correct this fact"}
            <textarea autoFocus rows={3} maxLength={1000} required value={draft} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <div className="actions">
            <button className="button" disabled={busy}>Save</button>
            <button type="button" className="quiet" onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li>
      {fact.question && <strong>{fact.question}</strong>}
      <span>{fact.text}</span>
      <small>Source: {fact.evidence}</small>
      <div className="actions">
        {fact.question && (
          <button className="quiet" disabled={busy} onClick={() => void onSave(fact, fact.text)}>This is correct</button>
        )}
        <button className="quiet" disabled={busy} aria-label={`Edit: ${fact.text}`} onClick={() => setDraft(fact.text)}>Edit</button>
      </div>
    </li>
  );
}
