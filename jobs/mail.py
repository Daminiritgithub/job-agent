"""Reads job alert emails and sorts replies from employers. Emails are untrusted: their text is only compared, never obeyed."""

import base64
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import unquote

from .text import BLOCKS, cities, experience, job_fingerprint, tidy

# Each site: sender domains, and a job link with the job's number.
SITES = {
    "LinkedIn": (("linkedin.com",), r"https://(?:\w+\.)?linkedin\.com/(?:comm/)?jobs/view/(?:[\w%-]*-)?(\d{6,})"),
    "Naukri": (("naukri.com",), r"https://(?:www\.)?naukri\.com/(?:jd/)?job-listings-[\w%-]*?(\d{9,})"),
    "Indeed": (("indeed.com",), r"https://(?:[\w-]+\.)?indeed\.com/[^\s\"]*?\bjk=([0-9a-f]{16})"),
    "Foundit": (("foundit.in",), r"https://(?:www\.)?foundit\.in/(?:seeker/)?job/[\w%/-]*?(\d{6,})"),
    "Instahyre": (("instahyre.com",), r"https://(?:www\.)?instahyre\.com/job-(\d+)"),
    "Wellfound": (("wellfound.com",), r"https://(?:www\.)?wellfound\.com/jobs/(\d+)"),
    "Cutshort": (("cutshort.io",), r"https://(?:www\.)?cutshort\.io/job/[\w%-]*?-(\w{6,})(?![\w-])"),
    "Hirist": (("hirist.com", "hirist.tech"), r"https://(?:www\.)?hirist\.(?:com|tech)/j/[\w%-]*?(\d{5,})"),
    "iimjobs": (("iimjobs.com",), r"https://(?:www\.)?iimjobs\.com/j/[\w%-]*?(\d{5,})"),
}
_CLEAN_LINKS = {
    "LinkedIn": "https://www.linkedin.com/jobs/view/{}/",
}
# "India" alone or after a comma is a place. "Acme India" is a company.
_PLACE = r"(^|,\s*)india\b|\b(remote|hybrid|on-?site|work from home|wfh)\b"
# Lines on a job card that are neither the company nor the place.
_NOISE = (r"^(ask them|open job|learn more|view|apply|see|save|share|easy apply|actively|promoted|new\b|be an early|\d+ (connections?|alumni|applicants?|days?|hours?)|"
          r"posted|today|yesterday|just now|this company|fast growing|high skills|your profile|not disclosed|[\d.,\s★()+-]+(reviews?|ratings?)?$|"
          r"[\d.–-]+\s*[-–to\s\d.]*\+?\s*(yrs?|years?)|₹|rs\.?|inr|[\d.\s–-]+(lacs?|lpa|lakhs?))")


def read_email(message: dict) -> dict:
    """Turns Gmail's message format into plain fields."""
    headers = {item["name"].lower(): item["value"] for item in message["payload"].get("headers", [])}
    bodies: dict[str, str] = {}
    parts = [message["payload"]]
    while parts:
        part = parts.pop(0)
        parts += part.get("parts", [])
        data = part.get("body", {}).get("data")
        if data and part["mimeType"] in ("text/plain", "text/html") and not part.get("filename"):
            text = base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", "replace")
            bodies.setdefault(part["mimeType"], text)
    html = bodies.get("text/html", "")
    return {
        "sender": headers.get("from", "Unknown sender"),
        "subject": headers.get("subject", "(no subject)"),
        "receivedAt": datetime.fromtimestamp(int(message["internalDate"]) / 1000, timezone.utc).isoformat(timespec="seconds"),
        "snippet": tidy(message.get("snippet", ""))[:300],
        "link": f"https://mail.google.com/mail/#all/{message.get('id', '')}",
        "html": html,
        "text": tidy(bodies["text/plain"]) if bodies.get("text/plain", "").strip() else "\n".join(line for line, _ in _lines(html)),
    }


def address(sender: str) -> str:
    """The real address, not the display name, which anyone can fake."""
    found = re.search(r"<([^<>\s]+@[^<>\s]+)>\s*$", sender) or re.search(r"(\S+@\S+)$", sender)
    return found[1].lower() if found else ""


