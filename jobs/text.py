"""Turns raw job board text into clean fields. A value that isn't clear is left as None, never guessed."""

import hashlib
import re
from html import unescape
from html.parser import HTMLParser

CITIES = {
    "Bengaluru": r"bengaluru|bangalore",
    "Gurugram": r"gurugram|gurgaon",
    "Noida": r"noida",
    "Delhi": r"delhi|\bncr\b",
    "Hyderabad": r"hyderabad",
    "Mumbai": r"mumbai",
    "Pune": r"\bpune\b",
}

BLOCKS = {"p", "div", "br", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "table", "section"}


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden += 1
        elif tag in BLOCKS:
            self.parts.append("\n- " if tag == "li" else "\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = max(0, self.hidden - 1)
        elif tag in BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def html_to_text(html: str) -> str:
    parser = _Text()
    parser.feed(html)
    parser.close()
    return tidy("".join(parser.parts))


def tidy(text: str) -> str:
    lines = [re.sub(r"\s+", " ", line).strip() for line in unescape(text).splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(line for line in lines if line != "-")).strip()


def cities(location: str) -> list[str]:
    return [name for name, pattern in CITIES.items() if re.search(pattern, location, re.I)]


_RANGE = r"(\d{1,2})(?:\.\d)?\s*\+?\s*(?:(?:-|–|—|to)\s*(\d{1,2})(?:\.\d)?)?\s*\+?\s*(?:years?|yrs?)\b"
_NEAR = r"experience|\bexp\b|hands-on|background"
_FOLLOWS = r"\s*(of|in|as|with|building)\b"


def experience(title: str, description: str) -> tuple[int | None, int | None]:
    """Minimum and maximum years asked for. The title wins, because it states the overall requirement.

    Otherwise the highest minimum wins: "8+ years overall, 1-2 years with AI" needs 8.
    """
    match = re.search(_RANGE, title, re.I)
    if match:
        return _years(match)
    found = []
    for match in re.finditer(_RANGE, description, re.I):
        line_start = description.rfind("\n", 0, match.start()) + 1
        before = description[max(line_start, match.start() - 40):match.start()]
        after = description[match.end():match.end() + 60].split("\n")[0]
        if re.match(_FOLLOWS, after, re.I) or re.search(_NEAR, before + " " + after, re.I):
            found.append(_years(match))
    return max((years for years in found if years[0] is not None), key=lambda years: years[0], default=(None, None))


def _years(match: re.Match) -> tuple[int | None, int | None]:
    low = int(match[1])
    high = int(match[2]) if match[2] else None
    if low > 25 or (high is not None and high < low):
        return None, None
    return low, high


_RISKS = {
    "Asks for money": r"(registration|training|security|processing|application) (fee|deposit|charge)|pay .{0,20}(fee|deposit)",
    "Uses WhatsApp or Telegram": r"\b(contact|message|text|ping|apply|reach|send|join)\b.{0,40}(whats\s?app|telegram)",
    "Uses a free email address": r"[\w.+-]+@(gmail|yahoo|outlook|hotmail)\.com",
}
_WARNING = r"\b(never|not|don't|doesn't|no|beware|fraud|scam)\b"


def risk_flags(description: str) -> list[str]:
    """Signs of a fake job. Sentences that warn about fraud are ignored."""
    sentences = [s for s in re.split(r"(?<=[.!?])\s+|\n", description) if not re.search(_WARNING, s, re.I)]
    return [name for name, pattern in _RISKS.items() if any(re.search(pattern, s, re.I) for s in sentences)]


def job_fingerprint(company: str, title: str, location: str, *extra: str) -> str:
    return fingerprint(company, title, " ".join(cities(location)) or location, *extra)


def fingerprint(*parts: str) -> str:
    plain = "|".join(re.sub(r"[^a-z0-9]+", " ", part.lower()).strip() for part in parts)
    return hashlib.sha256(plain.encode()).hexdigest()
