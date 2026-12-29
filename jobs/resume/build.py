"""Writes a tailored resume and cover letter from confirmed facts.

Every fact is kept, word for word. A job changes only the headline, the summary and the order.
"""

import re
from dataclasses import dataclass, field

from ..matching import Candidate, wanted_skills
from ..skills import SKILLS, activities_in, skills_in
from ..text import cities
from .templates import DEFAULT, FOR_TRACK, TEMPLATES

# Names that read better in a sentence than the matcher's own labels.
_IN_A_SENTENCE = {
    "LLMs and generative AI": "LLMs", "OpenAI models": "GPT models", "ETL and data pipelines": "ETL pipelines",
    "Pandas or NumPy": "Pandas", "Machine learning": "machine learning", "Data quality": "data validation",
    "Model evaluation": "model evaluation", "Workflow automation": "workflow automation",
    "Prompt engineering": "prompt engineering",
}
_TOO_GENERAL = {"Data structures and algorithms"}
_LEGAL_ENDING = re.compile(r"(?: India)?(?: Member)? (?:Pvt|Private)\.? (?:Ltd|Limited)\.?$")
_LINKS = {"linkedin": "LinkedIn", "github": "GitHub", "portfolio": "Portfolio", "leetcode": "LeetCode", "codechef": "CodeChef"}


@dataclass(frozen=True)
class Run:
    text: str
    bold: bool = False
    url: str | None = None


@dataclass(frozen=True)
class Block:
    kind: str                        # name, headline, contact, heading, text, role or bullet
    runs: tuple[Run, ...]
    right: Run | None = None


@dataclass
class Document:
    title: str
    blocks: list[Block]
    generated: list[str]             # sentences that are not facts, for the checker
    facts_used: list[str] = field(default_factory=list)


@dataclass
class Relevance:
    """How closely a piece of text matches one job."""
    skills: dict[str, float]
    activities: set[str]

    def of(self, text: str) -> float:
        return sum(self.skills.get(name, 0) for name in skills_in(text)) + 0.5 * len(activities_in(text) & self.activities)

    def sort(self, items: list, key=lambda item: item) -> list:
        return sorted(items, key=lambda item: -self.of(key(item)))   # equal items keep their order


def template_for(track: str | None) -> str:
    return FOR_TRACK.get(track or "", DEFAULT)


def build_resume(profile: dict, me: Candidate, job: dict) -> Document:
    facts = profile["facts"]
    relevance = _relevance(job, me)
    template = TEMPLATES[template_for(job["track"])]
    owned = skills_in("\n".join(fact["text"] for fact in facts))
    headline = " | ".join((template.role, *(part for part in template.headline if skills_in(part) <= owned)))
    summary = _summary(template, facts, me, relevance)
    doc = Document(f"{profile['fullName']} - {template.role} Resume", [], [headline, summary])

    doc.blocks += [
        Block("name", (Run(profile["fullName"].upper()),)),
        Block("headline", (Run(headline, bold=True),)),
        Block("contact", _contact(profile["contact"])),
    ]
    _heading(doc, "Professional Summary")
    doc.blocks.append(Block("text", (Run(summary),)))

    _heading(doc, "Technical Skills")
    for fact in relevance.sort(_section(facts, "Skills"), lambda fact: fact["text"]):
        label, items = fact["text"].split(": ", 1)
        ordered = ", ".join(relevance.sort(split_items(items)))
        doc.blocks.append(Block("text", (Run(f"{label}: ", bold=True), Run(ordered))))
        doc.facts_used.append(fact["id"])

    _heading(doc, "Experience")
    for parts in _groups(_section(facts, "Experience")).values():
        employer, dates = parts["dates"]["text"].split(": ", 1)
        title, place = parts["title"]["text"].split(f", {employer}", 1)
        _entry(doc, title, employer + place, Run(dates, bold=True), parts, relevance)

    _heading(doc, "Projects")
    projects = list(_groups(_section(facts, "Projects")).values())
    link = Run("GitHub", url=profile["contact"]["github"]) if "github" in profile["contact"] else None
    for parts in relevance.sort(projects, lambda parts: " ".join(fact["text"] for fact in parts.values())):
        name, tools = re.fullmatch(r"(.+?)(?: \((.+)\))?", parts["name"]["text"]).groups()
        _entry(doc, name, tools or "", link, parts, relevance)

    _heading(doc, "Education")
    _education(doc, _section(facts, "Education"))

    _heading(doc, "Certifications & Achievements")
    for fact in relevance.sort(_section(facts, "Achievements"), lambda fact: fact["text"]):
        doc.blocks.append(Block("bullet", (Run(fact["text"]),)))
        doc.facts_used.append(fact["id"])
    return doc


