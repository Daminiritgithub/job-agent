"""Finds new jobs, reads Gmail, scores the jobs, and makes resumes for the good matches. Run from the project folder: python -m jobs.discover"""

import argparse
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from . import gmail, match
from .api import Api, ApiError
from .connectors import BoardError, add_fingerprints, read_board
from .filters import wanted
from .resume import run as resumes
from .settings import connect

BATCH = 20


def check_source(api: Api, source: dict, internships: bool) -> dict:
    path = f"/sources/{source['id']}"
    try:
        found = read_board(source["kind"], source["board"])
        jobs = [job for job in found if wanted(job, internships)]
        add_fingerprints(source["name"], jobs)
    except BoardError as error:
        api.post(f"{path}/finish", {"error": str(error)})
        return {"error": str(error)}

    totals = {"read": len(found), "matching": len(jobs), "added": 0, "duplicates": 0}
    for start in range(0, len(jobs), BATCH):
        saved = api.post(f"{path}/jobs", {"jobs": jobs[start:start + BATCH]})
        totals["added"] += saved["added"]
        totals["duplicates"] += saved["duplicates"]
    totals["closed"] = api.post(f"{path}/finish", {"seen": [job["externalId"] for job in jobs]})["closed"]
    return totals


def run(api: Api, run_key: str) -> int:
    start = api.post("/tasks/start", {"runKey": run_key, "kind": "discover"})
    if not start["claimed"]:
        print(f"Nothing to do: {start['reason']}.")
        return 0

    def check(source: dict) -> tuple[str, dict]:
        try:
            result = check_source(api, source, start.get("allowInternships", False))
        except ApiError as error:
            result = {"error": str(error)}
        print(source["name"], result, flush=True)
        return source["name"], result

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = dict(pool.map(check, start["sources"]))

    failed = [name for name, result in results.items() if "error" in result]
    ok = len(failed) < len(results)
    api.post("/tasks/finish", {
        "runKey": run_key, "ok": ok, "result": results,
        "error": f"Failed: {', '.join(failed)}" if failed else None,
    })
    return 0 if ok else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-key", default=f"discover:{datetime.now(timezone.utc):%Y-%m-%dT%H}",
                        help="A run with the same key happens only once. The default changes every hour.")
    options = parser.parse_args()
    api = connect()
    if not api:
        return 2
    try:
        found = run(api, options.run_key)
        read = gmail.run(api)
        scored = match.run(api, date.today())
        made = resumes.run(api, date.today())
        return found or read or scored or made
    except ApiError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
