"""Decides which jobs are worth storing: the ten career tracks, in the chosen cities."""

import re

from .text import cities

_BUILDER = r"(engineer|developer|scientist|architect|specialist|programmer)"
TRACKS = {
    "GenAI Engineer": rf"\b(gen\s?ai|generative ai|llms?|agentic|prompt)\b.*{_BUILDER}|{_BUILDER}.*\b(gen\s?ai|generative ai|llms?|agentic)\b",
    "AI Automation Engineer": rf"\bautomation\b.*{_BUILDER}|{_BUILDER}.*\bautomation\b",
    "ML Engineer": rf"\b(ml|mlops|machine learning|deep learning|nlp)\b.*{_BUILDER}|{_BUILDER}.*\b(ml|machine learning|nlp)\b|\bdata scien(tist|ce)\b",
    "Applied AI Engineer": rf"\b(ai|artificial intelligence)\b.*{_BUILDER}|{_BUILDER}.*\bai\b",
    "Analytics Engineer": r"\banalytics engineer",
    "Data Engineer": rf"\b(data|etl|big data)\b.*{_BUILDER}|{_BUILDER}.*\bdata\b",
    "BI Analyst": r"\b(bi|business intelligence|power bi|tableau)\b.*\b(analyst|developer|engineer)\b",
    "Data Analyst": r"\b(data|business|product|risk) analyst\b|\banalyst\b.*\b(data|analytics)\b|\banalytics\b.*\banalyst\b",
    "Python Developer": r"\bpython\b",
    "Software Engineer": r"\b(software|backend|back end|full[\s-]?stack|platform|application|forward deployed)\b.*\b(engineer|developer)\b|\bsde\b|\bmember of technical staff\b",
}
_EXCLUDED = re.compile(
    r"\b(sales|pre-?sales|account|recruit\w*|talent|hr|human resources|people partner|marketing|gtm|"
    r"product manage\w*|program manage\w*|project manage\w*|manager|director|head|vp|vice president|"
    r"counsel|legal|solutions? (engineer|architect)|customer (success|support)|technical support|data ?center)\b", re.I)
_INTERN = re.compile(r"\b(intern|internship|trainee program)\b", re.I)


def excluded(title: str, internships: bool = False) -> bool:
    return bool(_EXCLUDED.search(title) or (_INTERN.search(title) and not internships))


def track(title: str, internships: bool = False) -> str | None:
    if excluded(title, internships):
        return None
    return next((name for name, pattern in TRACKS.items() if re.search(pattern, title, re.I)), None)


def in_chosen_place(location: str) -> bool:
    return bool(cities(location) or re.search(r"\bindia\b", location, re.I))


def wanted(job: dict, internships: bool = False) -> bool:
    if not internships and re.search(r"\bintern", job["employmentType"] or "", re.I):
        return False
    return bool(track(job["title"], internships) and in_chosen_place(job["location"]))