def build_letter(profile: dict, me: Candidate, job: dict) -> Document:
    """States nothing about salary, notice or relocation. Those need the owner's approval."""
    facts, relevance = profile["facts"], _relevance(job, me)
    place = cities(job["location"] or "")
    where = f" in {place[0]}" if len(place) == 1 else ""
    opening = f"I would like to apply for the {job['title']} role at {job['company']}{where}. I have {_years(me)}"
    if employer := _current_employer(facts):
        opening += f", and I currently work at {employer}"
    named = _named_skills(facts, me, relevance)
    middle = f"My skills include {_join(named)}, which this role asks for. " if named else ""
    closing = "I would welcome the chance to discuss how I can help your team. My resume is attached. Thank you for your time."
    texts = ["Dear Hiring Team,", opening + ".", middle + "Some of my most relevant work:"]

    work = [fact for fact in facts if fact["section"] in ("Experience", "Projects") and re.search(r"_\d+$", fact["id"])]
    best = relevance.sort(work, lambda fact: fact["text"])[:3]
    blocks = [Block("name", (Run(profile["fullName"]),)), Block("contact", _contact(profile["contact"], ("linkedin", "github", "portfolio")))]
    blocks += [Block("text", (Run(text),)) for text in texts]
    blocks += [Block("bullet", (Run(fact["text"]),)) for fact in best]
    blocks += [Block("text", (Run(text),)) for text in (closing, "Sincerely,", profile["fullName"])]
    return Document(f"{profile['fullName']} - Cover Letter", blocks, [*texts, closing, "Sincerely,"], [fact["id"] for fact in best])


def split_items(text: str) -> list[str]:
    """Splits "Python, AWS (S3, EC2)" at commas outside brackets."""
    return re.split(r", (?![^(]*\))", text)


def _summary(template, facts: list[dict], me: Candidate, relevance: Relevance) -> str:
    known = " ".join(fact["text"] for fact in facts).lower()
    supported = lambda sentence: all(need.lower() in known for need in sentence.needs)
    focus = next((s.text for s in template.focus if supported(s)), None)
    sentences = [f"{template.role} with {_years(me)}{f' {focus}' if focus else ''}."]
    sentences += [s.text for s in template.details if supported(s)]
    if named := _named_skills(facts, me, relevance):
        sentences.append(f"Core skills: {_join(named)}.")
    now = [f"working at {employer}"] if (employer := _current_employer(facts)) else []
    for fact in _section(facts, "Education"):
        if "currently pursuing" in fact["text"].lower():
            degree, subject = fact["text"].split(", ")[:2]
            now.append(f"pursuing an {degree} in {subject}" if degree[0] in "AEIOM" else f"pursuing a {degree} in {subject}")
    if now:
        sentences.append(f"Currently {' and '.join(now)}.")
    return " ".join(sentences)


def _years(me: Candidate) -> str:
    """Rounded down to half a year, so it never overstates."""
    years = int(me.total_years * 2) / 2
    amount = f"{years:g} year{'' if years == 1 else 's'} of experience"
    return amount + (" (including an internship)" if me.total_years - me.work_years > 0.05 else "")


