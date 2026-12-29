import base64
import unittest

from jobs import gmail
from jobs.api import ApiError
from jobs.mail import address, read_alert, read_email, site_of, sort_reply, suggest_reply


def message(sender, subject, text="", html=""):
    part = lambda kind, body: {"mimeType": kind, "body": {"data": base64.urlsafe_b64encode(body.encode()).decode().rstrip("=")}}
    parts = [part(kind, body) for kind, body in (("text/plain", text), ("text/html", html)) if body]
    return {"internalDate": "1798434730000", "snippet": text[:80], "payload": {
        "mimeType": "multipart/alternative", "body": {}, "parts": parts,
        "headers": [{"name": "From", "value": sender}, {"name": "Subject", "value": subject}]}}


CARD = """<table><tr><td><a href="https://www.linkedin.com/comm/jobs/view/{0}/?trk=x&amp;token=secret"><img></a></td>
<td><a href="https://www.linkedin.com/comm/jobs/view/{0}/?trk=y">{1}</a></td></tr><tr><td><p>{2}</p></td></tr><tr><td>Easy Apply</td></tr></table>"""
LINKEDIN = "<style>x</style><p>Your job alert</p>" + CARD.format(4111111111, "Data Engineer", "Acme Labs · Pune, Maharashtra, India (Hybrid)") \
    + CARD.format(4222222222, "Sales Manager", "Beta · Delhi, India") + '<a href="https://www.linkedin.com/comm/jobs/alerts">Manage alerts</a>'