def site_of(sender: str) -> str | None:
    domain = address(sender).rpartition("@")[2]
    return next((name for name, (domains, _) in SITES.items() if any(domain == d or domain.endswith("." + d) for d in domains)), None)


def read_alert(site: str, email: dict) -> list[dict]:
    """The jobs in an alert. A job is left out unless its title, company and link are all clear."""
    if site in _TEMPLATES:
        cards = [_job(site, None, {"url": email["link"], "lines": lines}, email["receivedAt"]) for lines in _TEMPLATES[site](email)]
        return [job for job in cards if job]
    pattern = re.compile(SITES[site][1], re.I)
    cards: dict[str, dict] = {}
    current = None
    # In plain text and on Cutshort, the link comes after the job.
    after = not email["html"] or site == "Cutshort"
    for line, link in _lines(email["html"]) or [(line, None) for line in email["text"].splitlines()]:
        # Some sites wrap the job link in a tracking link.
        found = pattern.search(unquote(link)) if link else pattern.search(line)
        if found:
            key = found[1].lower()
            if after:
                cards.setdefault(key, {"url": found[0], "lines": current or []})
                current = []
                continue
            card = cards.setdefault(key, {"url": found[0], "lines": []})
            current = card["lines"]
        elif current is None:
            current = []
        if line and not re.match(r"[-_=]{5,}$", line):
            current.append(line)
        elif line and after:
            current = []
    return [job for key, card in cards.items() if (job := _job(site, key, card, email["receivedAt"], last=after))]


def _foundit(email: dict) -> list[list[str]]:
    """One job. The company is only in the subject."""
    named = re.search(r"apply for the (.+) role at (.+)$", email["subject"].strip())
    place = re.search(r"Location:\s*([^\n]+)", email["text"])
    years = re.search(r"Experience:\s*([^\n]+)", email["text"])
    return [[named[1], f"{named[2]} · {place[1] if place else 'India'}", years[1] if years else ""]] if named else []


def _indeed(email: dict) -> list[list[str]]:
    """One job. The subject is "Title @ Company", and the place follows the company in the email."""
    title, separator, company = (part.strip() for part in email["subject"].rpartition(" @ "))
    lines = [line for line, _ in _lines(email["html"])] or email["text"].splitlines()
    place = next((after for before, after in zip(lines, lines[1:]) if before == company), "")
    return [[title, f"{company} · {place or 'India'}"]] if separator else []


def _wellfound(email: dict) -> list[list[str]]:
    """Title, then "Company / Employees", then "| Place | years of exp | Type"."""
    lines = [line for line, _ in _lines(email["html"]) if line]
    return [[title, f"{company.split(' / ')[0]} · {facts.split('|')[1].strip()}", *facts.split("|")[2:]]
            for title, company, facts in zip(lines, lines[1:], lines[2:])
            if re.search(r" / .*Employees$", company) and facts.count("|") >= 2]


# These sites' links hold private login or tracking codes, so their jobs link to the email instead.
_TEMPLATES = {"Foundit": _foundit, "Indeed": _indeed, "Wellfound": _wellfound}


def is_receipt(email: dict) -> bool:
    """Job sites confirm applications from the same address as their alerts."""
    return bool(re.search(r"your application (was|has been) (sent|submitted)|application .{0,120}submitted", email["subject"], re.I))


def looks_like_jobs(email: dict) -> bool:
    """False for messages such as "complete your profile", which job sites send from the same address."""
    return bool(re.search(r"\b(jobs?|hiring|roles?|openings?|opportunit(y|ies)|vacanc(y|ies))\b| @ ", email["subject"], re.I))


