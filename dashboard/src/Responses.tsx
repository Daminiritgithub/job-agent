import { useState } from "react";
import { request, showMoment, statusLabel, useAction, useData } from "./api";

interface Message {
  id: string; sender: string; subject: string; snippet: string | null; category: string; suggestedReply: string | null; receivedAt: string;
  handled: number; applicationId: string | null; applicationStatus: string | null; company: string | null; title: string | null;
}

const CATEGORIES: Record<string, string> = {
  interview: "Interview", recruiter_call: "Recruiter call", confirmation: "Application received", rejection: "Rejection", assessment: "Assessment", other: "Other",
};
/** The application status each kind of email points to. */
const NEXT_STATUS: Record<string, string> = { interview: "interview", assessment: "assessment", rejection: "rejected" };

export function Responses() {
  const { data, error, reload } = useData<Message[]>("/messages");
  const [category, setCategory] = useState("");
  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading responses…</p>;
  const shown = data.filter((item) => !category || item.category === category);
  return (
    <>
      <h1>Recruiter responses</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {data.length === 0 ? <p>No responses yet. They appear here after Gmail is connected in <a href="#settings">Settings</a> and checked.</p> : (
        <>
          <p>The app never replies for you. Copy a suggested reply, check it, and send it from Gmail.</p>
          <div className="filters">
            <label>Kind
              <select value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="">All ({data.length})</option>
                {Object.entries(CATEGORIES).map(([value, label]) =>
                  <option key={value} value={value}>{label} ({data.filter((item) => item.category === value).length})</option>)}
              </select>
            </label>
          </div>
          {shown.length > 0
            ? <ul className="cards">{shown.map((item) => <MessageItem key={item.id} item={item} onChange={reload} />)}</ul>
            : <p>No responses of this kind.</p>}
        </>
      )}
    </>
  );
}

function MessageItem({ item, onChange }: { item: Message; onChange: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [copied, setCopied] = useState(false);
  const next = NEXT_STATUS[item.category];
  return (
    <li>
      <div className="title"><strong>{item.subject}</strong><span className={`chip ${item.handled ? "" : item.category}`}>{item.handled ? "Done" : CATEGORIES[item.category]}</span></div>
      <span>{item.sender}{item.company ? ` · ${item.title} at ${item.company}` : ""}</span>
      <small>{showMoment(item.receivedAt)}</small>
      {item.snippet && <span>{item.snippet}</span>}
      {item.suggestedReply && (
        <details>
          <summary>Suggested reply</summary>
          <div className="description">{item.suggestedReply}</div>
          <div className="actions">
            <button className="quiet" onClick={() => void run(async () => {
              await navigator.clipboard.writeText(item.suggestedReply!).catch(() => { throw new Error("Couldn't copy. Select the text and copy it yourself."); });
              setCopied(true);
            })}>{copied ? "Copied" : "Copy reply"}</button>
          </div>
        </details>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <a className="quiet" href={`https://mail.google.com/mail/#all/${encodeURIComponent(item.id)}`} target="_blank" rel="noopener noreferrer" aria-label={`Open in Gmail: ${item.subject}`}>Open in Gmail</a>
        {next && item.applicationId && item.applicationStatus !== next && (
          <button className="quiet" disabled={busy} onClick={() => void run(async () => {
            await request("PATCH", `/applications/${item.applicationId}`, { status: next });
            await onChange();
          })}>Mark application as {statusLabel(next).toLowerCase()}</button>
        )}
        <button className="quiet" disabled={busy} aria-label={`${item.handled ? "Not done" : "Done"}: ${item.subject}`} onClick={() => void run(async () => {
          await request("PUT", `/messages/${encodeURIComponent(item.id)}`, { handled: !item.handled });
          await onChange();
        })}>{item.handled ? "Not done" : "Done"}</button>
      </div>
    </li>
  );
}
