export interface Job {
  externalId: string;
  /** Only in alert emails. A job board has one company. */
  company?: string;
  fingerprint: string;
  title: string;
  location: string;
  description: string | null;
  url: string;
  postedAt: string | null;
  employmentType: string | null;
  remote: boolean | null;
  experienceMin: number | null;
  experienceMax: number | null;
  salaryMinLpa: number | null;
  salaryMaxLpa: number | null;
  riskFlags: string[];
}

export function saveJob(db: D1Database, source: { id: number; name: string }, job: Job) {
  const id = jobId(source.id, job);
  const key = job.fingerprint;
  return [
    // A closed job that was never applied to must not hide a new opening for the same role.
    db.prepare(
      `UPDATE discovered_jobs SET fingerprint = fingerprint || ':' || id
       WHERE fingerprint = ? AND duplicate_of IS NULL AND closed_at IS NOT NULL AND id <> ?
         AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = discovered_jobs.id)`,
    ).bind(key, id),
    // A full listing takes over from an alert email that had no description.
    ...(job.description ? [db.prepare(
      `UPDATE discovered_jobs SET fingerprint = fingerprint || ':' || id
       WHERE fingerprint = ? AND duplicate_of IS NULL AND description IS NULL AND id <> ?
         AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = discovered_jobs.id)`,
    ).bind(key, id)] : []),
    db.prepare(
      `INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, duplicate_of, company, title, description,
         location, remote, experience_min, experience_max, salary_min_lpa, salary_max_lpa, employment_type, apply_url,
         risk_flags_json, posted_at)
       VALUES (?1, ?2, ?3, ?4,
         (SELECT id FROM discovered_jobs WHERE fingerprint = ?4 AND duplicate_of IS NULL AND id <> ?1),
         ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
       ON CONFLICT DO UPDATE SET title = excluded.title, description = excluded.description, location = excluded.location,
         remote = excluded.remote, experience_min = excluded.experience_min, experience_max = excluded.experience_max,
         salary_min_lpa = excluded.salary_min_lpa, salary_max_lpa = excluded.salary_max_lpa,
         employment_type = excluded.employment_type, apply_url = excluded.apply_url,
         risk_flags_json = excluded.risk_flags_json, closed_at = NULL
       WHERE closed_at IS NOT NULL OR title <> excluded.title OR location IS NOT excluded.location
         OR description IS NOT excluded.description OR apply_url <> excluded.apply_url
         OR experience_min IS NOT excluded.experience_min OR experience_max IS NOT excluded.experience_max
         OR risk_flags_json <> excluded.risk_flags_json`,
    ).bind(id, source.id, job.externalId, key, job.company ?? source.name, job.title, job.description, job.location,
      job.remote === null ? null : Number(job.remote), job.experienceMin, job.experienceMax, job.salaryMinLpa,
      job.salaryMaxLpa, job.employmentType, job.url, JSON.stringify(job.riskFlags), job.postedAt),
    ...(job.description ? [db.prepare(
      `UPDATE discovered_jobs SET duplicate_of = ?1
       WHERE id <> ?1 AND (fingerprint = ?2 || ':' || id AND description IS NULL AND closed_at IS NULL
           OR duplicate_of IN (SELECT id FROM discovered_jobs WHERE fingerprint = ?2 || ':' || id AND description IS NULL))
         AND EXISTS (SELECT 1 FROM discovered_jobs WHERE id = ?1 AND duplicate_of IS NULL)`,
    ).bind(id, key)] : []),
  ];
}

export const jobId = (sourceId: number, job: Job) => `${sourceId}:${job.externalId}`;

export function isJob(job: Job): boolean {
  const text = (value: unknown) => typeof value === "string" && value !== "";
  const optional = (value: unknown, type: string) => value === null || typeof value === type;
  return text(job.externalId) && text(job.title) && typeof job.location === "string" &&
    /^[0-9a-f]{64}$/.test(job.fingerprint) && /^https:\/\//.test(job.url) &&
    optional(job.description, "string") && optional(job.postedAt, "string") && optional(job.employmentType, "string") &&
    optional(job.remote, "boolean") &&
    [job.experienceMin, job.experienceMax, job.salaryMinLpa, job.salaryMaxLpa].every((n) => optional(n, "number")) &&
    Array.isArray(job.riskFlags) && job.riskFlags.every(text);
}
