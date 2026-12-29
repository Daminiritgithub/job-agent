import { useState } from "react";
import { request, STATUSES, statusLabel, useAction } from "./api";
import { celebrate } from "./Look";

/** Shows the application's status, or lets the owner prepare it or record that they applied. */
export function Applied({ jobId, name, status, hasResume, onChange }: { jobId: string; name: string; status: string | null; hasResume: boolean; onChange: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const today = new Date().toLocaleDateString("en-CA");      // 2026-12-29, in local time

  if (status) {
    const sent = status in STATUSES;
    return <a className="quiet" href={sent ? "#applications" : "#approvals"} aria-label={`${statusLabel(status)}: ${name}`}>{statusLabel(status)}{sent && " ✓"}</a>;
  }
  if (!open) {
    return (
      <>
        {hasResume && <button className="button" disabled={busy} aria-label={`Prepare application: ${name}`} onClick={async () => {
          if (await run(() => request("POST", "/approvals", { jobId }))) location.hash = "#approvals";
        }}>{busy ? "Preparing…" : "Prepare application"}</button>}
        <button className="quiet" aria-label={`I applied: ${name}`} onClick={() => setOpen(true)}>I applied</button>
        {error && <p className="error" role="alert">{error}</p>}
      </>
    );
  }
  return (
    <form className="inline" onSubmit={async (event) => {
      event.preventDefault();
      const appliedOn = new FormData(event.currentTarget).get("day");
      if (await run(() => request("POST", "/applications", { jobId, appliedOn }))) {
        setOpen(false);
        celebrate(name);
        await onChange();
      }
    }}>
      <label>Applied on<input type="date" name="day" required defaultValue={today} max={today} /></label>
      <button className="button" disabled={busy}>Save</button>
      <button type="button" className="quiet" onClick={() => setOpen(false)}>Cancel</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