class Alerts(unittest.TestCase):
    def read(self, sender, text="", html=""):
        return read_alert(site_of(sender), read_email(message(sender, "Alert", text, html)))

    def test_html_alert(self):
        jobs = self.read("LinkedIn <jobalerts-noreply@linkedin.com>", html=LINKEDIN)
        self.assertEqual([(j["title"], j["company"], j["location"]) for j in jobs],
                         [("Data Engineer", "Acme Labs", "Pune, Maharashtra, India (Hybrid)"), ("Sales Manager", "Beta", "Delhi, India")])
        self.assertEqual(jobs[0]["url"], "https://www.linkedin.com/jobs/view/4111111111/")
        self.assertIsNone(jobs[0]["description"])

    def test_plain_text_alert(self):
        text = ("Your job alert for data engineer\n\nData Engineer\nAcme Labs\nPune, Maharashtra, India\nView job: https://www.linkedin.com/comm/jobs/view/4111111111/?trk=x\n"
                "-----------------\nBI Analyst\nBeta Pvt Ltd\nNoida, India\nView job: https://www.linkedin.com/comm/jobs/view/4222222222/?trk=x\n")
        jobs = self.read("jobalerts-noreply@linkedin.com", text)
        self.assertEqual([(j["title"], j["company"]) for j in jobs][1], ("BI Analyst", "Beta Pvt Ltd"))

    def test_job_site_card_with_rating_and_experience(self):
        html = ('<a href="https://www.naukri.com/job-listings-python-developer-acme-pune-1-to-3-years-010126501234?src=alert">'
                "<div>Python Developer</div><div>Acme</div><div>3.9 (120 Reviews)</div><div>1-3 Yrs</div><div>Pune</div></a>")
        job, = self.read("Naukri <naukrialerts@naukri.com>", html=html)
        self.assertEqual((job["title"], job["company"], job["location"], job["experienceMin"], job["experienceMax"]), ("Python Developer", "Acme", "Pune", 1, 3))

    def one(self, sender, subject, html):
        return read_alert(site_of(sender), read_email({**message(sender, subject, html=html), "id": "m1"}))

    def test_sites_with_private_links_point_to_the_email(self):
        foundit, = self.one("Foundit <opportunities@foundit.in>", "You're invited to apply for the Data Analyst (Fresher) role at Acme Private Limited",
                            "<p>Experience:<br>0-2 Years</p><p>Location:<br>Pune, Mumbai</p><a href='https://www.foundit.in/rio/autoLogin/SECRET'>Apply Now</a>")
        indeed, = self.one("Indeed <donotreply@match.indeed.com>", "Data Engineer @ Acme",
                           "<p>Data Engineer @ Acme</p><a href='https://cts.indeed.com/v3/SECRET'>Data Engineer</a><p>Acme</p><p>Gurugram, Haryana</p>")
        wellfound, = self.one("Wellfound <team@hi.wellfound.com>", "New jobs: ML Engineer at Acme",
                              "<p>ML Engineer</p><p>Acme / 11-50 Employees</p><p>| Remote only, India | years of exp | Internship</p><a href='https://links.wellfound.com/SECRET'>Learn More</a>")
        self.assertEqual((foundit["title"], foundit["company"], foundit["location"], foundit["experienceMax"]),
                         ("Data Analyst (Fresher)", "Acme Private Limited", "Pune, Mumbai", 2))
        self.assertEqual((indeed["title"], indeed["company"], indeed["location"]), ("Data Engineer", "Acme", "Gurugram, Haryana"))
        self.assertEqual((wellfound["company"], wellfound["location"], wellfound["employmentType"]), ("Acme", "Remote only, India", "Internship"))
        for job in (foundit, indeed, wellfound):
            self.assertEqual(job["url"], "https://mail.google.com/mail/#all/m1")

    def test_cutshort_and_naukri_layouts(self):
        cutshort, = self.one("Cutshort <notify@cutshort.io>", "1 fresh opportunities", "<p>Top picks for you</p><p>AI Engineer</p><p>Acme</p><p>Pune • ₹15 LPA • 1-3 yrs</p>"
                             "<a href='https://x.awstrack.me/L0/https:%2F%2Fcutshort.io%2Fjob%2FAI-Engineer-Pune-Acme-AbC12xYz%3Futm=1/1/0100'>Open job</a>")
        self.assertEqual((cutshort["title"], cutshort["company"], cutshort["location"], cutshort["experienceMin"]), ("AI Engineer", "Acme", "Pune", 1))
        self.assertEqual(cutshort["url"], "https://cutshort.io/job/AI-Engineer-Pune-Acme-AbC12xYz")
        naukri, = self.one("Naukri <naukrialerts@naukri.com>", "New jobs",
                           "<a href='https://www.naukri.com/jd/job-listings-analyst-acme-india-pune-0-to-2-years-161226000001?x=1'><p>Analyst</p><p>ACME INDIA</p><p>Pune</p></a>")
        self.assertEqual((naukri["company"], naukri["experienceMin"], naukri["experienceMax"]), ("ACME INDIA", 0, 2))

    def test_prompts_between_the_job_and_company_are_skipped(self):
        html = CARD.format(4111111111, "Associate", "<p>Ask them about the job</p><p>Acme India · Pune, India</p>")
        job, = self.read("jobalerts-noreply@linkedin.com", html=html)
        self.assertEqual((job["company"], job["location"]), ("Acme India", "Pune, India"))

    def test_unknown_layout_gives_nothing(self):
        self.assertEqual(self.read("naukrialerts@naukri.com", html='<a href="https://track.naukri.com/x">Data Engineer</a><p>Acme</p>'), [])
        self.assertEqual(self.read("jobalerts-noreply@linkedin.com", html='<a href="https://evil.example/linkedin.com/jobs/view/4111111111">Job</a><p>Acme</p>'), [])

    def test_sender_uses_the_real_address(self):
        self.assertEqual(site_of('"LinkedIn jobs@linkedin.com" <x@evil.example>'), None)
        self.assertEqual(site_of("x@notlinkedin.com"), None)
        self.assertEqual(address("HR <HR@Acme.com>"), "hr@acme.com")


APPLICATIONS = [{"id": "a", "company": "Acme", "title": "Data Engineer"}, {"id": "b", "company": "Beta", "title": "Data Analyst"},
                {"id": "c", "company": "Beta", "title": "BI Analyst"}]


