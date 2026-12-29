# Architecture

How the job agent is built, and why. The [README](../README.md) has the short version.

## 1. Goals and limits

| Goal | Effect on the design |
|---|---|
| Run without a laptop switched on | Everything runs in the cloud on a schedule |
| Cost nothing | Only free plans, and no payment card, so reaching a limit stops the app instead of billing |
| Never state anything untrue | Resumes come from confirmed facts, and a checker reads every finished file |
| Never apply without approval | Database triggers block it, not only the interface |
| Respect each site's rules | Public APIs and the owner's own emails only. No scraping behind a login and no CAPTCHA bypass |

## 2. The parts

```mermaid
flowchart TB
    subgraph Cloudflare
        P[Pages<br/>React dashboard]
        W[Worker<br/>Hono API]
        D[(D1 database)]
        C[Cron]
    end
    subgraph GitHub Actions
        F[discover] --> E[gmail] --> S[match] --> R[resume]
    end
    P -->|service binding| W
    W --> D
    C --> W
    F & E & S & R -->|HMAC-signed requests| P
    F --> J[Greenhouse, Lever, Ashby]
    W <--> G[Gmail API]
```

| Part | Responsible for | Why here |
|---|---|---|
| **Pages** | The dashboard. Passes `/api` to the Worker | One web address, so sign-in cookies work and the Worker needs no public address |
| **Worker** | Sign-in, API, approvals, Gmail access, daily report, clean-up | Always on and quick to answer |
| **D1** | All data, including resume files | The project's file storage option needed a checkout step, so files are kept as rows |
| **GitHub Actions** | Finding jobs, scoring, making documents | A free Worker gets 10 ms of CPU per request, too little for this work |

## 3. One scheduled run

```mermaid
sequenceDiagram
    participant A as GitHub Actions
    participant W as Worker
    participant D as D1
    participant B as Job boards
    A->>W: Start run (signed, with a unique run key)
    W->>D: Claim the key for 15 minutes
    W-->>A: Boards to check
    A->>B: Read public listings
    A->>W: Jobs in the chosen fields and cities
    W->>D: Save, link repeats, close missing jobs
    A->>W: New job alerts and replies, sorted
    A->>W: Scores with reasons
    A->>A: Build and fact-check the documents
    A->>W: Resumes and cover letters
```

- The same run key can't be claimed twice. If a run crashes, its claim ends after 15 minutes and another run can take it, up to three times.
- One failing board doesn't stop the others. Its error is shown on the dashboard.
- Pausing the agent also refuses anything a run in progress tries to save.

## 4. Data model

```mermaid
erDiagram
    job_sources ||--o{ discovered_jobs : lists
    discovered_jobs ||--o| job_matches : scored_as
    discovered_jobs ||--o{ resume_versions : has
    resume_versions ||--o{ resume_files : contains
    discovered_jobs ||--o| applications : leads_to
    applications ||--o{ approval_queue : needs
    applications ||--o{ recruiter_messages : receives
    discovered_jobs ||--o| job_feedback : rated_by_owner
```

Other tables hold the profile, preferences, scheduled runs, sessions, the encrypted Gmail token, the email queue, used request codes and the audit log.

**Rules the database enforces**

| Rule | How |
|---|---|
| One application per job | Unique key on the job, plus a trigger that refuses a repeat listing |
| No submission without approval | A trigger checks for a final yes and that no answer is still waiting |
| A changed answer cancels the approval | Triggers on the question list |
| No resume before the profile is confirmed | Trigger on insert |
| No resume that failed the fact check | A check constraint accepts only passed files |
| The audit log can't be edited | Trigger on update |

## 5. Scoring

**First, clear reasons to reject.** The job is an internship or a sales, HR or management role, asks for over half a year more experience than the candidate has, requires a degree they don't have, is outside the chosen cities, or looks suspicious.

**Then a score out of 100**, using weights the owner can change:

| Skills | Experience | Day-to-day work | Projects | Location | Education | Salary | Notice |
|---|---|---|---|---|---|---|---|
| 35 | 20 | 15 | 10 | 8 | 5 | 4 | 3 |

- 80 or more is priority, 70 to 79 is a shortlist, and below 70 is rejected.
- Anything the listing leaves out is removed from the sum, and the rest is rescaled.
- If the years needed aren't stated, the score stops at 79 until a person checks.
- Without a full description there is no score at all, because a guess would mislead.
- "AWS, Azure or GCP" counts as met by any one of them. Nice-to-have skills count for less.
- A score is calculated again only when the job, profile, preferences or rules change.

## 6. Documents that stay true

1. The master resume becomes a list of facts, each with its source. The owner confirms them.
2. For each job, the builder keeps every fact and changes only the headline, summary and order.
3. The checker compares each number, date, employer, title, skill and link with the facts.
4. The finished PDF and Word files are read back as text, the way recruiting software does, to confirm that nothing was lost.
5. Skills the job wants and the candidate lacks are listed on the dashboard, never on the resume.

## 7. Security

- **Sign-in:** Google OAuth with PKCE, state and nonce. One address is allowed. Sessions last 7 days and are stored only as SHA-256 hashes. Sign-in attempts are rate limited.
- **Browser requests:** cookies are HTTP-only and Secure. Changes must come from the app's own address, and a content security policy allows only the app's own files.
- **Job requests:** the HMAC covers the path, time, one-time code and a hash of the body.
- **Gmail:** the token is encrypted with AES-GCM, with the key kept outside the database. Python jobs can open only emails found by fixed searches in the Worker.
- **Untrusted text:** job descriptions and emails are treated only as data. They can't start an action.

## 8. Free plan limits

| Service | Limit | Expected use |
|---|---|---|
| Worker requests | 100,000 a day | Under 2,000 |
| Worker CPU | 10 ms a request | Short queries only |
| D1 writes | 100,000 rows a day | Under 5,000 |
| GitHub Actions, private repository | About 2,000 minutes a month | 220 to 440. The first run took 42 seconds |

These are estimates, except for the measured run.

## 9. Choices and trade-offs

| Choice | Instead of | Reason | Cost |
|---|---|---|---|
| Fixed rules | A language model | Explainable, repeatable, free | New wording needs new rules |
| D1 and Actions | PostgreSQL, Celery and Redis | No server to pay for or look after | Runs are every two hours, not instant |
| GitHub's schedule | The Worker starting GitHub | No GitHub key stored in Cloudflare | A run can start late |
| Approval, then apply by hand | Filling in forms automatically | Site rules, and a person should have the last word | A few minutes for each application |
| Job alert emails | Scraping LinkedIn or Naukri | Allowed, and safe for the account | Usually no description |
| Database triggers | Checks in the API only | A bug in the code can't skip them | Rules in two languages |

## 10. Testing

- **91 tests** run the API inside the Workers runtime with a real D1 database and fake Google responses. They cover sign-in, signatures, replays, approvals and each database rule.
- **62 tests** cover the Python code: job boards, email layouts, scoring, and attempts to put false facts in a resume.
- GitHub Actions runs type checks, every test and the build on each push.

## 11. Next

- A monitoring page for failures and free-plan use
- Comparing scores with the owner's ratings of 30 jobs, then adjusting the weights
- More job sources
