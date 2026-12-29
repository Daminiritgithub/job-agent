"""Reads new job alerts and employer replies. Run from the project folder: python -m jobs.gmail"""

import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from .api import Api, ApiError
from .filters import wanted
from .mail import address, is_receipt, looks_like_jobs, read_alert, read_email, site_of, sort_reply, suggest_reply
from .settings import connect
from .tasks import load_context, run_task

# The API hands out 25 emails at a time.
ROUNDS = 6


def run(api: Api) -> int:
    start = api.post("/tasks/check", {"kind": "gmail"})
    if not start["ready"]:
        print(f"Skipped gmail: {start['reason']}.")
        return 0
    return run_task(api, "gmail", lambda: _read_all(api))


def _read_all(api: Api) -> Counter:
    counts: Counter = Counter()
    for _ in range(ROUNDS):
        start = api.post("/gmail/start", {})
        if not start["connected"]:
            raise ValueError("Gmail isn't connected.")
        if not start["emails"]:
            break
        internships = load_context(api)["preferences"]["allowInternships"]
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda item: _try_one(api, item, start, internships), start["emails"]))
        for result in results:
            counts.update(result)
        if any(result["try again later"] for result in results):      # these stay in the list for the next run
            break
    return +counts


def _try_one(api: Api, item: dict, start: dict, internships: bool) -> Counter:
    """One email that can't be opened must not stop the others."""
    try:
        return _read_one(api, item, start, internships)
    except ApiError:
        return Counter({"try again later": 1})


def _read_one(api: Api, item: dict, start: dict, internships: bool) -> Counter:
    email = read_email(api.post("/gmail/email", {"id": item["id"]}))
    done: dict = {"id": item["id"]}
    counts: Counter = Counter()
    if item["kind"] == "alert" and not is_receipt(email):
        sources = {source["name"]: source["id"] for source in start["sources"]}
        site = site_of(email["sender"])
        found = read_alert(site, email) if site in sources else []
        if found:
            jobs = [job for job in found if wanted({**job, "location": job["location"] or "India"}, internships)]
            done |= {"sourceId": sources[site], "jobs": jobs[:60]}
            counts["alerts"] += 1
        elif looks_like_jobs(email):
            done["unreadableFrom"] = address(email["sender"]) or "unknown sender"
            counts["unreadable"] += 1
    else:
        kind, application = sort_reply(email, start["applications"])
        counts[kind] += 1
        if kind != "other" or application:       # unrelated emails are not stored
            done["reply"] = {
                "applicationId": application and application["id"], "category": kind,
                "sender": email["sender"][:300], "subject": email["subject"][:500], "snippet": email["snippet"],
                "suggestedReply": suggest_reply(kind, application, start["name"]), "receivedAt": email["receivedAt"],
            }
    counts["new jobs"] += api.post("/gmail/done", done)["added"]
    return counts


if __name__ == "__main__":
    api = connect()
    sys.exit(run(api) if api else 2)
