"""The five resume templates. A sentence is used only if the profile contains everything in its `needs`."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Sentence:
    text: str
    needs: tuple[str, ...]


@dataclass(frozen=True)
class Template:
    role: str
    headline: tuple[str, ...]
    focus: tuple[Sentence, ...]      # the first one the profile supports completes the opening sentence
    details: tuple[Sentence, ...]    # all that the profile supports


_EXPOSURE = Sentence("Practical exposure to LangChain/LangGraph, RAG and vector databases.",
                     ("LangChain", "LangGraph", "RAG", "vector databases", "exposure"))
_GENERAL = Sentence("working with Python and SQL", ("Python", "SQL"))

TEMPLATES = {
    "genai": Template(
        "AI Engineer",
        ("LLMs & Generative AI", "AI Agents & Automation", "Python"),
        (Sentence("building LLM-powered automation agents, prompt-engineered workflows and backend services in Python",
                  ("LLM-powered", "agent", "prompt engineering", "REST API", "Python")), _GENERAL),
        (Sentence("Integrates GPT models with n8n and REST APIs, adding response validation, retries, logging and KPI tracking so solutions hold up in production.",
                  ("GPT", "n8n", "REST APIs", "validated responses", "retry", "logging", "KPI tracking")), _EXPOSURE),
    ),
    "ai_ml": Template(
        "AI/ML Engineer",
        ("Python & Scikit-learn", "NLP & LLMs", "SQL"),
        (Sentence("building predictive models, LLM-powered workflows and data pipelines in Python",
                  ("predictive", "LLM-powered", "pipelines", "Python")), _GENERAL),
        (Sentence("Works across data preparation, model evaluation and automation with Scikit-learn, Pandas and NumPy.",
                  ("Scikit-learn", "Pandas", "NumPy", "model evaluation", "preprocessing")), _EXPOSURE),
    ),
    "data_engineering": Template(
        "Data Engineer",
        ("Python & SQL", "ETL Pipelines", "AWS & Azure"),
        (Sentence("building automated ETL pipelines in Python and SQL", ("automated ETL", "Python", "SQL")), _GENERAL),
        (Sentence("Extracts, validates, transforms and reconciles SAP and enterprise data, with automated data-quality checks.",
                  ("extract", "validate", "transform", "reconcile", "SAP", "data-quality checks")),
         Sentence("Skilled in query optimization, with AWS and Azure for cloud data work.", ("query optimization", "AWS", "Azure"))),
    ),
    "analytics": Template(
        "Data Analyst",
        ("SQL & Python", "Power BI & Tableau", "Data Quality & Automation"),
        (Sentence("turning business data into dashboards, KPI reports and automated checks with SQL, Python, Power BI and Tableau",
                  ("dashboards", "KPI reports", "automate", "SQL", "Python", "Power BI", "Tableau")), _GENERAL),
        (Sentence("Writes optimized SQL on large datasets, reconciles data across systems and translates stakeholder requirements into clear reporting.",
                  ("optimized SQL", "large datasets", "reconcile", "stakeholder requirements")),),
    ),
    "software": Template(
        "Software Engineer",
        ("Python & Django", "REST APIs", "SQL & AWS"),
        (Sentence("building REST APIs, backend services and automation in Python",
                  ("REST API", "Django", "automation", "Python")), _GENERAL),
        (Sentence("Improves reliability through test automation, log analysis and root-cause investigation, and optimizes SQL for large-scale data.",
                  ("test automation", "log analysis", "root-cause", "optimized SQL", "large-scale data")),),
    ),
}

FOR_TRACK = {
    "Applied AI Engineer": "genai", "GenAI Engineer": "genai", "AI Automation Engineer": "genai",
    "ML Engineer": "ai_ml", "Data Engineer": "data_engineering",
    "Analytics Engineer": "analytics", "Data Analyst": "analytics", "BI Analyst": "analytics",
    "Python Developer": "software", "Software Engineer": "software",
}
DEFAULT = "genai"
