# Job Agent

**A personal job search assistant that finds jobs, explains how well each one fits, and prepares a truthful resume for it. A person approves every application.**

![Tests](https://img.shields.io/badge/tests-153%20passing-15703f) ![TypeScript](https://img.shields.io/badge/TypeScript-7-1857b6) ![Python](https://img.shields.io/badge/Python-3.14-1857b6) ![React](https://img.shields.io/badge/React-19-1857b6) ![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-0f1e38)

![Home page with the best job, its score and the next step](docs/images/home.png)

*Every screenshot uses made-up companies and a made-up candidate. The scores come from the real scoring code.*

## Why I built it

Applying for jobs means reading the same listings on many sites, guessing whether they fit, and editing a resume each time. Tools that automate this often break site rules or invent experience.

This project automates the slow parts and keeps three promises:

1. **It never invents anything.** A resume line must match a fact I have confirmed, or the file is not saved.
2. **It never applies without me.** The database itself blocks an application that I haven't approved.
3. **It costs nothing to run.** It stays within free plans, with no payment card attached.

## What it does

| Step | What happens |
|---|---|
| **Find** | Reads the public job boards of 13 companies (Greenhouse, Lever and Ashby APIs), plus job alert emails from sites such as LinkedIn and Naukri |
| **Clean up** | Removes repeats, closes jobs that are no longer listed, and rejects suspicious ones, such as those asking for a fee |
| **Score** | Rates each job out of 100 on eight weighted parts, with a plain reason for each part |
| **Prepare** | Makes a PDF resume, a Word resume and a cover letter for each good match, then checks them against the confirmed facts |
| **Approve** | Lists the application questions, suggests safe answers, and waits for a yes |
| **Track** | Sorts employer replies into interview, assessment, rejection and so on, and emails a daily report |

<table>
  <tr>
    <td width="68%"><img src="docs/images/matches.png" alt="A job match with the reason for each part of its score"></td>
    <td width="32%"><img src="docs/images/phone.png" alt="The same app on a phone"></td>
  </tr>
  <tr>
    <td>Every score explains itself, including what is not known</td>
    <td>Works on a phone</td>
  </tr>
</table>

## Architecture

```mermaid
flowchart LR
    U([Owner's browser]) --> P[Cloudflare Pages<br/>React dashboard]
    P -->|private link| W[Cloudflare Worker<br/>TypeScript API]
    W --> D[(Cloudflare D1<br/>SQLite)]
    T[Cloudflare Cron] -->|report, clean-up| W
    W <-->|encrypted OAuth token| M[Gmail API]
    S[GitHub Actions schedule] --> G[Python jobs<br/>find, score, make resumes]
    G -->|signed requests| P
    G --> B[Public job boards]
```

The work is split by cost. The Worker is always on, but the free plan gives it only 10 ms of CPU per request, so it handles sign-in, data and rules. Slow work such as reading job boards and printing PDFs runs in Python on GitHub Actions every two hours.

The full design, data model and trade-offs are in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Engineering highlights

- **Rules live in the database.** SQLite triggers refuse a duplicate application, an unapproved submission, or a resume made before the profile is confirmed. A bug in the API can't skip them. See [`migrations/`](migrations).
- **A fact checker for generated documents.** [`jobs/resume/check.py`](jobs/resume/check.py) reads the finished files back and rejects any number, skill, title, employer, date or link that isn't in the confirmed profile.
- **Scoring that can be explained.** [`jobs/matching.py`](jobs/matching.py) uses fixed rules. A fact the listing leaves out is marked "not known" and never counted as a match.
- **Signed requests between services.** Python jobs sign each request with HMAC-SHA256. A signature expires after five minutes and works only once.
- **Safe to run again.** Each scheduled run has a unique key and a time-limited claim, so a repeated or crashed run doesn't duplicate work.
- **Small on purpose.** The Python code uses only the standard library, including the code that writes Word files.

## Why there is no language model

It would be easy to ask a model to write the resume. I chose fixed rules and templates because a resume must be true, a score should be the same twice, and the running cost had to be zero. The design leaves room for a model to reword text later. The same fact checker would still have the final say.

## Tech stack

| Area | Tools |
|---|---|
| Dashboard | React 19, TypeScript, Vite, plain CSS |
| API | Hono on Cloudflare Workers, TypeScript |
| Data | Cloudflare D1 (SQLite) with versioned migrations |
| Jobs | Python 3.14, standard library only, headless Chrome for PDFs |
| Sign-in and email | Google OAuth 2.0 with PKCE, Gmail API |
| Automation and tests | GitHub Actions, Vitest, unittest |

## Security and privacy

- Only one Google account can sign in, and there is no password to steal.
- The Gmail token is encrypted with AES-GCM. Sessions are stored only as hashes.
- The app has two email permissions, read and send, and can send only to its owner.
- There is an audit log, a pause button, a full data download and a full delete.
- Personal data stays in the database. None of it is in this repository.

## Run the tests

You need Node.js 24 and Python 3.12 or newer. The tests use made-up data, so no accounts are needed.

```bash
npm ci
npm run typecheck
npm test
python -m unittest discover -s jobs/tests -t .
npm run build
```

There are 91 API and database tests and 62 Python tests. Setup and deployment steps are in **[docs/SETUP.md](docs/SETUP.md)**.

## Project layout

```text
dashboard/    React app (Cloudflare Pages)
worker/       API, sign-in, approvals and Gmail (Cloudflare Worker)
jobs/         Job search, scoring and resumes (Python)
migrations/   Tables, and the triggers that enforce the rules
docs/         Architecture, setup and screenshots
```

## Status and limits

- Online since 29 December 2026. The first full cloud run took 42 seconds.
- It does **not** submit applications. Job sites don't offer candidates an official way to do that, and some ban bots.
- Most job alert emails leave out the job description. Those jobs get no score until the description is added.
- Still to do: longer testing of the schedule, a monitoring page, and comparing scores with my own ratings of 30 jobs.

## Credits

I set the requirements, rules and design choices, and tested the app with my own job search. The code was written with [Claude Code](https://claude.com/claude-code), an AI coding assistant.

Built by **[Damini Saxena](https://github.com/Daminiritgithub)**.
