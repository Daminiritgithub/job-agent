"""Reads public job boards through the official APIs that companies publish for this purpose."""

import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from html import unescape

from .text import experience, html_to_text, job_fingerprint, risk_flags, tidy

MAX_DESCRIPTION = 20_000


class BoardError(Exception):
    pass


def get_json(url: str, tries: int = 3):
    request = urllib.request.Request(url, headers={"User-Agent": "personal-job-search/1.0", "Accept": "application/json"})
    for attempt in range(1, tries + 1):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            problem = f"HTTP {error.code}"
            if error.code < 500 and error.code != 429:
                break
        except (OSError, ValueError) as error:
            problem = type(error).__name__
        if attempt < tries:
            time.sleep(2 ** attempt)
    raise BoardError(f"Could not read the job board ({problem}).")


def greenhouse(board: str) -> list[dict]:
    data = get_json(f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true")
    return [_job(
        id=str(job["id"]),
        title=job["title"],
        location=job["location"]["name"],
        description=html_to_text(unescape(job.get("content") or "")),
        url=job["absolute_url"],
        posted=_utc(job.get("first_published") or job.get("updated_at")),
    ) for job in data["jobs"]]


def lever(board: str) -> list[dict]:
    data = get_json(f"https://api.lever.co/v0/postings/{board}?mode=json")
    jobs = []
    for job in data:
        place = job.get("categories") or {}
        sections = [f"{part['text']}\n{html_to_text(part['content'])}" for part in job.get("lists") or []]
        jobs.append(_job(
            id=job["id"],
            title=job["text"],
            location="; ".join(place.get("allLocations") or [place.get("location") or ""]),
            description=tidy("\n\n".join([job.get("descriptionPlain") or "", *sections, job.get("additionalPlain") or ""])),
            url=job["hostedUrl"],
            posted=datetime.fromtimestamp(job["createdAt"] / 1000, timezone.utc).isoformat(timespec="seconds"),
            employment=place.get("commitment"),
            remote=_remote(job.get("workplaceType")),
            salary=_salary(job.get("salaryRange")),
        ))
    return jobs


def ashby(board: str) -> list[dict]:
    data = get_json(f"https://api.ashbyhq.com/posting-api/job-board/{board}")
    return [_job(
        id=job["id"],
        title=job["title"],
        location="; ".join([job["location"], *(place["location"] for place in job.get("secondaryLocations") or [])]),
        description=tidy(job.get("descriptionPlain") or ""),
        url=job["jobUrl"],
        posted=_utc(job.get("publishedAt")),
        employment=job.get("employmentType"),
        remote=job.get("isRemote"),
    ) for job in data["jobs"] if job.get("isListed", True)]


READERS = {"greenhouse": greenhouse, "lever": lever, "ashby": ashby}


def read_board(kind: str, board: str) -> list[dict]:
    try:
        jobs = READERS[kind](board)
    except (KeyError, TypeError, AttributeError) as error:
        raise BoardError(f"The job board's format has changed ({type(error).__name__}).") from error
    if not jobs:
        # Without this, one empty reply would mark every stored job as closed.
        raise BoardError("The job board returned no jobs.")
    return jobs


def _job(id, title, location, description, url, posted, employment=None, remote=None, salary=(None, None)) -> dict:
    title, location = tidy(title), tidy(location)
    low, high = experience(title, description)
    return {
        "externalId": id,
        "title": title,
        "location": location,
        "description": description[:MAX_DESCRIPTION] or None,
        "url": url,
        "postedAt": posted,
        "employmentType": employment,
        "remote": True if remote is None and "remote" in location.lower() else remote,
        "experienceMin": low,
        "experienceMax": high,
        "salaryMinLpa": salary[0],
        "salaryMaxLpa": salary[1],
        "riskFlags": risk_flags(description),
    }


def add_fingerprints(company: str, jobs: list[dict]) -> None:
    """Same company, title and city means the same job, unless this board shows them as different openings."""
    seen: dict[str, str] = {}
    for job in sorted(jobs, key=lambda job: (job["postedAt"] or "", job["externalId"])):
        key = job_fingerprint(company, job["title"], job["location"])
        if seen.setdefault(key, job["description"]) != job["description"]:
            key = job_fingerprint(company, job["title"], job["location"], job["description"] or job["externalId"])
        job["fingerprint"] = key


def _utc(value: str | None) -> str | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc).isoformat(timespec="seconds")


def _remote(workplace: str | None) -> bool | None:
    return {"remote": True, "onsite": False, "hybrid": False}.get((workplace or "").lower())


def _salary(value: dict | None) -> tuple[float | None, float | None]:
    if not value or value.get("currency") != "INR" or "year" not in (value.get("interval") or ""):
        return None, None
    low, high = (round((value.get(key) or 0) / 100_000, 1) for key in ("min", "max"))
    return (low, high) if 1 <= low <= high else (None, None)
