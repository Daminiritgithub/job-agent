import { useState } from "react";
import { request, useAction, useData } from "./api";
import { Gmail } from "./Gmail";
import { Pause } from "./Pause";

interface SettingsData {
  tracks: string[];
  locations: string[];
  exclusions: string[];
  weights: Record<string, number>;
  ctcMinLpa: number | null;
  ctcMaxLpa: number | null;
  noticeDays: number;
  allowInternships: boolean;
  shortlistScore: number;
  priorityScore: number;
  paused: boolean;
  choices: { tracks: string[]; locations: string[] };
}

const PARTS: Record<string, string> = {
  skills: "Skills", experience: "Experience", responsibilities: "Day-to-day work", projects: "Projects",
  location: "Location", education: "Education", ctc: "Salary", notice: "Notice period",
};

export function Settings() {
  const { data, error, reload } = useData<SettingsData>("/settings");
  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading settings…</p>;
  return (
    <>
      <h1>Settings</h1>
      <section>
        <h2>Agent</h2>
        <Pause paused={data.paused} onChange={reload} />
      </section>
      <Gmail />
      <SettingsForm data={data} onSaved={reload} />
      <YourData />
    </>
  );
}

function SettingsForm({ data, onSaved }: { data: SettingsData; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  const first = data.tracks[0];

  async function save(form: FormData) {
    const number = (name: string) => (form.get(name) === "" ? null : Number(form.get(name)));
    const chosen = form.getAll("tracks") as string[];
    const favourite = form.get("first") as string;
    const body = {
      // The favourite goes first and is always switched on. The others keep their order.
      tracks: [favourite, ...[...data.tracks, ...data.choices.tracks].filter((name, index, all) =>
        name !== favourite && chosen.includes(name) && all.indexOf(name) === index)],
      locations: form.getAll("locations"),
      exclusions: String(form.get("exclusions")).split(/[,\n]/).map((word) => word.trim()).filter(Boolean),
      weights: Object.fromEntries(Object.keys(PARTS).map((part) => [part, number(`weight_${part}`)])),
      ctcMinLpa: number("ctcMinLpa"), ctcMaxLpa: number("ctcMaxLpa"), noticeDays: number("noticeDays"),
      allowInternships: form.has("allowInternships"),
      shortlistScore: number("shortlistScore"), priorityScore: number("priorityScore"),
    };
    setSaved(false);
    if (await run(() => request("PUT", "/settings", body))) {
      setSaved(true);
      await onSaved();
    }
  }

  return (
    <form className="settings" onChange={() => setSaved(false)} onSubmit={(event) => { event.preventDefault(); void save(new FormData(event.currentTarget)); }}>
      <h2>Jobs you want</h2>
      <label>First choice
        <select name="first" defaultValue={first}>{data.choices.tracks.map((name) => <option key={name}>{name}</option>)}</select>
      </label>
      <Choices title="Also include" name="tracks" options={data.choices.tracks} chosen={data.tracks} />
      <Choices title="Cities" name="locations" options={data.choices.locations} chosen={data.locations} />
      <label className="check"><input type="checkbox" name="allowInternships" defaultChecked={data.allowInternships} />Include internships</label>
      <label>Words or companies to skip, separated by commas
        <textarea name="exclusions" rows={2} defaultValue={data.exclusions.join(", ")} />
      </label>

      <h2>Salary and notice</h2>
      <div className="filters">
        <NumberField label="Lowest salary (LPA)" name="ctcMinLpa" value={data.ctcMinLpa} step="0.1" optional />
        <NumberField label="Highest salary (LPA)" name="ctcMaxLpa" value={data.ctcMaxLpa} step="0.1" optional />
        <NumberField label="Notice period (days)" name="noticeDays" value={data.noticeDays} />
      </div>
      <p>Used only for scoring. The agent never shares these without your approval.</p>

      <details>
        <summary>Scoring</summary>
        <p>A higher number makes that part count more.</p>
        <div className="filters">
          {Object.entries(PARTS).map(([part, label]) => <NumberField key={part} label={label} name={`weight_${part}`} value={data.weights[part] ?? 0} />)}
          <NumberField label="Shortlist from" name="shortlistScore" value={data.shortlistScore} />
          <NumberField label="Priority from" name="priorityScore" value={data.priorityScore} />
        </div>
      </details>

      <div className="actions">
        <button className="button" disabled={busy}>Save settings</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p role="status">Saved. Jobs get new scores in the next run.</p>}
    </form>
  );
}

function Choices({ title, name, options, chosen }: { title: string; name: string; options: string[]; chosen: string[] }) {
  return (
    <fieldset>
      <legend>{title}</legend>
      {options.map((option) => (
        <label className="check" key={option}><input type="checkbox" name={name} value={option} defaultChecked={chosen.includes(option)} />{option}</label>
      ))}
    </fieldset>
  );
}

function NumberField({ label, name, value, step = "1", optional = false }: { label: string; name: string; value: number | null; step?: string; optional?: boolean }) {
  return <label>{label}<input type="number" name={name} min="0" step={step} required={!optional} defaultValue={value ?? ""} /></label>;
}

function YourData() {
  const [typed, setTyped] = useState("");
  const { busy, error, run } = useAction();

  async function download() {
    const everything: Record<string, unknown[]> = {};
    for (const table of await request<string[]>("GET", "/data")) {
      const rows: unknown[] = [];
      let after: number | null = 0;
      while (after !== null) {
        const page: { rows: unknown[]; next: number | null } = await request("GET", `/data/${table}?after=${after}`);
        rows.push(...page.rows);
        after = page.next;
      }
      everything[table] = rows;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(everything, null, 2)], { type: "application/json" }));
    link.download = `job-agent-data-${new Date().toLocaleDateString("en-CA")}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <section>
      <h2>Your data</h2>
      <p>The download has everything except resume files. Get those from the Resumes page.</p>
      <div className="actions"><button className="quiet" disabled={busy} onClick={() => void run(download)}>Download my data</button></div>
      <details>
        <summary>Delete all my data</summary>
        <p>This erases your profile, settings, jobs, resumes and applications, then signs you out. It can't be undone.</p>
        <form className="inline" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => { await request("POST", "/data/delete", { confirm: typed }); location.reload(); });
        }}>
          <label>Type DELETE to confirm<input value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} /></label>
          <button className="quiet stop" disabled={busy || typed !== "DELETE"}>Delete everything</button>
        </form>
      </details>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
