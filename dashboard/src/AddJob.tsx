import { useState } from "react";

export function AddJob({ onAdded }: { onAdded: () => Promise<void> }) {
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(form: HTMLFormElement) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error ?? "Couldn't save this job. Please try again.");
      }
      form.reset();
      setMessage({ text: "Job added. It gets a score in the next run.", failed: false });
      await onAdded();
    } catch (problem) {
      setMessage({ text: (problem as Error).message, failed: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="add">
      <summary>Add a job you found elsewhere</summary>
      <p>Copy the details from LinkedIn, Naukri or any other site.</p>
      <form onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
        <div className="filters">
          <label>Job title<input name="title" required maxLength={200} /></label>
          <label>Company<input name="company" required maxLength={200} /></label>
          <label>City<input name="location" required maxLength={200} placeholder="Gurugram, or Remote India" /></label>
          <label>Job link<input name="url" type="url" required maxLength={2000} placeholder="https://" /></label>
        </div>
        <label>Full job description<textarea name="description" rows={8} required maxLength={20000} /></label>
        <button className="button" disabled={busy}>Add job</button>
      </form>
      {message && <p className={message.failed ? "error" : undefined} role={message.failed ? "alert" : "status"}>{message.text}</p>}
    </details>
  );
}
