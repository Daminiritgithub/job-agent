import copy
import os
import re
import unittest
import zipfile
from datetime import date
from io import BytesIO
from unittest.mock import patch

from jobs.matching import read_candidate
from jobs.resume import run
from jobs.resume.build import Block, Run, build_letter, build_resume, split_items, template_for
from jobs.resume.check import FactError, check_complete, check_facts, check_file
from jobs.resume.docx import make_docx, read_docx
from jobs.resume.pdf import RenderError, make_pdf, read_pdf
from jobs.resume.templates import FOR_TRACK, TEMPLATES
from jobs.filters import TRACKS
from jobs.tests.test_matching import PREFERENCES

FACTS = [{"id": id, "section": section, "text": text} for id, section, text in [
    ("skill_1", "Skills", "Programming: Python, SQL, PySpark, AWS (S3, EC2)"),
    ("skill_2", "Skills", "BI: Excel, Power BI"),
    ("skill_3", "Skills", "Tools (practical exposure): LangChain, RAG"),
    ("acme_title", "Experience", "Analyst – Risk, Audit, Acme Pvt. Ltd., Pune"),
    ("acme_dates", "Experience", "Acme Pvt. Ltd.: Jan 2026 – Present"),
    ("acme_1", "Experience", "Built Python checks that saved 20% of review time."),
    ("acme_2", "Experience", "Built Power BI dashboards for R&D <leaders>."),
    ("beta_title", "Experience", "Software Intern, Beta, Delhi"),
    ("beta_dates", "Experience", "Beta: Jul 2025 – Jan 2026"),
    ("beta_1", "Experience", "Wrote SQL reports."),
    ("bot_name", "Projects", "Helper Bot (Python, RAG)"),
    ("bot_1", "Projects", "Answers questions about 500 documents."),
    ("mtech", "Education", "M.Tech, Data Science, Test University (currently pursuing)"),
    ("btech", "Education", "B.Tech, Computer Science, Test College, Pune"),
    ("btech_dates", "Education", "B.Tech: Aug 2021 – May 2025"),
    ("btech_cgpa", "Education", "CGPA: 7.1/10"),
    ("achievement_1", "Achievements", "Won a hackathon in 2024"),
]]
PROFILE = {"fullName": "Asha Rao", "facts": FACTS,
           "contact": {"phone": "+91-000", "email": "asha@example.com", "github": "https://github.com/asha"}}
ME = read_candidate(FACTS, PREFERENCES, date(2027, 1, 1))
JOB = {"id": "9:1", "company": "Good & Co", "title": "BI Analyst 2", "location": "Bangalore", "track": "BI Analyst",
       "description": "- Power BI and Excel\n- Spark\n- Kafka and Snowflake\n- LangChain", "contentVersion": None}


def text_of(doc) -> str:
    return "\n".join("".join(run.text for run in block.runs) + (f" {block.right.text}" if block.right else "") for block in doc.blocks)


class Build(unittest.TestCase):
    def test_every_track_has_a_template(self):
        self.assertEqual(set(FOR_TRACK), set(TRACKS))
        self.assertEqual(set(FOR_TRACK.values()), set(TEMPLATES))

    def test_every_template_keeps_every_fact_and_passes(self):
        for track in (*TRACKS, None):
            with self.subTest(track):
                doc = build_resume(PROFILE, ME, {**JOB, "track": track})
                check_complete(doc, PROFILE)
                self.assertIn("Won a hackathon in 2024", text_of(doc))

    def test_the_job_changes_the_order_only(self):
        first, second = (build_resume(PROFILE, ME, {**JOB, "description": text}) for text in ("- Power BI", "- Python"))
        bullets = lambda doc: [block.runs[0].text for block in doc.blocks if block.kind == "bullet"]
        self.assertIn("dashboards", bullets(first)[0])
        self.assertIn("Python checks", bullets(second)[0])
        self.assertEqual(sorted(bullets(first)), sorted(bullets(second)))

    def test_titles_dates_and_study_status(self):
        text = text_of(build_resume(PROFILE, ME, JOB))
        self.assertIn("Analyst – Risk, Audit | Acme Pvt. Ltd., Pune Jan 2026 – Present", text)
        self.assertIn("M.Tech, Data Science | Test University Currently Pursuing", text)
        self.assertIn("B.Tech, Computer Science | Test College, Pune Aug 2021 – May 2025", text)
        self.assertIn("Currently working at Acme and pursuing an M.Tech in Data Science.", text)

    def test_summary_is_honest(self):
        summary = build_resume(PROFILE, ME, JOB).generated[1]
        self.assertIn("1.5 years of experience (including an internship)", summary)
        self.assertIn("PySpark", summary)
        for absent in ("Kafka", "Snowflake", "LangChain"):
            self.assertNotIn(absent, summary)

    def test_brackets_stay_together(self):
        self.assertEqual(split_items("Python, AWS (S3, EC2), SQL"), ["Python", "AWS (S3, EC2)", "SQL"])

    def test_letter(self):
        letter = build_letter(PROFILE, ME, JOB)
        check_facts(letter, PROFILE, ME, JOB)
        text = text_of(letter)
        self.assertIn("the BI Analyst 2 role at Good & Co in Bengaluru", text)
        self.assertNotRegex(text, r"(?i)salary|lpa|notice|relocat")


