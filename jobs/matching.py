"""Scores one job against the confirmed profile, using fixed rules, and explains every point.

Anything the job doesn't state is left out of the score. It is never counted as a match.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date

from .filters import excluded, track
from .skills import ACTIVITIES, GROUP_OF, SKILLS, activities_in, skills_in
from .text import cities, experience, risk_flags

RULES = "1"
STRETCH_YEARS = 0.5
MIN_SKILLS = 3

_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_PERIOD = re.compile(r"([A-Z][a-z]{2})[a-z]* (\d{4})\s*[–-]\s*(?:([A-Z][a-z]{2})[a-z]* (\d{4})|Present)")
_NICE = re.compile(r"\b(nice[\s-]to[\s-]have|good[\s-]to[\s-]have|preferred|preferably|bonus|a plus|advantage|desirable|optional)\b", re.I)
_HEADING = re.compile(r"\b(requirements?|responsibilit\w+|qualifications?|skills?|experience|about|benefits?|perks|you will|you'll|what|who|why|role|must)\b", re.I)
_CHOICE = re.compile(r"\bor\b|/|\b(?:such as|like|e\.?g|similar|equivalent|any|one of)\b", re.I)
_SENIOR = re.compile(r"\b(senior|sr|staff|principal|lead|architect|iii|iv)\b|\b(?:sde|engineer|developer)[\s-]*[34]\b", re.I)
_MIDDLE = re.compile(r"\bii\b|\b(?:sde|engineer|developer)[\s-]*2\b", re.I)
_DEGREE = re.compile(r"\bbachelor|\bb\.?\s?tech\b|\bb\.\s?(?:e|s|sc)\b|\b(?-i:BE|BS|BSc)\b|\bundergraduate|\bengineering degree|\bdegree in\b", re.I)
_BACHELOR = re.compile(r"\bbachelor|\bb\.?\s?tech\b|\bb\.\s?(?:e|s|sc)\b|\b(?-i:BE|BS|BSc)\b|\bundergraduate|\bgraduates?\b|\bany degree\b", re.I)
_OTHER_DEGREES = {
    "a completed Master's degree": re.compile(r"\bmaster'?s?\b(?:'s)? (?:degree|in)\b|\bm\.?\s?(?:tech|sc)\b", re.I),
    "a PhD": re.compile(r"\bph\.?\s?d\b", re.I),
    "an MBA": re.compile(r"\bmba\b", re.I),
    "a Chartered Accountant qualification": re.compile(r"\bchartered accountant\b|(?-i:\bCA\b)(?=\s*(?:qualified|/|\())", re.I),
}
_TRACK_RECORD = re.compile(r"\b(?:demonstrated|proven|strong) (?:track record|experience)\b|\btrack record of\b", re.I)
_NOTICE = re.compile(r"\bnotice(?: period)?\b.{0,40}?(\d{1,3})\s*days|(\d{1,3})\s*days.{0,15}\bnotice", re.I)
_IMMEDIATE = re.compile(r"\bimmediate(?:ly)? (?:joiners?|joining|available)|\bjoin immediately\b", re.I)

LABELS = {
    "skills": "Skills", "experience": "Experience", "responsibilities": "Day-to-day work", "projects": "Projects",
    "location": "Location", "education": "Education", "ctc": "Salary", "notice": "Notice period",
}


@dataclass
class Candidate:
    skills: dict[str, float]        # 1 for used skills, 0.5 for skills known only from coursework
    activities: set[str]
    projects: dict[str, set[str]]
    work_years: float               # without internships
    total_years: float
    preferences: dict
    version: str                    # changes whenever scores must be calculated again


def read_candidate(facts: list[dict], preferences: dict, today: date) -> Candidate:
    skills: dict[str, float] = {}
    activities: set[str] = set()
    projects: dict[str, set[str]] = {}
    for fact in facts:
        level = 0.5 if fact["section"] == "Education" else 1.0
        for skill in skills_in(fact["text"]):
            skills[skill] = max(skills.get(skill, 0), level)
        if fact["section"] in ("Experience", "Projects"):
            activities |= activities_in(fact["text"])
        if fact["section"] == "Projects":
            projects.setdefault(_group(fact), set()).update(skills_in(fact["text"]))
    names = {_group(f): re.split(r" \(|:", f["text"])[0] for f in facts if f["id"].endswith("_name")}

    internships = {_group(f) for f in facts if f["id"].endswith("_title") and re.search(r"\bintern\b", f["text"], re.I)}
    periods = [(_group(f), _period(f["text"], today)) for f in facts if f["section"] == "Experience"]
    periods = [(group, period) for group, period in periods if period]
    if not periods:
        raise ValueError("The profile has no work dates, so experience can't be calculated.")
    work = _years([period for group, period in periods if group not in internships])
    total = _years([period for _, period in periods])

    state = json.dumps([RULES, facts, preferences, round(total, 1)], sort_keys=True)
    return Candidate(skills, activities, {names.get(g, g): s for g, s in projects.items()}, work, total, preferences,
                     f"{RULES}-{hashlib.sha256(state.encode()).hexdigest()[:12]}")


def score_job(job: dict, me: Candidate) -> dict:
    title, description, location = job["title"], job["description"] or "", job["location"] or ""
    field = track(title, me.preferences["allowInternships"])
    low, high = experience(title, description)

    problem = _blocker(job, me, field, low)
    if problem:
        return _result(field, None, "reject", {}, [_reason("bad", problem)], [])
    if not description.strip():
        return _result(field, None, "needs_jd", {}, [_reason("unknown", "The full job description is missing, so there is no score.")], [])

    needed = wanted_skills(description, me)
    if len(needed) < MIN_SKILLS:
        return _result(field, None, "needs_jd", {}, [_reason("unknown", "The description names too few skills to give a fair score.")], [])

    parts = {
        "skills": _skills(needed, me),
        "experience": _experience(title, description, low, high, me),
        "responsibilities": _responsibilities(description, me),
        "projects": _projects(needed, me),
        "location": _location(location, job["remote"], me),
        "education": _education(description),
        "ctc": _salary(job, me),
        "notice": _notice(description, me),
    }
    weights = me.preferences["weights"]
    known = {name: part for name, part in parts.items() if part[0] is not None}
    score = int(100 * sum(weights[n] * p[0] for n, p in known.items()) / sum(weights[n] for n in known) + 0.5)
    if low is None:
        score = min(score, me.preferences["priorityScore"] - 1)
        parts["experience"] = (parts["experience"][0], parts["experience"][1] + " Until you check, it can't be a priority job.")
    decision = ("priority" if score >= me.preferences["priorityScore"]
                else "shortlist" if score >= me.preferences["shortlistScore"] else "reject")
    reasons = [_reason(_fit(value), text, name) for name, (value, text) in parts.items()]
    breakdown = {name: {"value": round(value, 2), "weight": weights[name]} for name, (value, _) in known.items()}
    missing = sorted((s for s in needed if s not in me.skills), key=lambda s: (-needed[s], s))
    return _result(field, score, decision, breakdown, reasons, missing)


def wanted_skills(description: str, me: Candidate) -> dict[str, float]:
    """Each skill the job names: 1 if needed, 0.4 if only nice to have."""
    found: dict[str, float] = {}
    nice_section = False
    for line in description.splitlines():
        bullet = line.startswith(("-", "•", "●", "*"))
        if not bullet and 0 < len(line) < 70 and (_NICE.search(line) or _HEADING.search(line)):
            nice_section = bool(_NICE.search(line))
        weight = 0.4 if nice_section or _NICE.search(line) else 1.0
        names = skills_in(line)
        if _CHOICE.search(line):
            # "AWS, Azure or GCP": having one is enough.
            covered = {GROUP_OF[name] for name in names if name in GROUP_OF and name in me.skills}
            names = {name for name in names if name in me.skills or GROUP_OF.get(name) not in covered}
        for name in names:
            found[name] = max(found.get(name, 0), weight)
    return found


def _blocker(job: dict, me: Candidate, field: str | None, low: int | None) -> str | None:
    title, description, location = job["title"], job["description"] or "", job["location"] or ""
    limit = me.total_years + STRETCH_YEARS
    internships = me.preferences["allowInternships"]
    if excluded(title, internships):
        return "This is an internship, sales, HR, management or non-technical role."
    if field and field not in me.preferences["tracks"]:
        return f"You turned off {field} jobs in Settings."
    for word in me.preferences["exclusions"]:
        if re.search(rf"\b{re.escape(word)}\b", f"{title} {job['company']}", re.I):
            return f'It matches "{word}" in your exclusions.'
    if not internships and re.search(r"\bintern", job["employmentType"] or "", re.I):
        return "This is an internship."
    flags = risk_flags(description)
    if flags:
        return f"It looks suspicious: {', '.join(flags).lower()}."
    if low is not None and low > limit:
        return f"It asks for {low}+ years. You have about {me.total_years:.1f}, including your internship."
    if low is None and _SENIOR.search(title):
        return "It's a senior role, going by its title. It doesn't state the years needed."
    if _place(location, job["remote"], me) is None:
        return f"{location or 'Its location'} is not one of your cities."
    # If a bachelor's degree is accepted anywhere, higher degrees are only an extra.
    for line in [] if _BACHELOR.search(description) else description.splitlines():
        if _NICE.search(line) or re.search(r"\b(equivalent|similar)\b", line, re.I):
            continue
        requires = re.search(r"\b(requir\w+|must|mandatory|only|need\w*|degree|qualified)\b", line, re.I)
        for degree, pattern in _OTHER_DEGREES.items():
            if pattern.search(line) and (requires or pattern.match(line.lstrip("-•●* "))):
                return f"It requires {degree}."
    return None


def _skills(needed: dict[str, float], me: Candidate):
    value = sum(weight * me.skills.get(name, 0) for name, weight in needed.items()) / sum(needed.values())
    have = [name for name in needed if me.skills.get(name) == 1]
    studied = [name for name in needed if me.skills.get(name) == 0.5]
    text = f"You have {len(have)} of the {len(needed)} skills it names"
    text += f": {', '.join(sorted(have))}." if have else "."
    if studied:
        text += f" Known from coursework only, counted as half: {', '.join(sorted(studied))}."
    return value, text


def _experience(title: str, description: str, low: int | None, high: int | None, me: Candidate):
    if low is None:
        if _MIDDLE.search(title):
            return 0.5, "It doesn't state the years needed, but the title is a level above entry."
        if _TRACK_RECORD.search(description):
            return 0.3, "It doesn't state the years needed, but it asks for a proven track record. You are early in your career."
        return None, "It doesn't state the years needed."
    asked = f"It asks for {low}–{high} years" if high is not None else f"It asks for {low}+ years"
    if low <= me.work_years:
        return 1.0, f"{asked}. You have about {me.work_years:.1f} in full-time work."
    if low <= me.total_years:
        return 0.9, f"{asked}. You have about {me.total_years:.1f}, including your internship."
    return 0.7, f"{asked}. You have about {me.total_years:.1f}, including your internship, so it's a small stretch."


def _responsibilities(description: str, me: Candidate):
    asked = activities_in(description)
    if not asked:
        return None, "It doesn't describe the daily work clearly."
    done = [name for name in ACTIVITIES if name in asked and name in me.activities]
    new = [name for name in ACTIVITIES if name in asked and name not in me.activities]
    text = f"You have done {len(done)} of {len(asked)} kinds of work it describes"
    text += f": {', '.join(done)}." if done else "."
    if new:
        text += f" New to you: {', '.join(new)}."
    return len(done) / len(asked), text


def _projects(needed: dict[str, float], me: Candidate):
    if not me.projects:
        return 0.0, "Your profile has no projects."
    name, shared = max(((name, skills & needed.keys()) for name, skills in me.projects.items()), key=lambda p: len(p[1]))
    if not shared:
        return 0.0, "None of your projects use the skills it names."
    return min(1.0, len(shared) / 3), f"Your project {name} uses {', '.join(sorted(shared))}."


def _place(location: str, remote: bool | None, me: Candidate) -> tuple[float, str] | None:
    chosen = [city for city in cities(location) if city in me.preferences["locations"]]
    if chosen:
        return 1.0, f"{', '.join(chosen)} {'are' if len(chosen) > 1 else 'is'} on your list."
    if re.search(r"\bindia\b", location, re.I) and not cities(location):
        if remote or re.search(r"\bremote\b", location, re.I):
            return 1.0, "It's remote within India."
        if re.fullmatch(r"\W*india\W*", location, re.I):
            return 0.6, "It's in India, but the city isn't stated."
    return None


def _location(location: str, remote: bool | None, me: Candidate):
    return _place(location, remote, me)


def _education(description: str):
    if re.search(r"\b((?-i:IITs?|NITs?|BITS)|tier[\s-]?(?:1|i|one))\b.{0,60}\b(only|college|institute|graduates?|degree|preferred)\b", description, re.I):
        return 0.4, "It asks for a graduate of a top-tier college such as an IIT."
    if _DEGREE.search(description):
        return 1.0, "Your B.Tech in Artificial Intelligence & Data Science meets the degree it asks for."
    return None, "It doesn't ask for a specific degree."


def _salary(job: dict, me: Candidate):
    top, expected = job["salaryMaxLpa"], me.preferences["ctcMinLpa"]
    if top is None or expected is None:
        return None, "It doesn't state the salary."
    if top >= expected:
        return 1.0, f"It pays up to ₹{top:g} LPA, which meets your expected range."
    return 0.0, f"It pays up to ₹{top:g} LPA, below your expected range."


def _notice(description: str, me: Candidate):
    mine = me.preferences["noticeDays"]
    if match := _NOTICE.search(description):
        days = int(match[1] or match[2])
        fits = mine <= days
        return float(fits), f"It accepts up to {days} days' notice. Yours is {mine}."
    if _IMMEDIATE.search(description):
        return float(mine == 0), f"It wants someone who can join immediately. Your notice is {mine} days."
    return None, "It doesn't mention a notice period."


def _result(field, score, decision, breakdown, reasons, missing) -> dict:
    return {"track": field, "score": score, "decision": decision, "breakdown": breakdown, "reasons": reasons, "missing": missing}


def _fit(value: float | None) -> str:
    return "unknown" if value is None else "good" if value >= 0.7 else "partly" if value >= 0.3 else "bad"


def _reason(fit: str, text: str, part: str | None = None) -> dict:
    return {"fit": fit, "text": text, "part": LABELS[part] if part else None}


def _group(fact: dict) -> str:
    return fact["id"].rsplit("_", 1)[0]


def _period(text: str, today: date) -> tuple[date, date] | None:
    match = _PERIOD.search(text)
    if not match:
        return None
    start = date(int(match[2]), _MONTHS.index(match[1].lower()) + 1, 1)
    end = date(int(match[4]), _MONTHS.index(match[3].lower()) + 1, 1) if match[3] else today
    return start, end


def _years(periods: list[tuple[date, date]]) -> float:
    """Overlapping jobs count once."""
    days, reached = 0, date.min
    for start, end in sorted(periods):
        days += max(0, (end - max(start, reached)).days)
        reached = max(reached, end)
    return days / 365.25
