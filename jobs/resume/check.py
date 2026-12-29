"""Refuses any document that says something the confirmed profile doesn't."""

import re

from ..matching import Candidate
from ..skills import skills_in
from ..text import cities
from .build import Document, split_items
from .templates import TEMPLATES

_NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
_WORD = re.compile(r"[A-Za-z][\w+#-]*(?:\.\w+)*")
_OWN_WORDS = {"dear", "hiring", "team", "sincerely", "i", "my"}


class FactError(Exception):
    pass


def check_facts(doc: Document, profile: dict, me: Candidate, job: dict | None = None) -> None:
    """`job` is given for a cover letter, which may repeat the job's title, company and city."""
    facts = [fact["text"] for fact in profile["facts"]]
    known = " ".join(facts)
    # The generated sentences may name the job. Nothing else from the listing is ever allowed.
    job_text = f"{job['title']} {job['company']} {job['location']} {' '.join(cities(job['location'] or ''))}" if job else ""

    for text in doc.generated:
        _check_sentence(text, known, job_text, me)
    allowed = {_plain(text) for text in (*doc.generated, *facts, profile["fullName"])}
    for block in doc.blocks:
        text = _plain("".join(run.text for run in block.runs))
        if block.kind == "bullet" and text not in {_plain(fact) for fact in facts}:
            raise FactError(f"This line is not a confirmed fact: {text[:80]}")
        if block.kind == "text" and text not in allowed and not _reordered(text, facts):
            raise FactError(f"This text is not from your profile: {text[:80]}")
        if block.kind == "role":
            _check_role(block, known)
        for run in (*block.runs, *([block.right] if block.right else [])):
            if run.url and run.url.removeprefix("mailto:") not in profile["contact"].values():
                raise FactError("A link is not one of yours.")


def check_complete(doc: Document, profile: dict) -> None:
    missing = {fact["id"] for fact in profile["facts"]} - set(doc.facts_used)
    if missing:
        raise FactError(f"These facts were left out: {', '.join(sorted(missing))}")


def check_file(doc: Document, extracted: str, kind: str) -> None:
    """Reads the finished file back, the way recruiting software does."""
    found = _squeeze(extracted)
    for block in doc.blocks:
        for run in (*block.runs, *([block.right] if block.right else [])):
            text = _squeeze(run.text)
            # Headings are shown in capitals.
            if text not in found and not (block.kind == "heading" and text.upper() in found):
                raise FactError(f"The {kind} file lost some text: {run.text[:60]}")


def _check_sentence(text: str, known: str, job_text: str, me: Candidate) -> None:
    years = [float(value) for value in re.findall(r"(\d+(?:\.\d+)?) years? of experience", text)]
    if any(value > me.total_years for value in years):
        raise FactError("It claims more experience than your work dates show.")
    rest = re.sub(r"\d+(?:\.\d+)? years? of experience", "", text)
    source = f"{known} {job_text}"
    if extra := set(_NUMBER.findall(rest)) - set(_NUMBER.findall(source)):
        raise FactError(f"These numbers are not in your profile: {', '.join(sorted(extra))}")
    if extra := skills_in(rest) - skills_in(source):
        raise FactError(f"These skills are not in your profile: {', '.join(sorted(extra))}")
    if re.search(r"\b(completed|earned|graduated|holds? an?)\b", rest, re.I):
        raise FactError("It may claim a degree you haven't finished.")
    words = {word.lower() for word in _WORD.findall(source)} | _OWN_WORDS
    words |= {word.lower() for t in TEMPLATES.values() for word in _WORD.findall(" ".join((t.role, *t.headline)))}
    for sentence in re.split(r"(?<=[.:|]) ", rest):
        for word in _WORD.findall(sentence)[1:]:
            if word != word.lower() and not {word.lower(), word.lower().rstrip("s")} & words:
                raise FactError(f'"{word}" is not in your profile.')


def _check_role(block, known: str) -> None:
    parts = [run.text.removeprefix(" | ") for run in block.runs]
    if block.right and not block.right.url:
        parts.append(block.right.text)
    for part in parts:
        if part.lower() not in known.lower():
            raise FactError(f"This title, employer or date is not in your profile: {part[:80]}")


def _reordered(text: str, facts: list[str]) -> bool:
    """A skills line in another order, or several education facts joined into one line."""
    if all(part in {_plain(fact) for fact in facts} for part in text.split(" | ")):
        return True
    label, separator, items = text.partition(": ")
    return bool(separator) and any(
        fact.startswith(f"{label}: ") and sorted(split_items(fact[len(label) + 2:])) == sorted(split_items(items)) for fact in facts)


def _plain(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _squeeze(text: str) -> str:
    """Ignores spacing, and hyphens too, because PDF readers drop them where a line wraps."""
    return re.sub(r"[\s-]+", "", text)
