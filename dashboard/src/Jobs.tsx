import { useEffect, useState } from "react";
import { AddJob } from "./AddJob";
import { request, useAction } from "./api";
import { Applied } from "./Applied";
import { Company, Score } from "./Look";

interface Job {
  id: string;
  company: string;
  title: string;
  location: string;
  remote: number | null;
  experienceMin: number | null;
  experienceMax: number | null;
  salaryMinLpa: number | null;
  salaryMaxLpa: number | null;
  url: string;
  riskFlags: string[];
  postedAt: string;
  track: string | null;
  score: number | null;
  decision: "priority" | "shortlist" | "reject" | "needs_jd" | null;
  reasons: { fit: Fit; text: string; part: string | null }[];
  missing: string[];
  goodFit: boolean | null;
  applicationStatus: string | null;
  resumeId: string | null;
  canPaste: number;
}

type Fit = "good" | "partly" | "bad" | "unknown";

interface Source {
  name: string;
  lastSuccessAt: string | null;
  lastError: string | null;
}

interface Data {
  jobs: Job[];
  sources: Source[];
  tracks: string[];
}

const RATINGS_WANTED = 30;
const FIT_LABELS: Record<Fit, string> = { good: "Good", partly: "Partly", bad: "Weak", unknown: "Not known" };
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const moment = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });
/** The database stores "2026-12-29 10:58:00" in UTC. */
const fromDatabase = (value: string) => new Date(`${value.replace(" ", "T")}Z`);
const isMatch = (job: Job) => job.decision === "priority" || job.decision === "shortlist";

