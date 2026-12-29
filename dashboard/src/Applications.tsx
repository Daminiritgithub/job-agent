import { useState } from "react";
import { request, showDay, STATUSES, statusLabel, useAction, useData } from "./api";
import { Company } from "./Look";

interface Application {
  id: string;
  status: string;
  appliedAt: string | null;
  notes: string | null;
  resumeId: string | null;
  company: string;
  title: string;
  location: string;
  url: string;
}

export function Applications() {
  const { data, error, reload } = useData<Application[]>("/applications");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");

  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading applications…</p>;
  const words = search.toLowerCase().split(/\s+/);
  const shown = data.filter((item) =>
    (!status || item.status === status) && words.every((word) => `${item.title} ${item.company}`.toLowerCase().includes(word)));

  return (
    <>
      <h1>Applications</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {data.length === 0 ? <p>No applications yet. Choose "Prepare application" on a job in Matches. If you've already applied, choose "I applied".</p> : (
        <>
          <div className="filters">
            <label>Search<input type="search" placeholder="Title or company" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label>Status
              <select value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">All ({data.length})</option>
                {Object.entries(STATUSES).map(([value, label]) =>
                  <option key={value} value={value}>{label} ({data.filter((item) => item.status === value).length})</option>)}
              </select>
            </label>
          </div>
          {shown.length > 0
            ? <ul className="cards">{shown.map((item) => <ApplicationItem key={item.id} item={item} onChange={reload} />)}</ul>
            : <p>No applications match these filters.</p>}
        </>
      )}
    </>
  );
}

function ApplicationItem({ item, onChange }: { item: Application; onChange: () => Promise<void> }) {
  const [notes, setNotes] = useState(item.notes ?? "");
  const { busy, error, run } = useAction();
  const name = `${item.title} at ${item.company}`;
  const change = (body: object) => run(async () => { await request("PATCH", `/applications/${item.id}`, body); await onChange(); });

  return (
    <li>
      <div className="title">
        <Company name={item.company} />
        <div><strong>{item.title}</strong><span>{item.company}{item.location ? ` · ${item.location}` : ""}</span></div>
        <span className={`chip ${item.status}`}>{statusLabel(item.status)}</span>
      </div>
      {item.appliedAt && <small>Applied {showDay(item.appliedAt)}</small>}
      {item.appliedAt ? (
        <label className="field">Status
          <select aria-label={`Status of ${name}`} value={item.status} disabled={busy} onChange={(event) => void change({ status: event.target.value })}>
            {Object.entries(STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      ) : <span>{statusLabel(item.status)}. <a href="#approvals">Continue in Approvals</a></span>}
      <form className="field" onSubmit={(event) => { event.preventDefault(); void change({ notes }); }}>
        <label>Notes<textarea rows={2} maxLength={5000} aria-label={`Notes for ${name}`} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
        {notes.trim() !== (item.notes ?? "") && <button className="button" disabled={busy}>Save note</button>}
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        {item.resumeId && <a className="quiet" href={`/api/resumes/${item.resumeId}/pdf`} target="_blank" rel="noopener" aria-label={`Open resume for ${name}`}>Resume</a>}
        <a className="quiet" href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open job page for ${name}`}>Open job page</a>
        <button className="quiet stop" disabled={busy} aria-label={`Remove application for ${name}`} onClick={() => {
          if (confirm(`Remove your application for ${name}? Its status and notes will be deleted.`)) {
            void run(async () => { await request("DELETE", `/applications/${item.id}`); await onChange(); });
          }
        }}>Remove</button>
      </div>
    </li>
  );
}
