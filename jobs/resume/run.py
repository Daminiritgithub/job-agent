"""Makes resumes for good matches. Run from the project folder: python -m jobs.resume.run"""

import hashlib
import json
import sys
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from datetime import date

from ..api import Api
from ..matching import read_candidate, wanted_skills
from ..settings import connect
from ..tasks import load_context, run_task
from .build import build_letter, build_resume, template_for
from .check import FactError, check_complete, check_facts, check_file
from .docx import make_docx, read_docx
from .pdf import RenderError, make_pdf, read_pdf

LAYOUT = "1"                         # raise this when the look of the files changes


def run(api: Api, today: date) -> int:
    return run_task(api, "resume", lambda: _make_all(api, today))


def _make_all(api: Api, today: date) -> dict:
    context = load_context(api)
    me = read_candidate(context["facts"], context["preferences"], today)
    profile = api.post("/resumes/profile", {})
    jobs = api.post("/resumes/jobs", {})["jobs"]

    def make(job: dict) -> str | None:
        try:
            made = make_resume(profile, me, job)
        except (FactError, RenderError) as error:
            return f"{job['company']}, {job['title']}: {error}"
        if made:
            api.post("/resumes", made)
            return "made"
        return None

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = [result for result in pool.map(make, jobs) if result]
    problems = [result for result in results if result != "made"]
    if problems:
        raise ValueError(f"{len(problems)} resume(s) blocked. " + " ".join(problems))
    return {"made": len(results)} if results else {}


def make_resume(profile: dict, me, job: dict) -> dict | None:
    """Returns nothing if the saved resume is already up to date."""
    resume, letter = build_resume(profile, me, job), build_letter(profile, me, job)
    check_facts(resume, profile, me)
    check_complete(resume, profile)
    check_facts(letter, profile, me, job)
    content = json.dumps([LAYOUT, asdict(resume), asdict(letter)], sort_keys=True)
    version = hashlib.sha256(content.encode()).hexdigest()
    if version == job["contentVersion"]:
        return None

    files = {"pdf": make_pdf(resume), "docx": make_docx(resume), "cover_letter": make_docx(letter, letter=True)}
    check_file(resume, read_pdf(files["pdf"]), "PDF")
    check_file(resume, read_docx(files["docx"]), "Word")
    check_file(letter, read_docx(files["cover_letter"]), "cover letter")
    return {
        "jobId": job["id"],
        "template": template_for(job["track"]),
        "contentVersion": version,
        "factsUsed": resume.facts_used,
        "missingSkills": sorted(name for name in wanted_skills(job["description"] or "", me) if name not in me.skills),
        "files": [{"kind": kind, "content": b64encode(data).decode(), "sha256": hashlib.sha256(data).hexdigest()}
                  for kind, data in files.items()],
    }


if __name__ == "__main__":
    api = connect()
    sys.exit(run(api, date.today()) if api else 2)