class Check(unittest.TestCase):
    def rejects(self, message, change):
        doc = copy.deepcopy(build_resume(PROFILE, ME, JOB))
        change(doc)
        with self.assertRaisesRegex(FactError, message):
            check_facts(doc, PROFILE, ME)

    def test_the_real_resume_passes(self):
        self.assertEqual(template_for("BI Analyst"), "analytics")
        check_facts(build_resume(PROFILE, ME, JOB), PROFILE, ME)

    def test_invented_sentences_are_blocked(self):
        cases = {
            "numbers": "Cut costs by 35%.",
            "skills": "Works with Kafka.",
            "more experience": "Analyst with 3 years of experience.",
            "degree": "She completed an M.Tech.",
            "Google": "Worked at Google.",
        }
        for message, sentence in cases.items():
            with self.subTest(sentence):
                self.rejects(message, lambda doc: doc.generated.append(sentence))

    def test_changed_facts_are_blocked(self):
        cases = {
            "not a confirmed fact": Block("bullet", (Run("Built Python checks that saved 50% of review time."),)),
            "not from your profile": Block("text", (Run("BI: ", True), Run("Excel, Power BI, Tableau"))),
            "title, employer or date": Block("role", (Run("Senior Analyst", True),), Run("Jan 2020 – Present")),
            "link": Block("contact", (Run("GitHub", url="https://evil.test"),)),
        }
        for message, block in cases.items():
            with self.subTest(message):
                self.rejects(message, lambda doc: doc.blocks.append(block))

    def test_left_out_facts_are_blocked(self):
        doc = build_resume(PROFILE, ME, JOB)
        doc.facts_used.remove("beta_1")
        with self.assertRaisesRegex(FactError, "beta_1"):
            check_complete(doc, PROFILE)


class Files(unittest.TestCase):
    def test_word_file_keeps_all_text_and_links(self):
        doc = build_resume(PROFILE, ME, JOB)
        content = make_docx(doc)
        check_file(doc, read_docx(content), "Word")
        with zipfile.ZipFile(BytesIO(content)) as archive:
            self.assertIn("mailto:asha@example.com", archive.read("word/_rels/document.xml.rels").decode())
        self.assertEqual(content, make_docx(doc))
        with self.assertRaisesRegex(FactError, "lost some text"):
            check_file(doc, "Asha Rao", "Word")

    def test_pdf_is_one_page_with_text_and_links(self):
        doc = build_resume(PROFILE, ME, JOB)
        try:
            pdf = make_pdf(doc)
            check_file(doc, read_pdf(pdf), "PDF")
        except RenderError as error:
            if os.environ.get("CI"):
                raise
            self.skipTest(str(error))
        self.assertEqual(len(re.findall(rb"/Type\s*/Page\b", pdf)), 1)
        self.assertIn(b"mailto:asha@example.com", pdf)


class FakeApi:
    def __init__(self, jobs):
        self.jobs, self.sent = jobs, []

    def post(self, path, data):
        self.sent.append((path, data))
        return {"/tasks/start": {"claimed": True}, "/matching/context": {"facts": FACTS, "preferences": PREFERENCES},
                "/resumes/profile": PROFILE, "/resumes/jobs": {"jobs": self.jobs}}.get(path, {})

    def saved(self):
        return [data for path, data in self.sent if path == "/resumes"]


@patch.object(run, "make_pdf", lambda doc: b"%PDF")
@patch.object(run, "read_pdf", lambda pdf: "")
@patch("builtins.print")
class Runs(unittest.TestCase):
    def test_makes_each_resume_once(self, _):
        with patch.object(run, "check_file"):
            api = FakeApi([JOB])
            self.assertEqual(run.run(api, date(2027, 1, 1)), 0)
            [saved] = api.saved()
            self.assertEqual((saved["template"], saved["missingSkills"]), ("analytics", ["Kafka or streaming", "Snowflake"]))
            again = FakeApi([{**JOB, "contentVersion": saved["contentVersion"]}])
            self.assertEqual(run.run(again, date(2027, 1, 1)), 0)
            self.assertEqual(again.saved(), [])

    def test_a_blocked_resume_is_reported_and_not_saved(self, _):
        api = FakeApi([JOB])
        self.assertEqual(run.run(api, date(2027, 1, 1)), 1)
        self.assertEqual(api.saved(), [])
        self.assertIn("lost some text", api.sent[-1][1]["error"])


if __name__ == "__main__":
    unittest.main()
