import { useState } from "react";
import { request, useAction, useData } from "./api";
import { celebrate } from "./Look";

interface Question {
  id: string;
  kind: string;
  question: string;
  required: boolean;
  choices: string[] | null;
  multiple: boolean;
  fromListing: boolean;
  suggestedAnswer: string | null;
  /** Several choices are kept one per line. */
  answer: string | null;
  status: "pending" | "approved" | "declined";
}
interface Application {
  id: string;
  status: string;
  company: string;
  title: string;
  location: string;
  url: string;
  resumeId: string | null;
  closed: boolean;
  hasForm: boolean;
  questions: Question[];
}
interface Data { details: { label: string; value: string }[]; applications: Application[] }
type Change = () => Promise<void>;

const KINDS: Record<string, string> = {
  salary: "Salary", legal: "Legal", demographic: "Personal details", relocation: "Location or hours", unknown_question: "Question",
};

export function Approvals() {
  const { data, error, reload } = useData<Data>("/approvals");
  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading approvals…</p>;
  return (
    <>
      <h1>Approvals</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {data.applications.length === 0
        ? <p>Nothing is waiting for you. To start an application, choose <strong>Prepare application</strong> on a job in <a href="#matches">Matches</a>.</p>
        : <p>The app never sends an application. You answer the questions and approve, then apply on the company's site.</p>}
      {data.applications.map((item) => <Waiting key={item.id} item={item} details={data.details} onChange={reload} />)}
    </>
  );
}

function Waiting({ item, details, onChange }: { item: Application; details: Data["details"]; onChange: Change }) {
  const { busy, error, run } = useAction();
  const name = `${item.title} at ${item.company}`;
  const open = item.questions.filter((question) => question.status !== "approved").length;
  const approved = item.status === "approved";
  const today = new Date().toLocaleDateString("en-CA");
  const act = (action: () => Promise<unknown>) => void run(async () => { await action(); await onChange(); });

  return (
    <section>
      <h2>{name}</h2>
      {item.closed && <p className="error">This job is no longer listed. It may have closed.</p>}
      <ul className="facts">
        {item.questions.map((question) => <QuestionItem key={question.id} question={question} onChange={onChange} />)}
        <li>
          {!item.hasForm && <span>This company doesn't publish its form's questions. Open the job page, and add any question about salary, legal terms, relocation or personal details here.</span>}
          <AddQuestion id={item.id} name={name} onChange={onChange} />
        </li>
        <li>
          <details open={approved}>
            <summary>Resume and details to copy</summary>
            <dl className="reasons">
              {details.map((detail) => <div key={detail.label}><dt>{detail.label}</dt><dd className="copy">{detail.value} <Copy text={detail.value} label={detail.label} /></dd></div>)}
            </dl>
          </details>
          <div className="actions">
            {item.resumeId && <a className="quiet" href={`/api/resumes/${item.resumeId}/pdf`} target="_blank" rel="noopener" aria-label={`Resume for ${name}`}>Resume</a>}
            {item.resumeId && <a className="quiet" href={`/api/resumes/${item.resumeId}/cover_letter`} aria-label={`Cover letter for ${name}`}>Cover letter</a>}
            <a className="quiet" href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open job page for ${name}`}>Open job page</a>
          </div>
        </li>
        <li>
          {approved ? (
            <>
              <strong>Approved. Now apply on the job page.</strong>
              <form className="inline" onSubmit={(event) => {
                event.preventDefault();
                const appliedOn = new FormData(event.currentTarget).get("day");
                act(async () => { await request("POST", `/approvals/${item.id}/submitted`, { appliedOn }); celebrate(name); });
              }}>
                <label>Applied on<input type="date" name="day" required defaultValue={today} max={today} /></label>
                <button className="button" disabled={busy} aria-label={`I applied: ${name}`}>I applied</button>
              </form>
            </>
          ) : (
            <>
              <span role="status">{open === 0 ? "Check your answers and the resume, then approve." : open === 1 ? "1 question needs your answer." : `${open} questions need your answer.`}</span>
              <div className="actions">
                <button className="button" disabled={busy || open > 0} aria-label={`Approve application: ${name}`} onClick={() => act(() => request("POST", `/approvals/${item.id}/approve`))}>Approve application</button>
              </div>
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button className="quiet stop" disabled={busy} aria-label={`Cancel application: ${name}`} onClick={() => {
              if (confirm(`Cancel the application for ${name}? Your answers for it will be deleted. The job stays in your list.`)) act(() => request("DELETE", `/applications/${item.id}`));
            }}>Cancel application</button>
          </div>
        </li>
      </ul>
    </section>
  );
}

function QuestionItem({ question, onChange }: { question: Question; onChange: Change }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const done = question.status === "approved" && !editing;
  const start = question.answer ?? (question.status === "approved" ? "" : question.suggestedAnswer ?? "");
  const chosen = start.split("\n");
  const label = `Answer to: ${question.question}`;

  return (
    <li>
      <small>{KINDS[question.kind]}{question.required ? "" : " · Optional"}</small>
      <strong>{question.question}</strong>
      {done ? (
        <div className="copy">
          <span className="answer">{question.answer ?? "Left blank"}</span>
          {question.answer && !question.choices && <Copy text={question.answer} label={question.question} />}
          <button className="quiet" aria-label={`Change answer to: ${question.question}`} onClick={() => setEditing(true)}>Change</button>
        </div>
      ) : (
        <form className="field" onSubmit={(event) => {
          event.preventDefault();
          const answer = new FormData(event.currentTarget).getAll("answer").join("\n");
          void run(async () => { await request("PUT", `/approvals/questions/${question.id}`, { answer }); await onChange(); setEditing(false); });
        }}>
          {question.choices && question.multiple ? (
            <fieldset className="choices" aria-label={label}>
              {question.choices.map((choice) => <label className="check" key={choice}><input type="checkbox" name="answer" value={choice} defaultChecked={chosen.includes(choice)} />{choice}</label>)}
            </fieldset>
          ) : question.choices ? (
            <select name="answer" aria-label={label} required={question.required} defaultValue={start}>
              <option value="">{question.required ? "Choose an answer" : "Leave blank"}</option>
              {question.choices.map((choice) => <option key={choice}>{choice}</option>)}
            </select>
          ) : <textarea name="answer" rows={2} maxLength={5000} aria-label={label} required={question.required} defaultValue={start} />}
          {!question.answer && question.suggestedAnswer && <small>This is a suggestion. Check it before you approve it.</small>}
          <div className="actions">
            <button className="button" disabled={busy} aria-label={`Approve answer to: ${question.question}`}>Approve answer</button>
            {editing && <button type="button" className="quiet" onClick={() => setEditing(false)}>Keep the old answer</button>}
            {!question.fromListing && !editing && (
              <button type="button" className="quiet" disabled={busy} aria-label={`Remove question: ${question.question}`}
                onClick={() => void run(async () => { await request("DELETE", `/approvals/questions/${question.id}`); await onChange(); })}>Remove</button>
            )}
          </div>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </li>
  );
}

function AddQuestion({ id, name, onChange }: { id: string; name: string; onChange: Change }) {
  const { busy, error, run } = useAction();
  return (
    <details>
      <summary>Add a question from the form</summary>
      <form className="field" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void run(async () => {
          await request("POST", `/approvals/${id}/questions`, { question: new FormData(form).get("question") });
          form.reset();
          await onChange();
        });
      }}>
        <label>Question<textarea name="question" rows={2} required maxLength={1000} aria-label={`New question for ${name}`} /></label>
        <button className="button" disabled={busy}>Add question</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </details>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState("Copy");
  return (
    <button className="quiet" aria-label={`Copy ${label}`} onClick={() => {
      navigator.clipboard.writeText(text).then(() => setResult("Copied"), () => setResult("Couldn't copy"));
      setTimeout(() => setResult("Copy"), 2000);
    }}><span role="status">{result}</span></button>
  );
}
