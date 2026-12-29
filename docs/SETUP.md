# Set up and use the job agent

How it works is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run the checks

You need Node.js 24 and Python 3.12 or newer.

```powershell
npm ci
npm run typecheck
npm test
python -m unittest discover -s jobs/tests -t .
npm run build
```

The tests use a fake Google response and made-up data, so no accounts are needed.

## Run it on your computer

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of type **Web application**. Add this redirect address: `http://localhost:5173/api/auth/callback`
2. Copy `worker/.dev.vars.example` to `worker/.dev.vars`. Fill in the email address allowed to sign in and a random `AGENT_KEY`. Git ignores this file.
   To save the Google client ID and secret without showing them, run `powershell -ExecutionPolicy Bypass -File worker\save-google-keys.ps1`
3. Create the local database:

   ```powershell
   npm run migrate:local -w worker
   ```

4. Start the API, then start the website in a second terminal:

   ```powershell
   npm run dev -w worker
   ```

   ```powershell
   npm run dev -w dashboard
   ```

5. Open http://localhost:5173, sign in, and choose `private/profile.json`. Git ignores the `private` folder.

## Find jobs

With the app running:

```powershell
python -m jobs.discover
```

It checks the public job boards of 13 companies and keeps jobs in the ten career tracks and chosen cities. It runs at most once an hour. To run it again sooner, add `--run-key discover:any-new-name`.

To add a company, insert a row in `job_sources` with its Greenhouse, Lever or Ashby board name. Tracks and cities chosen in Settings apply when jobs are scored. To search for new ones, edit `jobs/filters.py` and `jobs/text.py`.

## Score jobs

Scoring runs after every search. To score without searching, for example after adding a job by hand:

```powershell
python -m jobs.match
```

It needs a confirmed profile and your preferences. Save them on the Settings page, or copy `docs/preferences.example.sql` to `private/preferences.sql`, enter your values, then run this in the `worker` folder:

```powershell
npx wrangler d1 execute damini-job-agent --local --file ../private/preferences.sql
```

80 or more is priority, 70 to 79 is shortlisted, and below 70 is rejected. The rules are in `jobs/matching.py` and the skills it recognises are in `jobs/skills.py`. No AI service is used.

## Make resumes

Resumes are made after every search, for open jobs that score 70 or more and jobs marked "Good fit". Jobs marked "Not for me" are skipped. To run only this step:

```powershell
python -m jobs.resume.run
```

It needs Google Chrome or Edge, and `pdftotext` (included with Git for Windows).

Each resume keeps every confirmed fact, word for word. The job changes only the headline, the summary and the order. `jobs/resume/check.py` then reads the finished files and refuses to save any number, skill, title, employer, date or link that isn't in the profile. The five templates are in `jobs/resume/templates.py`.

## Gmail

1. In the Google Cloud project, [turn on the Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). On the [Audience page](https://console.cloud.google.com/auth/audience), add your own address under **Test users**. While the Google app is in Testing, the connection ends after 7 days and you connect again. Once the site is public, complete the Branding page and choose **Publish app** on the Audience page to stop that.
2. Add a `TOKEN_KEY` to `worker/.dev.vars`. The example file shows how to create one.
3. Open Settings in the app and choose **Connect Gmail**. Tick both permissions: read email, and send email.

Gmail is read after every search. To read it on its own:

```powershell
python -m jobs.gmail
```

- **Job alerts** from LinkedIn, Naukri, Indeed, Foundit, Instahyre, Wellfound, Cutshort, Hirist and iimjobs become jobs. The emails have no description, so paste it in to get a score. Foundit, Indeed and Wellfound links hold private login or tracking codes, so those jobs link to the email in Gmail instead. An alert that can't be read is counted in Settings, never guessed.
- **Employer replies** are sorted into interview, recruiter call, assessment, confirmation or rejection. Only the sender, subject, preview and kind are saved. The app suggests a reply for you to copy. It cannot send one.
- **The daily report** goes only to the address allowed to sign in. No request can change the receiver or the text.
- The Python job can open only emails found by the fixed searches in `worker/src/inbox.ts`.

## Prepare and approve an application

1. In Matches, click **Prepare application**. The job needs a resume first. If an email shows you may have applied already, the app refuses.
2. In Approvals, answer each question. Greenhouse publishes its forms, so those questions are filled in for you. Lever and Ashby don't, so add the questions you see on the form.
3. Click **Approve application**. Changing an answer or adding a question cancels the approval.
4. Apply on the job page, then click **I applied**.

Suggested answers come only from your confirmed profile, your preferences, or your own earlier answer to the same question. Legal questions never get a suggestion. The database refuses to mark an application as submitted until every answer and the final yes are in place.

## Track applications

After applying on a company's site, click **I applied** next to the job. The Applications page then keeps its date, status, notes and the resume made for it. That resume is no longer replaced. Each job can have only one application.

## Pause, download or delete

All three are in Settings.

- **Pause** stops new runs, and refuses anything a running job tries to save.
- **Download** gives one JSON file with everything except resume files, sign-ins and keys.
- **Delete** erases everything except the list of job boards, then signs you out. It can't be undone.

## Put it online

Everything runs on free plans. Don't add a payment card to Cloudflare or GitHub: without one, reaching a limit only stops the app until the limit resets.

1. Sign in to Cloudflare: `cd worker`, then `npx wrangler login`.
2. Create the database: `npx wrangler d1 create damini-job-agent`. Put its ID in `worker/wrangler.jsonc`, then run `npx wrangler d1 migrations apply damini-job-agent --remote`.
3. Deploy the API from `worker`: `npx wrangler deploy`.
4. Deploy the site: `npm run build`, then from `dashboard`: `npx wrangler pages project create damini-job-agent --production-branch main` and `npx wrangler pages deploy --branch main`.
5. From the project folder, send the secrets: `node scripts/cloud.mjs secrets https://YOUR-SITE.pages.dev`.
6. Copy your data: `node scripts/cloud.mjs data`. Sign-ins and the Gmail connection are not copied.
7. In Google Cloud, add `https://YOUR-SITE.pages.dev/api/auth/callback` to the OAuth client's redirect addresses.
8. Run `node scripts/cloud.mjs agent-key`, and paste the key into GitHub under Settings > Secrets and variables > Actions, as `AGENT_KEY`. Add the site address there too, as a variable named `APP_ORIGIN`.
9. Turn on the schedule in `.github/workflows/agent.yml` and push to GitHub. The **Job agent** workflow then runs every 2 hours from 8:23 am to 8:23 pm in India, and can be started by hand from the Actions tab.