export function Jobs({ matchesOnly }: { matchesOnly: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");

  async function load() {
    const response = await fetch("/api/jobs");
    if (!response.ok) throw new Error();
    setData(await response.json());
  }
  useEffect(() => { load().catch(() => setError("Couldn't load jobs. Refresh the page to try again.")); }, []);

  async function rate(job: Job, goodFit: boolean | null) {
    setError("");
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}/feedback`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ goodFit }),
      });
      if (!response.ok) throw new Error();
      setData((old) => old && { ...old, jobs: old.jobs.map((other) => (other.id === job.id ? { ...other, goodFit } : other)) });
    } catch {
      setError("Couldn't save your answer. Please try again.");
    }
  }

  const problem = error && <p className="error" role="alert">{error}</p>;
  if (!data) return problem || <p>Loading jobs…</p>;
  return matchesOnly
    ? <>{problem}<Matches data={data} onRate={rate} onChange={load} /></>
    : <>{problem}<Discover data={data} onRate={rate} onChange={load} /></>;
}

type Rate = (job: Job, goodFit: boolean | null) => Promise<void>;

type Change = () => Promise<void>;

function Matches({ data, onRate, onChange }: { data: Data; onRate: Rate; onChange: Change }) {
  const rank = (job: Job) => (job.track && data.tracks.includes(job.track) ? data.tracks.indexOf(job.track) : data.tracks.length);
  const matches = data.jobs.filter(isMatch).sort((a, b) => b.score! - a.score! || rank(a) - rank(b));
  const group = (decision: Job["decision"]) => matches.filter((job) => job.decision === decision);
  const rated = data.jobs.filter((job) => job.goodFit !== null && job.decision && job.decision !== "needs_jd");
  const agreed = rated.filter((job) => job.goodFit === isMatch(job)).length;

  return (
    <>
      <h1>Job matches</h1>
      <p>
        {matches.length > 0
          ? `${matches.length} of ${data.jobs.length} open jobs score 70 or more against your profile.`
          : "No open job scores 70 or more yet. New jobs are scored after every search."}
      </p>
      {rated.length > 0 && (
        <p>
          {rated.length < RATINGS_WANTED ? `You've rated ${rated.length} of ${RATINGS_WANTED} jobs. ` : `You've rated ${rated.length} jobs. `}
          The scores agree with you on {agreed}.
        </p>
      )}
      <Section title="Priority: 80 or more" jobs={group("priority")} onRate={onRate} onChange={onChange} />
      <Section title="Shortlist: 70 to 79" jobs={group("shortlist")} onRate={onRate} onChange={onChange} />
    </>
  );
}

function Section({ title, jobs, onRate, onChange }: { title: string; jobs: Job[]; onRate: Rate; onChange: Change }) {
  if (jobs.length === 0) return null;
  return (
    <section>
      <h2>{title}</h2>
      <JobList jobs={jobs} onRate={onRate} onChange={onChange} />
    </section>
  );
}

function Discover({ data, onRate, onChange }: { data: Data; onRate: Rate; onChange: Change }) {
  const [search, setSearch] = useState("");
  const [company, setCompany] = useState("");
  const [maxYears, setMaxYears] = useState("2");
  const [track, setTrack] = useState("");

  const checked = data.sources.flatMap((source) => source.lastSuccessAt ?? []).sort().at(-1);
  const broken = data.sources.filter((source) => source.lastError);
  const words = search.toLowerCase().split(/\s+/);
  const shown = data.jobs.filter((job) =>
    words.every((word) => `${job.title} ${job.company} ${job.location}`.toLowerCase().includes(word)) &&
    (!company || job.company === company) && (!track || job.track === track) &&
    (!maxYears || job.experienceMin === null || job.experienceMin <= Number(maxYears)));

  return (
    <>
      <h1>Discover jobs</h1>
      <p>
        {checked
          ? `${data.jobs.length} open jobs in your fields and cities. Last checked ${moment.format(fromDatabase(checked))}.`
          : "No job boards have been checked yet."}
      </p>
      {broken.length > 0 && (
        <p className="error">Couldn't check {broken.map((source) => source.name).join(", ")} last time. Older jobs are still shown.</p>
      )}
      <AddJob onAdded={onChange} />

      {data.jobs.length > 0 && (
        <>
          <div className="filters">
            <label>Search<input type="search" placeholder="Title or city" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label>Company
              <select value={company} onChange={(event) => setCompany(event.target.value)}>
                <option value="">All companies</option>
                {[...new Set(data.jobs.map((job) => job.company))].sort().map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label>Kind of job
              <select value={track} onChange={(event) => setTrack(event.target.value)}>
                <option value="">All kinds</option>
                {data.tracks.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label>Experience asked for
              <select value={maxYears} onChange={(event) => setMaxYears(event.target.value)}>
                <option value="2">2 years or less, or not stated</option>
                <option value="3">3 years or less, or not stated</option>
                <option value="">Any</option>
              </select>
            </label>
          </div>
          <p role="status">Showing {shown.length} of {data.jobs.length}</p>
          {shown.length > 0
            ? <JobList jobs={shown} onRate={onRate} onChange={onChange} />
            : <p>No jobs match these filters. Try "Any" experience or clear the search.</p>}
        </>
      )}
    </>
  );
}

const JobList = ({ jobs, onRate, onChange }: { jobs: Job[]; onRate: Rate; onChange: Change }) =>
  <ul className="cards">{jobs.map((job) => <JobItem key={job.id} job={job} onRate={onRate} onChange={onChange} />)}</ul>;

function JobItem({ job, onRate, onChange }: { job: Job; onRate: Rate; onChange: Change }) {
  const [description, setDescription] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function load() {
    if (description !== null) return;
    setFailed(false);
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}`);
      if (!response.ok) throw new Error();
      setDescription((await response.json()).description ?? "This job has no description.");
    } catch {
      setFailed(true);
    }
  }

  // A job without a score has a single reason, so it needs no list to open.
  const single = job.score === null ? job.reasons[0]?.text : undefined;
  const name = `${job.title} at ${job.company}`;
  return (
    <li>
      <div className="title">
        <Company name={job.company} />
        <div><strong>{job.title}</strong><span>{job.company} · {job.location}{job.remote ? " · Remote" : ""}</span></div>
        {job.score !== null ? <Score value={job.score} /> : <span className="chip">{result(job)}</span>}
      </div>
      <small>
        {years(job)}
        {job.salaryMinLpa !== null && ` · ₹${job.salaryMinLpa}–${job.salaryMaxLpa} LPA`}
        {" · "}Posted {day.format(new Date(job.postedAt))}
      </small>
      {single && <span>{single}</span>}
      {!single && job.riskFlags.length > 0 && <span className="error">Check carefully: {job.riskFlags.join(", ").toLowerCase()}</span>}
      {job.score !== null && (
        <details>
          <summary>Why this score</summary>
          <dl className="reasons">
            {job.reasons.map((reason) => (
              <div key={reason.part}>
                <dt>{reason.part} <span className={`fit ${reason.fit}`}>{FIT_LABELS[reason.fit]}</span></dt>
                <dd>{reason.text}</dd>
              </div>
            ))}
            {job.missing.length > 0 && <div><dt>Skills not in your profile</dt><dd>{job.missing.join(", ")}</dd></div>}
          </dl>
        </details>
      )}
      <details onToggle={(event) => { if (event.currentTarget.open) void load(); }}>
        <summary>Job description</summary>
        <div className="description">{description ?? (failed ? "Couldn't load this. Close it and open it again." : "Loading…")}</div>
      </details>
      {job.decision === "needs_jd" && job.canPaste === 1 && <PasteDescription job={job} onChange={onChange} />}
      <div className="actions">
        <Applied jobId={job.id} name={name} status={job.applicationStatus} hasResume={job.resumeId !== null} onChange={onChange} />
        <a className="quiet" href={job.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name}`}>Open job page</a>
        {job.resumeId && <a className="quiet" href={`/api/resumes/${job.resumeId}/pdf`} target="_blank" rel="noopener" aria-label={`Open resume for ${name}`}>Resume</a>}
        <span className="rate">
          <button className="quiet" aria-pressed={job.goodFit === true} aria-label={`Good fit: ${name}`}
            onClick={() => void onRate(job, job.goodFit === true ? null : true)}>Good fit</button>
          <button className="quiet" aria-pressed={job.goodFit === false} aria-label={`Not for me: ${name}`}
            onClick={() => void onRate(job, job.goodFit === false ? null : false)}>Not for me</button>
        </span>
      </div>
    </li>
  );
}

/** Job alert emails leave out the description, so the owner can add it here. */
function PasteDescription({ job, onChange }: { job: Job; onChange: Change }) {
  const { busy, error, run } = useAction();
  return (
    <details>
      <summary>Add the description to get a score</summary>
      <form className="field" onSubmit={(event) => {
        event.preventDefault();
        const description = new FormData(event.currentTarget).get("description");
        void run(async () => { await request("PUT", `/jobs/${encodeURIComponent(job.id)}/description`, { description }); await onChange(); });
      }}>
        <label>Copy it from the job page<textarea name="description" rows={6} required maxLength={20000} aria-label={`Description of ${job.title} at ${job.company}`} /></label>
        <button className="button" disabled={busy}>Save description</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </details>
  );
}

function result(job: Job): string {
  if (job.decision === "reject") return "Not a match";
  return job.decision === "needs_jd" ? "Needs full description" : "Not scored yet";
}

function years({ experienceMin: min, experienceMax: max }: Job): string {
  if (min === null) return "Experience not stated";
  return max === null ? `${min}+ years` : `${min}–${max} years`;
}
