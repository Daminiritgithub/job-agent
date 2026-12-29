import unittest
from unittest.mock import patch

from jobs import connectors, discover
from jobs.connectors import BoardError, add_fingerprints, read_board
from jobs.filters import track, wanted
from jobs.text import cities, experience, html_to_text, risk_flags


class Text(unittest.TestCase):
    def test_html_becomes_readable_text(self):
        html = "<h2>Role</h2><p>Build &amp; ship</p><ul><li>Python</li><li>SQL</li></ul><script>bad()</script>"
        self.assertEqual(html_to_text(html), "Role\n\nBuild & ship\n\n- Python\n\n- SQL")

    def test_city_spellings(self):
        self.assertEqual(cities("Bangalore, Karnataka"), ["Bengaluru"])
        self.assertEqual(cities("Hyderabad/Bangalore"), ["Bengaluru", "Hyderabad"])
        self.assertEqual(cities("Greater Noida"), ["Noida"])
        self.assertEqual(cities("Indianapolis"), [])

    def test_experience(self):
        cases = [
            ("Analyst I Exp- 8- 10 Years", "2 years of experience", (8, 10)),
            ("Engineer", "Requires 1-3 years of experience in SQL", (1, 3)),
            ("Engineer", "Experience: 2 to 4 yrs", (2, 4)),
            ("Engineer", "5+ years of hands-on Python", (5, None)),
            ("Engineer", "- 3–6 years in backend engineering", (3, 6)),
            ("Engineer", "1-2 years building AI apps.\n8+ years of overall experience", (8, None)),
            ("Engineer", "Payments for everyone above 11 years old", (None, None)),
            ("Engineer", "We grew 4x in the last 1 year.\nExperience with SQL", (None, None)),
            ("Engineer", "A 12 year old company", (None, None)),
            ("Engineer", "Freshers welcome", (None, None)),
        ]
        for title, description, expected in cases:
            with self.subTest(title=title, description=description):
                self.assertEqual(experience(title, description), expected)

    def test_risks_ignore_fraud_warnings(self):
        self.assertEqual(risk_flags("Pay a registration fee of Rs 500."), ["Asks for money"])
        self.assertEqual(risk_flags("Send your CV to hr.acme@gmail.com"), ["Uses a free email address"])
        self.assertEqual(risk_flags("Contact us on WhatsApp to apply"), ["Uses WhatsApp or Telegram"])
        self.assertEqual(risk_flags("You will build WhatsApp chatbots"), [])
        self.assertEqual(risk_flags("We never ask for a registration fee or contact you on WhatsApp."), [])


class Filters(unittest.TestCase):
    def test_tracks(self):
        cases = {
            "Applied AI Engineer": "Applied AI Engineer",
            "Generative AI Developer": "GenAI Engineer",
            "Machine Learning Engineer II": "ML Engineer",
            "Automation Lead Engineer": "AI Automation Engineer",
            "Senior Data Engineer": "Data Engineer",
            "Data Analyst- Finance": "Data Analyst",
            "Power BI Developer": "BI Analyst",
            "Python Developer": "Python Developer",
            "SDE 1 - Backend": "Software Engineer",
            "Account Director - Agentic AI Enterprise Sales": None,
            "Product Management - AI Payments": None,
            "Data Science Intern": None,
            "Director Data Science": None,
            "HR Business Analyst": None,
            "Chartered Accountant": None,
        }
        for title, expected in cases.items():
            with self.subTest(title=title):
                self.assertEqual(track(title), expected)

    def test_place_and_internship(self):
        job = {"title": "Data Engineer", "location": "Pune", "employmentType": None}
        self.assertTrue(wanted(job))
        self.assertTrue(wanted({**job, "location": "Remote - India"}))
        self.assertFalse(wanted({**job, "location": "Indianapolis, Indiana"}))
        self.assertFalse(wanted({**job, "location": "Chennai, Tamil Nadu"}))
        self.assertFalse(wanted({**job, "employmentType": "Intern"}))
        self.assertTrue(wanted({**job, "title": "Data Engineer Intern", "employmentType": "Intern"}, internships=True))


