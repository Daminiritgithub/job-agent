"""Makes the PDF with headless Chrome. The page contains only the owner's own facts, never text from a job listing."""

import os
import re
import shutil
import subprocess
import tempfile
from html import escape
from pathlib import Path

from .build import Document, Run

SIZES = (8.8, 8.6, 8.4, 8.2)        # points; the largest that fits one page is used
_BROWSERS = ("google-chrome", "google-chrome-stable", "chromium", "chrome",
             r"C:\Program Files\Google\Chrome\Application\chrome.exe", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
_READERS = ("pdftotext", r"C:\Program Files\Git\mingw64\bin\pdftotext.exe")
_STYLE = """@page{size:A4;margin:8mm 11mm}*{box-sizing:border-box}
body{font:%spt/1.17 Arial,'Liberation Sans',sans-serif;color:#111;margin:0}
a{color:#1a4fa0;text-decoration:none}
h1{font-size:18pt;text-align:center;margin:0;letter-spacing:.5px}
.headline{text-align:center;font-size:10pt;margin:1px 0}.contact{text-align:center;margin-bottom:2px}
h2{font-size:10.2pt;text-transform:uppercase;border-bottom:1px solid #111;margin:5px 0 2px;padding-bottom:1px}
p{margin:0 0 1.5px}ul{margin:1px 0 2px;padding-left:15px}li{margin-bottom:.8px}
.role{margin-top:3px;display:flex;justify-content:space-between}.right{white-space:nowrap;padding-left:8px}"""


class RenderError(Exception):
    pass


def make_pdf(doc: Document) -> bytes:
    for size in SIZES:
        pdf = _print(_html(doc, size))
        if len(re.findall(rb"/Type\s*/Page\b", pdf)) == 1:
            return pdf
    return _print(_html(doc, SIZES[0]))     # too long for one page, so keep it readable on two


def read_pdf(pdf: bytes) -> str:
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        file = Path(folder, "resume.pdf")
        file.write_bytes(pdf)
        result = subprocess.run([_find(_READERS, "pdftotext"), "-enc", "UTF-8", str(file), "-"], capture_output=True, timeout=30)
    if result.returncode:
        raise RenderError("The PDF could not be read back.")
    return result.stdout.decode()


def _html(doc: Document, size: float) -> str:
    parts, in_list = [], False
    for block in doc.blocks:
        if (block.kind == "bullet") != in_list:
            parts.append("<ul>" if block.kind == "bullet" else "</ul>")
            in_list = not in_list
        inner = "".join(map(_run, block.runs))
        if block.kind == "role":
            right = f'<span class="right">{_run(block.right)}</span>' if block.right else ""
            parts.append(f'<div class="role"><span>{inner}</span>{right}</div>')
        else:
            tag = {"name": "h1", "heading": "h2", "bullet": "li", "text": "p"}.get(block.kind)
            parts.append(f"<{tag}>{inner}</{tag}>" if tag else f'<div class="{block.kind}">{inner}</div>')
    parts.append("</ul>" if in_list else "")
    return (f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{escape(doc.title)}</title>'
            f"<style>{_STYLE % size}</style></head><body>{''.join(parts)}</body></html>")


def _run(run: Run) -> str:
    text = escape(run.text)
    if run.bold:
        text = f"<b>{text}</b>"
    return f'<a href="{escape(run.url)}">{text}</a>' if run.url else text


def _print(html: str) -> bytes:
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        page, output = Path(folder, "resume.html"), Path(folder, "resume.pdf")
        page.write_text(html, encoding="utf-8")
        subprocess.run([
            os.environ.get("CHROME_PATH") or _find(_BROWSERS, "Google Chrome"), "--headless=new", "--disable-gpu",
            "--no-first-run", "--disable-extensions", "--no-pdf-header-footer", f"--user-data-dir={Path(folder, 'browser')}",
            f"--print-to-pdf={output}", page.as_uri(),
        ], capture_output=True, timeout=60)
        if not output.exists():
            raise RenderError("Chrome could not make the PDF.")
        return output.read_bytes()


def _find(names: tuple[str, ...], label: str) -> str:
    found = next((path for name in names if (path := shutil.which(name))), None)
    if not found:
        raise RenderError(f"{label} is not installed.")
    return found