def _job(site: str, key: str | None, card: dict, received: str, last: bool = False) -> dict | None:
    lines = [line.replace(" • ", " · ") for line in dict.fromkeys(card["lines"])]
    if last:                                      # keep only the lines just above the link
        joined = next((i - 1 for i, line in enumerate(lines) if _company_and_place(line)), None)
        apart = next((i - 2 for i, line in enumerate(lines) if _is_place(line.split(" · ")[0])), None)
        start = joined if joined is not None else apart
        lines = lines[-6:] if start is None else lines[max(0, start):]
    useful = [line for line in lines if line.strip() and not re.match(_NOISE, line.strip(), re.I)]
    if len(useful) < 2:
        return None
    title, rest = useful[0], useful[1:]
    # "Company · Place" on one line is the clearest sign.
    company, location = next((pair for line in rest if (pair := _company_and_place(line))), (None, None))
    if not company:
        parts = [part.strip() for line in rest for part in re.split(r"\s+[·|]\s+", line)]
        parts = [part for part in parts if part and not re.match(_NOISE, part, re.I)]
        company = next((part for part in parts if not _is_place(part)), None)
        location = next((part for part in parts if _is_place(part)), "")
    if not company or len(title) > 200 or len(company) > 120:
        return None
    facts = " ".join(lines[1:])
    low, high = experience(title, "\n".join(f"Experience: {part}" for line in lines[1:] for part in line.split(" · ")))
    if low is None and (years := re.search(r"-(\d{1,2})-to-(\d{1,2})-years", card["url"])):      # Naukri puts it in the link
        low, high = int(years[1]), int(years[2])
    return {
        "externalId": key or job_fingerprint(company, title, location)[:20], "company": company, "title": title,
        "location": location[:200], "description": None,
        "url": _CLEAN_LINKS.get(site, "{1}").format(key, card["url"]), "postedAt": received,
        "employmentType": "Internship" if re.search(r"\binternship\b", facts, re.I) else None,
        "remote": True if re.search(r"\bremote\b|work from home", location, re.I) else None,
        "experienceMin": low, "experienceMax": high, "salaryMinLpa": None, "salaryMaxLpa": None, "riskFlags": [],
        "fingerprint": job_fingerprint(company, title, location),
    }


def _company_and_place(line: str) -> tuple[str, str] | None:
    parts = [part.strip() for part in line.split(" · ")]
    return (parts[0], parts[1]) if len(parts) > 1 and parts[0] and _is_place(parts[1]) and not _is_city(parts[0]) else None


def _is_city(text: str) -> bool:
    return bool(cities(text)) and len(text) < 40


def _is_place(line: str) -> bool:
    return len(line) < 120 and bool(cities(line) or re.search(_PLACE, line, re.I))


class _Lines(HTMLParser):
    """Text lines of an email, each with the link around it."""

    def __init__(self):
        super().__init__()
        self.lines: list[tuple[str, str | None]] = []
        self.words: list[str] = []
        self.link: str | None = None
        self.line_link: str | None = None
        self.hidden = 0

    def end_line(self):
        text = tidy(re.sub(r"[\u034f\u00ad\u200b-\u200f\ufeff]", "", "".join(self.words)))
        if text or self.line_link:
            self.lines.append((text, self.line_link))
        self.words, self.line_link = [], self.link

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "title"):
            self.hidden += 1
        elif tag in BLOCKS or tag in ("td", "a"):
            self.end_line()
        if tag == "a":
            self.link = self.line_link = dict(attrs).get("href")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "title"):
            self.hidden = max(0, self.hidden - 1)
        elif tag == "a":
            self.end_line()
            self.link = self.line_link = None
        elif tag in BLOCKS or tag == "td":
            self.end_line()

    def handle_data(self, data):
        if not self.hidden:
            self.words.append(data)


def _lines(html: str) -> list[tuple[str, str | None]]:
    parser = _Lines()
    parser.feed(html)
    parser.close()
    parser.end_line()
    return parser.lines