class Boards(unittest.TestCase):
    def read(self, kind, data):
        with patch.object(connectors, "get_json", return_value=data):
            return read_board(kind, "acme")

    def test_greenhouse(self):
        [job] = self.read("greenhouse", {"jobs": [{
            "id": 7, "title": " Data Engineer ", "location": {"name": "Bangalore "}, "absolute_url": "https://acme.test/7",
            "content": "&lt;p&gt;2+ years of experience&lt;/p&gt;", "first_published": "2026-12-16T14:28:08-05:00"}]})
        self.assertEqual((job["externalId"], job["title"], job["location"]), ("7", "Data Engineer", "Bangalore"))
        self.assertEqual((job["description"], job["experienceMin"]), ("2+ years of experience", 2))
        self.assertEqual(job["postedAt"], "2026-12-16T19:28:08+00:00")

    def test_lever(self):
        posting = {"id": "x", "text": "SDE", "createdAt": 1796910160012, "hostedUrl": "https://acme.test/x",
                   "categories": {"location": "Noida", "commitment": "Full-time"}, "workplaceType": "onsite",
                   "descriptionPlain": "About", "lists": [{"text": "Needs", "content": "<li>SQL</li>"}],
                   "salaryRange": {"min": 800000, "max": 1200000, "currency": "INR", "interval": "per-year-salary"}}
        [job] = self.read("lever", [posting])
        self.assertEqual(job["description"], "About\n\nNeeds\n- SQL")
        self.assertEqual((job["salaryMinLpa"], job["salaryMaxLpa"], job["remote"]), (8.0, 12.0, False))
        [job] = self.read("lever", [{**posting, "salaryRange": {"min": 0, "max": 0, "currency": "INR", "interval": "per-year-salary"}}])
        self.assertIsNone(job["salaryMinLpa"])

    def test_ashby_keeps_every_location_and_skips_unlisted(self):
        posting = {"id": "y", "title": "AI Engineer", "location": "Delhi", "secondaryLocations": [{"location": "Mumbai"}],
                   "jobUrl": "https://acme.test/y", "publishedAt": "2026-12-21T10:58:29.159+00:00", "isListed": True}
        jobs = self.read("ashby", {"jobs": [posting, {**posting, "id": "z", "isListed": False}]})
        self.assertEqual([job["location"] for job in jobs], ["Delhi; Mumbai"])

    def test_problems_are_reported_not_hidden(self):
        with self.assertRaisesRegex(BoardError, "no jobs"):
            self.read("lever", [])
        with self.assertRaisesRegex(BoardError, "format has changed"):
            self.read("greenhouse", {"unexpected": 1})

    def test_fingerprints(self):
        def job(id, description, location="Bangalore"):
            return {"externalId": id, "title": "Data Engineer", "location": location, "description": description, "postedAt": id}
        first, repost, other_team = job("1", "A"), job("2", "A", "Bengaluru, India"), job("3", "B")
        add_fingerprints("Acme", [other_team, repost, first])
        self.assertEqual(first["fingerprint"], repost["fingerprint"])
        self.assertNotEqual(first["fingerprint"], other_team["fingerprint"])


class FakeApi:
    def __init__(self, sources=(), claimed=True):
        self.start = {"claimed": claimed, "reason": "already done", "sources": list(sources)}
        self.calls = []

    def post(self, path, data):
        self.calls.append((path, data))
        if path == "/tasks/start":
            return self.start
        return {"added": len(data.get("jobs", [])), "duplicates": 0, "closed": 0}


class Run(unittest.TestCase):
    def test_one_broken_board_does_not_stop_the_others(self):
        good = {"externalId": "1", "title": "Data Engineer", "location": "Pune", "description": "x", "postedAt": "1", "employmentType": None}
        def read(kind, board):
            if board == "bad":
                raise BoardError("down")
            return [good, {**good, "externalId": "2", "title": "Sales Manager"}]
        api = FakeApi([{"id": 1, "kind": "lever", "name": "Bad", "board": "bad"}, {"id": 2, "kind": "lever", "name": "Good", "board": "good"}])
        with patch.object(discover, "read_board", read), patch("builtins.print"):
            self.assertEqual(discover.run(api, "k"), 0)
        self.assertIn(("/sources/1/finish", {"error": "down"}), api.calls)
        self.assertIn(("/sources/2/finish", {"seen": ["1"]}), api.calls)
        self.assertEqual(api.calls[-1][1]["error"], "Failed: Bad")

    def test_repeated_run_does_nothing(self):
        api = FakeApi(claimed=False)
        with patch("builtins.print"):
            self.assertEqual(discover.run(api, "k"), 0)
        self.assertEqual(len(api.calls), 1)


class Requests(unittest.TestCase):
    def test_requests_carry_their_own_name(self):
        from jobs.api import Api
        self.assertEqual(Api("https://agent.test", "key").sign("/x", b"{}")["User-Agent"], "job-agent/1.0")


if __name__ == "__main__":
    unittest.main()
