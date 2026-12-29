import { Applied } from "./Applied";
import { showDay, useData } from "./api";
import { Company, Score } from "./Look";

interface Resume {
  id: string;
  jobId: string;
  applicationStatus: string | null;
  version: number;
  template: string;
  missing: string[];
  createdAt: string;
  company: string;
  title: string;
  url: string;
  closed: boolean;
  score: number | null;
}

const TEMPLATES: Record<string, string> = {
  genai: "AI Engineer", ai_ml: "AI/ML Engineer", data_engineering: "Data Engineer", analytics: "Data Analyst", software: "Software Engineer",
};
export function Resumes() {
  const { data: resumes, error, reload } = useData<Resume[]>("/resumes");
  if (!resumes) return error ? <p className="error" role="alert">{error}</p> : <p>Loading resumes…</p>;

  return (
    <>
      <h1>Resumes</h1>
      <p>
        {resumes.length > 0
          ? "Each one uses only your confirmed facts. Read it before you send it."
          : "No resumes yet. They are made for jobs that score 70 or more, and for jobs you mark as a good fit."}
      </p>
      {resumes.length > 0 && <ul className="cards">{resumes.map((resume) => <ResumeItem key={resume.id} resume={resume} onChange={reload} />)}</ul>}
    </>
  );
}

function ResumeItem({ resume, onChange }: { resume: Resume; onChange: () => Promise<void> }) {
  const name = `${resume.title} at ${resume.company}`;
  const file = (kind: string) => `/api/resumes/${resume.id}/${kind}`;
  return (
    <li>
      <div className="title">
        <Company name={resume.company} />
        <div><strong>{resume.title}</strong><span>{resume.company}{resume.closed ? " · This job has closed" : ""}</span></div>
        {resume.score !== null && <Score value={resume.score} />}
      </div>
      <small>
        {TEMPLATES[resume.template]} template · Version {resume.version} · Made {showDay(resume.createdAt)}
      </small>
      {resume.missing.length > 0 && <span>Not on your resume because it's not in your profile: {resume.missing.join(", ")}</span>}
      <div className="actions">
        <a className="quiet" href={file("pdf")} target="_blank" rel="noopener" aria-label={`Open resume PDF for ${name}`}>Open PDF</a>
        <a className="quiet" href={file("docx")} aria-label={`Download Word resume for ${name}`}>Word resume</a>
        <a className="quiet" href={file("cover_letter")} aria-label={`Download cover letter for ${name}`}>Cover letter</a>
        <a className="quiet" href={resume.url} target="_blank" rel="noopener noreferrer" aria-label={`Open job page for ${name}`}>Open job page</a>
        <Applied jobId={resume.jobId} name={name} status={resume.applicationStatus} hasResume onChange={onChange} />
      </div>
    </li>
  );
}