# The first kind that fits wins. A rejection often also mentions the interview, so it is checked first.
_KINDS = [
    ("rejection", r"unfortunately|regret to inform|not (be )?(moving|proceeding|progressing) forward|(will|decided|chosen|choosing) not (be )?(to )?(proceed|progress|mov)\w*|"
                  r"(moving|move|proceed|proceeding) (forward |ahead )?with other (candidates|applicants)|not (been )?(selected|shortlisted)|position has been filled|"
                  r"unable to (offer|move|proceed)"),
    ("assessment", r"\b(online|coding|technical|skills?|aptitude) (assessment|test|challenge)\b|\bassessment (link|invitation|invite)\b|"
                   r"complete (the|your|an?|this) (\w+ )?(assessment|test|challenge)|take-?home|hackerrank|codility|hackerearth|mettl"),
    ("interview", r"\binterview (invitation|invite|schedul\w*|confirmation|details|slot)\b|\b(virtual|chat|video|telephonic) interview\b|preliminary screening|"
                  r"\binvited? (you )?(to|for) .{0,40}\b(interview|screening)\b|(schedule|scheduled|invite you|invited|book) .{0,60}\binterview\b|"
                  r"\binterview (is|has been) (scheduled|confirmed)|subject: .*\binterview\b"),
    ("recruiter_call", r"(schedule|set up|have|book|arrange|hop on) (a |an )?(\w+ ){0,3}(call|chat|conversation)\b|(good|best|suitable|convenient) time to (talk|speak|connect|call)|"
                       r"share your (availability|(updated )?(cv|resume))"),
    ("confirmation", r"(thank you|thanks) for (applying|your application|submitting)|\b(received|submitted|saved) your (application|candidature)|"
                     r"your application .{0,200}\b(received|submitted|sent)\b|application (received|submitted|confirmation|success)"),
]
_NEWSLETTER = r"interview (tips|questions|guide|prep|insights)|webinar|newsletter|digest|\bcourse\b"
_APPLIED = r"appl(y|ied|ication)|candidature|your interest|submitted|received"


def sort_reply(email: dict, applications: list[dict]) -> tuple[str, dict | None]:
    """The kind of reply, and the application it belongs to. The link is left empty unless one application clearly fits."""
    text = f"subject: {email['subject']}\n{email['text']}"
    plain = re.sub(r"\s+", " ", text).lower().replace("’", "'")
    application = _application(email, plain, applications)
    # "If you are not selected, we will..." is a promise, not a rejection.
    certain = re.sub(r"\b(if|should) you\b[^.!?]*", "", plain)
    kind = next((kind for kind, pattern in _KINDS if re.search(pattern, certain if kind == "rejection" else plain)), "other")
    subject = email["subject"].lower()
    # Only the subject is checked for newsletter words. A real invitation often has an unsubscribe link too.
    if not application and (re.search(_NEWSLETTER, subject) or (kind == "confirmation" and not re.search(_APPLIED, subject))):
        kind = "other"
    return kind, application


def _application(email: dict, plain: str, applications: list[dict]) -> dict | None:
    def named(words: str, text: str) -> bool:
        return bool(re.search(rf"(?<!\w){re.escape(words.lower())}(?!\w)", text))

    top = f"{email['sender']} {email['subject']}".lower()
    same = [a for a in applications if named(a["company"], top)] or \
           [a for a in applications if named(a["company"], plain) and named(a["title"], plain)]
    if len(same) > 1:
        same = [a for a in same if named(a["title"], plain)]
    return same[0] if len(same) == 1 else None


def suggest_reply(kind: str, application: dict | None, name: str) -> str | None:
    """A draft for the owner to edit and send. It promises nothing about dates, salary, notice or relocation."""
    asks = {
        "interview": "Thank you for the invitation to interview{role}. I'm interested and look forward to speaking with you.\n\n"
                     "I'm available at [add your available times]. Please let me know if one of these works.",
        "recruiter_call": "Thank you for getting in touch{role}. I'd be glad to speak with you.\n\n"
                          "I'm available at [add your available times]. Please let me know if one of these works.",
        "assessment": "Thank you for sending the assessment{role}. I have received it and will complete it by [add the date].",
    }
    if kind not in asks:
        return None
    role = f" for the {application['title']} role" if application else ""
    return f"Hello,\n\n{asks[kind].format(role=role)}\n\nRegards,\n{name}"
