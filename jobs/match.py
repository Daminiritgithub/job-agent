"""Scores every open job that has no up-to-date score. Run from the project folder: python -m jobs.match"""

import sys
from collections import Counter
from datetime import date

from .api import Api
from .matching import read_candidate, score_job
from .settings import connect
from .tasks import load_context, run_task
from .text import experience, job_fingerprint, risk_flags


def run(api: Api, today: date) -> int:
    return run_task(api, "match", lambda: _score_all(api, today))


def _score_all(api: Api, today: date) -> Counter:
    context = load_context(api)
    me = read_candidate(context["facts"], context["preferences"], today)

    counts: Counter = Counter()
    while jobs := api.post("/matching/jobs", {"version": me.version})["jobs"]:
        matches = []
        for job in jobs:
            match = {"jobId": job["id"], **score_job(job, me)}
            if job["manual"]:
                match["details"] = _details(job)
            matches.append(match)
            counts[match["decision"]] += 1
        api.post("/matches", {"version": me.version, "matches": matches})
    return counts


def _details(job: dict) -> dict:
    """Fields a pasted job doesn't have yet. Job boards get theirs during the search."""
    low, high = experience(job["title"], job["description"] or "")
    return {
        "fingerprint": job_fingerprint(job["company"], job["title"], job["location"] or ""),
        "experienceMin": low,
        "experienceMax": high,
        "riskFlags": risk_flags(job["description"] or ""),
    }


if __name__ == "__main__":
    api = connect()
    sys.exit(run(api, date.today()) if api else 2)
