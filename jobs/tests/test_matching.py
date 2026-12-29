import unittest
from datetime import date
from unittest.mock import patch

from jobs import match
from jobs.filters import TRACKS
from jobs.matching import read_candidate, score_job, wanted_skills
from jobs.skills import skills_in

FACTS = [{"id": id, "section": section, "text": text} for id, section, text in [
    ("skill_1", "Skills", "Python, SQL, Power BI, AWS, LangChain, RAG"),
    ("acme_title", "Experience", "Data Analyst, Acme"),
    ("acme_dates", "Experience", "Acme: Jan 2026 – Present"),
    ("acme_1", "Experience", "Built ETL pipelines and dashboards, and automated reports for stakeholders."),
    ("beta_title", "Experience", "Software Intern, Beta"),
    ("beta_dates", "Experience", "Beta: Jul 2025 – Jan 2026"),
    ("bot_name", "Projects", "Helper Bot (Python, RAG)"),
    ("bot_1", "Projects", "Answers questions using LangChain and Python."),
    ("btech", "Education", "B.Tech, Computer Science"),
    ("course", "Education", "Coursework: Deep Learning"),
]]
PREFERENCES = {
    "weights": {"skills": 35, "experience": 20, "responsibilities": 15, "projects": 10, "location": 8, "education": 5, "ctc": 4, "notice": 3},
    "tracks": list(TRACKS), "allowInternships": False,
    "locations": ["Pune", "Bengaluru"], "exclusions": ["Badcorp"], "ctcMinLpa": 6, "noticeDays": 60,
    "shortlistScore": 70, "priorityScore": 80,
}
TODAY = date(2027, 1, 1)
ME = read_candidate(FACTS, PREFERENCES, TODAY)
JD = """Requirements:
- 1-2 years of experience with Python and SQL
- Build ETL pipelines and dashboards
- LangChain and RAG
- Bachelor's degree"""


def job(**changes) -> dict:
    return {"company": "Good Ltd", "title": "Data Engineer", "description": JD, "location": "Pune", "remote": None,
            "employmentType": "Full-time", "salaryMaxLpa": None, **changes}


def reasons(result: dict) -> str:
    return " ".join(reason["text"] for reason in result["reasons"])


class ReadCandidate(unittest.TestCase):
    def test_experience_comes_from_dates(self):
        self.assertAlmostEqual(ME.work_years, 1.0, 1)
        self.assertAlmostEqual(ME.total_years, 1.5, 1)

    def test_overlapping_jobs_count_once(self):
        extra = [{"id": "side_dates", "section": "Experience", "text": "Side: Mar 2026 – Jun 2026"}]
        self.assertAlmostEqual(read_candidate(FACTS + extra, PREFERENCES, TODAY).total_years, ME.total_years)

    def test_coursework_counts_half(self):
        self.assertEqual((ME.skills["Deep learning"], ME.skills["Python"]), (0.5, 1))

    def test_missing_dates_are_an_error(self):
        with self.assertRaisesRegex(ValueError, "no work dates"):
            read_candidate(FACTS[:1], PREFERENCES, TODAY)

    def test_version_changes_with_the_profile(self):
        self.assertEqual(ME.version, read_candidate(FACTS, PREFERENCES, TODAY).version)
        self.assertNotEqual(ME.version, read_candidate(FACTS, {**PREFERENCES, "noticeDays": 30}, TODAY).version)


class Skills(unittest.TestCase):
    def test_similar_names_are_not_confused(self):
        self.assertEqual(skills_in("JavaScript"), {"JavaScript"})
        self.assertEqual(skills_in("We go beyond and excel in our work, for r"), set())
        self.assertEqual(skills_in("Go, C++ and C#"), {"Go", "C++", "C#"})
        self.assertEqual(skills_in("storage, html"), set())

    def test_one_of_several_choices_is_enough(self):
        self.assertEqual(set(wanted_skills("AWS, Azure or GCP", ME)), {"AWS"})
        self.assertEqual(set(wanted_skills("Snowflake or BigQuery", ME)), {"Snowflake", "BigQuery"})
        self.assertEqual(set(wanted_skills("AWS and Azure", ME)), {"AWS", "Azure"})

    def test_nice_to_have_counts_less(self):
        found = wanted_skills("Requirements\n- Python\nNice to have\n- Kafka\nWhat you will do\n- SQL", ME)
        self.assertEqual(found, {"Python": 1, "Kafka or streaming": 0.4, "SQL": 1})