class Replies(unittest.TestCase):
    def sort(self, subject, text, sender="Hiring <no-reply@ats.example>"):
        kind, application = sort_reply(read_email(message(sender, subject, text)), APPLICATIONS)
        return kind, application and application["id"]

    def test_kinds(self):
        cases = [
            ("Your application to Acme", "Thank you for applying. Unfortunately, we are moving forward with other candidates.", ("rejection", "a")),
            ("Acme: update", "After the interview with our team, we've decided not to proceed.", ("rejection", "a")),
            ("Acme online assessment", "Please complete your coding test on HackerRank within 3 days.", ("assessment", "a")),
            ("Interview invitation - Data Analyst at Beta", "We would like to schedule an interview.", ("interview", "b")),
            ("Beta opportunity", "Can we schedule a quick call this week?", ("recruiter_call", None)),
            ("Thanks for applying to Acme", "We have received your application.", ("confirmation", "a")),
            ("Your loan application", "Your EMI is due.", ("other", None)),
            ("Preliminary Screening - Virtual Interview", "We're pleased to invite you for a short preliminary screening. Unsubscribe", ("interview", None)),
            ("Your chat interview is ready", "You're invited to your first interview with us.", ("interview", None)),
            ("Thank you for your application to Acme", "We received your application. If you are not selected for this position, keep an eye on our jobs page.", ("confirmation", "a")),
            ("Thank you for your interest", "We have received and saved your application.", ("confirmation", None)),
            ("Your Application for Tester at Gamma Pvt Ltd successfully submitted", "Good luck", ("confirmation", None)),
            ("Did anyone say this to you?", "Thank you for applying yourself this year.", ("other", None)),
            ("Top 50 interview questions", "Book your interview prep course. Unsubscribe here.", ("other", None)),
        ]
        for subject, text, expected in cases:
            with self.subTest(subject=subject):
                self.assertEqual(self.sort(subject, text), expected)

    def test_company_must_be_a_whole_word(self):
        self.assertEqual(self.sort("Thanks for applying to Acmeville", "x"), ("confirmation", None))

    def test_drafts_make_no_promises(self):
        draft = suggest_reply("interview", APPLICATIONS[0], "Asha Rao")
        self.assertIn("Data Engineer role", draft)
        self.assertIn("[add your available times]", draft)
        self.assertNotRegex(draft.lower(), r"salary|ctc|lpa|notice|relocat|\d")
        self.assertIsNone(suggest_reply("rejection", None, "Asha Rao"))


class FakeApi:
    def __init__(self, emails):
        self.emails, self.saved = emails, []

    def post(self, path, data):
        if path == "/tasks/check":
            return {"ready": True}
        if path == "/tasks/start":
            return {"claimed": True}
        if path == "/gmail/start":
            if self.saved:
                return {"connected": True, "emails": []}
            return {"connected": True, "name": "Asha Rao", "applications": APPLICATIONS, "sources": [{"id": 15, "name": "LinkedIn"}, {"id": 16, "name": "Naukri"}],
                    "emails": [{"id": str(i), "kind": kind} for i, (kind, _) in enumerate(self.emails)]}
        if path == "/matching/context":
            return {"facts": [1], "preferences": {"allowInternships": False}}
        if path == "/gmail/email":
            email = self.emails[int(data["id"])][1]
            if isinstance(email, ApiError):
                raise email
            return email
        if path == "/gmail/done":
            self.saved = sorted([*self.saved, data], key=lambda item: item["id"])
            return {"added": len(data.get("jobs", []))}
        self.result = data
        return {}


class Run(unittest.TestCase):
    def test_saves_only_what_is_useful(self):
        api = FakeApi([
            ("alert", message("LinkedIn <jobalerts-noreply@linkedin.com>", "Alert", html=LINKEDIN)),
            ("alert", message("Naukri <naukrialerts@naukri.com>", "New jobs", html="<p>New layout</p>")),
            ("alert", message("Naukri <naukrialerts@naukri.com>", "Complete your profile", html="<p>Hello</p>")),
            ("alert", message("LinkedIn <jobs-noreply@linkedin.com>", "Your application was sent to Acme", html=LINKEDIN)),
            ("reply", message("hr@acme.example", "Thanks for applying to Acme", "We have received your application.")),
            ("reply", message("bank@example.com", "Your application", "Your loan application is approved.")),
        ])
        self.assertEqual(gmail.run(api), 0)
        self.assertEqual([job["title"] for job in api.saved[0]["jobs"]], ["Data Engineer"])
        self.assertEqual(api.saved[1]["unreadableFrom"], "naukrialerts@naukri.com")
        self.assertEqual(api.saved[2], {"id": "2"})
        self.assertEqual((api.saved[3]["reply"]["category"], "jobs" in api.saved[3]), ("confirmation", False))
        self.assertEqual(api.saved[4]["reply"]["category"], "confirmation")
        self.assertEqual(api.saved[5], {"id": "5"})
        self.assertTrue(api.result["ok"])

    def test_one_failed_email_does_not_stop_the_rest(self):
        good = ("reply", message("hr@acme.example", "Thanks for applying to Acme", "We have received your application."))
        api = FakeApi([("reply", ApiError("busy")), good])
        self.assertEqual(gmail.run(api), 0)
        self.assertEqual([item["id"] for item in api.saved], ["1"])
        self.assertEqual(api.result["result"], {"confirmation": 1, "try again later": 1})


if __name__ == "__main__":
    unittest.main()
