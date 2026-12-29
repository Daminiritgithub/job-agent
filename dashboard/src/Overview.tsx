import { Applied } from "./Applied";
import { showMoment } from "./api";
import { Bolt, Company, OWNER, Score } from "./Look";
import { Pause } from "./Pause";

export interface OverviewData {
  counts: { openJobs: number; matches: number; applied: number; inProgress: number; offers: number; approvals: number; emails: number };
  gmail: { connected: boolean; error: string | null };
  paused: boolean;
  next: { id: string; company: string; title: string; location: string; url: string; score: number | null; resumeId: string | null }[];
  brokenSources: { name: string; error: string }[];
  runs: { kind: string; status: string; error: string | null; startedAt: string }[];
  activity: { action: string; at: string }[];
}

const RUNS: Record<string, string> = {
  discover: "Job search", match: "Scoring", resume: "Resumes", gmail: "Gmail", report: "Daily report", cleanup: "Clean-up",
};
const RUN_STATUS: Record<string, string> = { queued: "Waiting", running: "Running", done: "Finished", failed: "Failed" };
const ACTIONS: Record<string, string> = {
  login: "You signed in", login_denied: "A sign-in from another account was blocked", profile_imported: "Profile added",
  profile_confirmed: "Profile confirmed", fact_checked: "Profile fact changed", job_added: "You added a job",
  application_prepared: "You prepared an application", answer_approved: "You approved an answer", application_approved: "You approved an application",
  application_recorded: "You recorded an application", application_status: "Application status changed",
  application_removed: "Application removed", settings_saved: "Settings saved", agent_paused: "Agent paused", agent_resumed: "Agent resumed",
  gmail_connected: "Gmail connected", gmail_disconnected: "Gmail disconnected", report_sent: "Report emailed to you",
  data_deleted: "All data deleted", cleaned_up: "Old data cleaned up", task_done: "A run finished", task_failed: "A run failed",
};

type Job = OverviewData["next"][number];
type Reload = () => Promise<void>;

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export function Overview({ data, error, reload }: { data: OverviewData | null; error: string; reload: Reload }) {
  if (!data) return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
  const { counts } = data;
  const failed = data.runs.filter((run) => run.status === "failed");
  const search = data.runs.find((run) => run.kind === "discover");
  const [top, ...others] = data.next;

  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <section className="hero">
        <Bolt className="strike" />
        <p className={data.paused ? "state paused" : "state"}>
          {data.paused ? "Agent is paused" : "Agent is on"}{search && ` · Last search ${showMoment(search.startedAt)}`}
        </p>
        <h1>{greeting()}, {OWNER}</h1>
        {top ? (
          <div className="top">
            {top.score !== null && <Score value={top.score} />}
            <div>
              <small>Your next best job</small>
              <strong>{top.title}</strong>
              <span>{top.company} · {top.location}</span>
            </div>
            <JobActions job={top} reload={reload} />
          </div>
        ) : <p>You're all caught up. New matches appear here after the next search.</p>}
      </section>

      <dl className="stats">
        <Stat label="Open jobs" value={counts.openJobs} page="jobs" />
        <Stat label="Matches" value={counts.matches} page="matches" />
        <Stat label="Applied" value={counts.applied} page="applications" />
        <Stat label="Interviews and tests" value={counts.inProgress} page="applications" />
        <Stat label="Offers" value={counts.offers} page="applications" />
      </dl>

      {(failed.length > 0 || data.brokenSources.length > 0 || counts.approvals > 0 || counts.emails > 0 || data.gmail.error) && (
        <section>
          <h2>Needs your attention</h2>
          <ul className="facts notice">
            {counts.approvals > 0 && <li><a href="#approvals">{counts.approvals === 1 ? "1 application is" : `${counts.approvals} applications are`} waiting for you</a></li>}
            {counts.emails > 0 && <li><a href="#responses">{counts.emails === 1 ? "1 recruiter email" : `${counts.emails} recruiter emails`} to look at</a></li>}
            {data.gmail.error && <li><strong>Gmail</strong><span>{data.gmail.error} <a href="#settings">Settings</a></span></li>}
            {failed.map((run) => <li key={run.kind}><strong>{RUNS[run.kind]} failed</strong><span>{run.error}</span></li>)}
            {data.brokenSources.map((source) => <li key={source.name}><strong>Couldn't check {source.name}</strong><span>{source.error}</span></li>)}
          </ul>
        </section>
      )}

      {others.length > 0 && (
        <section>
          <h2>Then try these</h2>
          <ul className="cards">
            {others.map((job) => (
              <li key={job.id}>
                <div className="title">
                  <Company name={job.company} />
                  <div><strong>{job.title}</strong><span>{job.company} · {job.location}</span></div>
                  {job.score !== null && <Score value={job.score} />}
                </div>
                <JobActions job={job} reload={reload} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2>Your agent</h2>
        <div className="panel">
          <Pause paused={data.paused} onChange={reload} />
          {data.runs.length > 0 && (
            <ul className="runs">
              {data.runs.map((run) => (
                <li key={run.kind} className={run.status}><strong>{RUNS[run.kind]}</strong><small>{RUN_STATUS[run.status]}, {showMoment(run.startedAt)}</small></li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <details>
        <summary>Recent activity</summary>
        <ul className="plain">
          {data.activity.map((item, index) => <li key={index}>{ACTIONS[item.action] ?? item.action} · {showMoment(item.at)}</li>)}
        </ul>
      </details>
    </>
  );
}

function JobActions({ job, reload }: { job: Job; reload: Reload }) {
  const name = `${job.title} at ${job.company}`;
  return (
    <div className="actions">
      <Applied jobId={job.id} name={name} status={null} hasResume={job.resumeId !== null} onChange={reload} />
      {job.resumeId && <a className="quiet" href={`/api/resumes/${job.resumeId}/pdf`} target="_blank" rel="noopener" aria-label={`Open resume for ${name}`}>Resume</a>}
      <a className="quiet" href={job.url} target="_blank" rel="noopener noreferrer" aria-label={`Open job page for ${name}`}>Open job page</a>
    </div>
  );
}

function Stat({ label, value, page }: { label: string; value: number; page: string }) {
  return <div><dt><a href={`#${page}`}>{label}</a></dt><dd>{value}</dd></div>;
}