class Score(unittest.TestCase):
    def test_strong_match_is_priority_and_explained(self):
        result = score_job(job(), ME)
        self.assertEqual((result["decision"], result["track"], result["missing"]), ("priority", "Data Engineer", []))
        self.assertGreaterEqual(result["score"], 90)
        self.assertEqual(len(result["reasons"]), 8)
        self.assertIn("Helper Bot", reasons(result))

    def test_unknown_facts_are_left_out(self):
        result = score_job(job(), ME)
        self.assertNotIn("ctc", result["breakdown"])
        self.assertIn("doesn't state the salary", reasons(result))

    def test_the_word_be_is_not_a_degree(self):
        text = JD.replace("Bachelor's degree", "You will be curious")
        self.assertNotIn("education", score_job(job(description=text), ME)["breakdown"])
        self.assertIn("education", score_job(job(description=text + "\n- B.E./B.Tech"), ME)["breakdown"])

    def test_missing_skills_lower_the_score(self):
        result = score_job(job(description=JD + "\n- Kafka, Snowflake, Airflow, Scala and Terraform"), ME)
        self.assertLess(result["score"], score_job(job(), ME)["score"])
        self.assertIn("Snowflake", result["missing"])

    def test_salary_and_notice(self):
        low = score_job(job(salaryMaxLpa=4, description=JD + "\nImmediate joiners only"), ME)
        self.assertEqual((low["breakdown"]["ctc"]["value"], low["breakdown"]["notice"]["value"]), (0, 0))
        fine = score_job(job(salaryMaxLpa=8, description=JD + "\nNotice period up to 60 days"), ME)
        self.assertEqual((fine["breakdown"]["ctc"]["value"], fine["breakdown"]["notice"]["value"]), (1, 1))

    def test_unstated_years_are_never_priority(self):
        result = score_job(job(description=JD.replace("1-2 years of ", "")), ME)
        self.assertEqual((result["score"], result["decision"]), (79, "shortlist"))

    def test_rejections_say_why(self):
        cases = {
            "asks for 3+ years": job(description=JD.replace("1-2", "3-5")),
            "senior role": job(title="Staff Data Engineer", description=JD.replace("1-2 years of ", "")),
            "not one of your cities": job(location="Chennai"),
            "internship": job(employmentType="Internship"),
            "sales": job(title="Data Sales Manager"),
            "exclusions": job(company="Badcorp"),
            "suspicious": job(description=JD + "\nPay a registration fee of Rs 500."),
            "completed Master's": job(description=JD.replace("Bachelor's degree", "M.Tech or Ph.D in Computer Science")),
            "Chartered Accountant": job(description=JD.replace("Bachelor's degree", "Must be a Chartered Accountant")),
        }
        for expected, listing in cases.items():
            with self.subTest(expected):
                result = score_job(listing, ME)
                self.assertEqual((result["decision"], result["score"]), ("reject", None))
                self.assertIn(expected, reasons(result))

    def test_settings_change_what_is_accepted(self):
        off = read_candidate(FACTS, {**PREFERENCES, "tracks": ["Data Analyst"]}, TODAY)
        self.assertIn("turned off Data Engineer", reasons(score_job(job(), off)))
        interns = read_candidate(FACTS, {**PREFERENCES, "allowInternships": True}, TODAY)
        self.assertIsNotNone(score_job(job(title="Data Engineer Intern", employmentType="Internship"), interns)["score"])

    def test_stretch_and_optional_degrees_are_not_rejected(self):
        for description in (JD.replace("1-2", "2-4"), JD + "\n- Master's degree preferred", JD + "\n- MBA is a plus"):
            self.assertIsNotNone(score_job(job(description=description), ME)["score"])

    def test_no_guess_without_enough_text(self):
        for description in (None, "", "Great company. Apply now."):
            result = score_job(job(description=description), ME)
            self.assertEqual((result["decision"], result["score"]), ("needs_jd", None))


class FakeApi:
    def __init__(self, facts=FACTS, preferences=PREFERENCES, jobs=()):
        self.context, self.pages, self.sent = {"facts": facts, "preferences": preferences}, [list(jobs)], {}

    def post(self, path, data):
        self.sent[path] = data
        if path == "/matching/jobs":
            return {"jobs": self.pages.pop() if self.pages else []}
        return {"/tasks/start": {"claimed": True}, "/matching/context": self.context}.get(path, {})


class Run(unittest.TestCase):
    def run_with(self, api):
        with patch("builtins.print"):
            return match.run(api, TODAY)

    def test_scores_and_completes_pasted_jobs(self):
        api = FakeApi(jobs=[job(id="a", manual=False), job(id="b", manual=True)])
        self.assertEqual(self.run_with(api), 0)
        board, pasted = api.sent["/matches"]["matches"]
        self.assertNotIn("details", board)
        self.assertEqual((pasted["details"]["experienceMin"], len(pasted["details"]["fingerprint"])), (1, 64))
        self.assertTrue(api.sent["/tasks/finish"]["ok"])

    def test_stops_without_a_confirmed_profile_or_preferences(self):
        for api in (FakeApi(facts=None), FakeApi(preferences=None)):
            self.assertEqual(self.run_with(api), 1)
            self.assertFalse(api.sent["/tasks/finish"]["ok"])
            self.assertNotIn("/matches", api.sent)


if __name__ == "__main__":
    unittest.main()