def _named_skills(facts: list[dict], me: Candidate, relevance: Relevance) -> list[str]:
    """Up to five skills the job names. Leaves out coursework and tools listed only as exposure."""
    used = "\n".join(f["text"] for f in facts if f["section"] != "Education" and "exposure" not in f["text"].lower())
    named = [name for name in relevance.skills if name in skills_in(used) - _TOO_GENERAL and me.skills.get(name) == 1]
    uses = lambda name: sum(name in skills_in(f["text"]) for f in facts)
    named.sort(key=lambda name: (-relevance.skills[name], -uses(name), name))
    # The profile's own word is used when it differs, such as PySpark for Spark.
    label = lambda name: _IN_A_SENTENCE.get(name, name)
    exact = lambda text: re.search(rf"(?<!\w){re.escape(text)}(?!\w)", used, re.I)
    return [label(name) if exact(label(name)) or name in _IN_A_SENTENCE else SKILLS[name].search(used)[0] for name in named[:5]]


def _relevance(job: dict, me: Candidate) -> Relevance:
    description = f"{job['title']}\n{job['description'] or ''}"
    return Relevance(wanted_skills(description, me), activities_in(description))


def _current_employer(facts: list[dict]) -> str | None:
    return next((_LEGAL_ENDING.sub("", f["text"].split(": ")[0]) for f in facts if f["id"].endswith("_dates") and f["text"].endswith("Present")), None)


def _contact(contact: dict[str, str], links: tuple[str, ...] = tuple(_LINKS)) -> tuple[Run, ...]:
    runs = [Run(contact["phone"])] if "phone" in contact else []
    if "email" in contact:
        runs.append(Run(contact["email"], url=f"mailto:{contact['email']}"))
    runs += [Run(_LINKS[key], url=contact[key]) for key in links if key in contact]
    return tuple(part for run in runs for part in (Run(" | "), run))[1:]


def _education(doc: Document, facts: list[dict]) -> None:
    extras = []
    dates = {fact["id"][:-6]: fact for fact in facts if fact["id"].endswith("_dates")}
    for fact in facts:
        doc.facts_used.append(fact["id"])
        if fact["id"].endswith("_dates"):
            continue
        if re.match(r"[\w ]+: ", fact["text"]):
            extras.append(fact["text"])
            continue
        text, pursuing = re.subn(r" \(currently pursuing\)$", "", fact["text"], flags=re.I)
        parts = text.split(", ")
        right = "Currently Pursuing" if pursuing else dates[fact["id"]]["text"].split(": ", 1)[1] if fact["id"] in dates else None
        doc.blocks.append(Block("role", _left(", ".join(parts[:2]), ", ".join(parts[2:])), Run(right, bold=True) if right else None))
    if extras:
        doc.blocks.append(Block("text", (Run(" | ".join(extras)),)))


def _entry(doc: Document, name: str, detail: str, right: Run | None, parts: dict, relevance: Relevance) -> None:
    doc.blocks.append(Block("role", _left(name, detail), right))
    bullets = [fact for key, fact in parts.items() if key.isdigit()]
    for fact in relevance.sort(bullets, lambda fact: fact["text"]):
        doc.blocks.append(Block("bullet", (Run(fact["text"]),)))
    doc.facts_used += [fact["id"] for fact in parts.values()]


def _left(name: str, detail: str) -> tuple[Run, ...]:
    return (Run(name, bold=True), Run(f" | {detail}")) if detail else (Run(name, bold=True),)


def _heading(doc: Document, text: str) -> None:
    doc.blocks.append(Block("heading", (Run(text),)))


def _section(facts: list[dict], name: str) -> list[dict]:
    return [fact for fact in facts if fact["section"] == name]


def _groups(facts: list[dict]) -> dict[str, dict[str, dict]]:
    """Facts "acme_title", "acme_dates" and "acme_1" become {"acme": {"title": …, "dates": …, "1": …}}."""
    groups: dict[str, dict[str, dict]] = {}
    for fact in facts:
        group, part = fact["id"].rsplit("_", 1)
        groups.setdefault(group, {})[part] = fact
    return groups


def _join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}"
