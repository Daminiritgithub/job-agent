"""Skills and work activities the matcher can recognise, in job descriptions and in the profile alike."""

import re

# Skills in one group can stand in for each other when a job says "AWS, Azure or GCP".
_GROUPS = {
    "languages": {
        "Python": r"python|pyspark",
        "SQL": r"\w*sql",
        "Java": r"java",
        "JavaScript": r"javascript|js",
        "TypeScript": r"typescript",
        "Go": r"golang|(?-i:Go)(?=\s*[,/)]|\s+(?:or|and)\b)",
        "C++": r"c\+\+",
        "C#": r"c#|\.net",
        "Scala": r"scala",
        "R": r"(?-i:R)(?=\s*[,/)]|\s+(?:or|programming)\b)",
        "Rust": r"rust",
        "Kotlin": r"kotlin",
    },
    "backend": {
        "Django": r"django",
        "FastAPI": r"fastapi",
        "Flask": r"flask",
        "Node.js": r"node(?:\.?js)?",
        "Spring Boot": r"spring(?:\s?boot)?",
    },
    "frontend": {
        "React": r"react(?:\.?js)?",
        "Angular": r"angular(?:\.?js)?",
        "Vue": r"vue(?:\.?js)?",
    },
    "warehouse": {
        "Snowflake": r"snowflake",
        "BigQuery": r"big\s?query",
        "Redshift": r"redshift",
        "Azure Synapse": r"synapse|azure sql dw",
        "Databricks": r"databricks",
    },
    "big data": {
        "Spark": r"(?:py)?spark",
        "Hadoop": r"hadoop",
        "Hive": r"hive",
    },
    "orchestration": {
        "Airflow": r"airflow",
        "Azure Data Factory": r"data factory|adf",
        "dbt": r"dbt",
    },
    "databases": {
        "PostgreSQL": r"postgres(?:ql)?",
        "MySQL": r"mysql",
        "NoSQL": r"nosql|mongo\s?db|dynamo\s?db|cassandra",
        "Redis": r"redis",
        "Elasticsearch": r"elastic\s?search|opensearch",
    },
    "dashboards": {
        "Power BI": r"power\s?bi",
        "Tableau": r"tableau",
        "Looker": r"looker",
        "Metabase": r"metabase|superset|qlik\w*",
    },
    "cloud": {
        "AWS": r"aws|amazon web services",
        "Azure": r"azure",
        "Google Cloud": r"gcp|google cloud",
    },
    "ml libraries": {
        "Scikit-learn": r"scikit-?\s?learn|sklearn",
        "PyTorch": r"pytorch",
        "TensorFlow": r"tensorflow|keras",
        "XGBoost": r"xgboost|lightgbm",
    },
    "llm frameworks": {
        "LangChain or LangGraph": r"lang\s?chain|lang\s?graph",
        "LlamaIndex": r"llama\s?index",
        "CrewAI or AutoGen": r"crew\s?ai|autogen",
    },
    "llm models": {
        "OpenAI models": r"gpt(?:-\d\w*)?|openai (?:api|models?)|azure openai",
        "Claude": r"claude|anthropic",
        "Gemini": r"gemini",
        "LLaMA": r"llama",
    },
}
_SINGLE = {
    "Excel": r"(?-i:Excel)(?! (?:in|at)\b)|excel (?:skills|sheets?)",
    "REST APIs": r"rest(?:ful)?[\s-]?apis?|api (?:design|development)|apis",
    "Microservices": r"micro-?\s?services?",
    "GraphQL or gRPC": r"graphql|grpc",
    "ETL and data pipelines": r"etl|elt|data pipelines?",
    "Kafka or streaming": r"kafka|kinesis|flink|stream processing",
    "Data modelling": r"data model(?:l)?ing|dimensional model\w*|star schema",
    "Data quality": r"data[\s-](?:quality|validation|governance)|reconciliation",
    "Docker": r"docker|containeri[sz]\w+",
    "Kubernetes": r"kubernetes|k8s",
    "Terraform": r"terraform|infrastructure[\s-]as[\s-]code",
    "CI/CD": r"ci\s?/\s?cd|github actions|jenkins",
    "Git": r"git|github",
    "Linux": r"linux|unix",
    "Monitoring tools": r"prometheus|grafana|datadog|opentelemetry",
    "Machine learning": r"machine learning|ml",
    "Deep learning": r"deep learning|neural networks?",
    "NLP": r"nlp|natural language processing",
    "Computer vision": r"computer vision|image processing",
    "Statistics": r"statistics|statistical \w+|hypothesis testing",
    "Experiments and A/B tests": r"a/b[\s-]test\w*|experimentation",
    "Pandas or NumPy": r"pandas|numpy",
    "MLOps": r"mlops|mlflow|model (?:serving|monitoring)",
    "Model evaluation": r"model evaluation|evaluat\w+ (?:models?|ai systems)|evals|evaluation (?:systems?|harness\w*|frameworks?|pipelines?)",
    "LLMs and generative AI": r"llms?|large language models?|gen(?:erative)?[\s-]?ai",
    "Prompt engineering": r"prompt(?:s|ing)?(?: engineering| design)|prompting",
    "RAG": r"rag|retrieval[\s-]augmented\s\w+",
    "Vector databases": r"vector (?:databases?|dbs?|stores?|search)|pinecone|faiss|weaviate|chroma(?:db)?|pgvector",
    "AI agents": r"ai agents?|agentic|multi-?agent|llm agents?|agent(?:s|ic)? (?:systems?|workflows?|frameworks?)",
    "Fine-tuning": r"fine-?\s?tun\w+|lora|rlhf",
    "Workflow automation": r"n8n|zapier|workflow automation|process automation",
    "SAP": r"sap",
    "Data structures and algorithms": r"data structures?|algorithms?|dsa",
    "Distributed systems": r"distributed systems?|system design",
}


def _compile(pattern: str) -> re.Pattern:
    return re.compile(rf"(?<![\w.+#-])(?:{pattern})(?![\w+#])", re.I)


SKILLS = {name: _compile(pattern) for group in (*_GROUPS.values(), _SINGLE) for name, pattern in group.items()}
GROUP_OF = {name: group for group, members in _GROUPS.items() for name in members}

ACTIVITIES = {name: re.compile(pattern, re.I) for name, pattern in {
    "building data pipelines": r"\bpipelines?\b|\betl\b|\bingest",
    "analysing data": r"\banaly[sz](?:e|es|ing|is)\b.{0,60}\b(?:data|datasets?|patterns?|trends?|metrics)\b|\b(?:data|anomaly|log) analysis\b|\blarge datasets\b",
    "dashboards and reports": r"\bdashboards?\b|\breports?\b|\breporting\b|\bkpis?\b",
    "automating work": r"\bautomat\w+",
    "working with stakeholders": r"\bstakeholders?\b|\bcross-?functional|\bpartner(?:ing)? (?:closely )?with\b|\bbusiness teams?\b",
    "designing APIs and backend services": r"\bapis?\b|\bbackend\b|\bmicroservices?\b",
    "data quality checks": r"\bdata[\s-](?:quality|validation|integrity)\b|\breconcil\w+",
    "building AI features": r"\bllms?\b|\bgpt\b|\bprompt\w*|\bagentic\b|\bai (?:agents?|systems?|applications?|products?|features?|solutions?|workflow)",
    "fixing production issues": r"\bdebug\w*|\broot[\s-]cause|\btroubleshoot\w*|\bproduction (?:data|issues?|support|systems?)|\bincidents?\b",
    "improving performance": r"\blatency\b|\bthroughput\b|\boptimi[sz]\w+|\bscalab\w+",
    "testing": r"\btest(?:s|ing)?\b(?! hypothes)|\buat\b",
    "building ML models": r"\b(?:train|build|develop|deploy)\w*\b.{0,40}\b(?:ml|machine learning|predictive|statistical)?\s?models?\b|\bpredictive\b",
    "running experiments": r"\bexperiment(?:s|ation)\b|\ba/b\b",
    "user interfaces": r"\bfront-?end\b|\bui\b|\buser interfaces?\b",
    "infrastructure and reliability": r"\binfrastructure\b|\bsre\b|\bon-call\b|\breliability\b",
    "security work": r"\bsecurity (?:controls?|reviews?|architecture|engineering)\b|\bvulnerabilit\w+|\bthreats?\b",
}.items()}


def skills_in(text: str) -> set[str]:
    return {name for name, pattern in SKILLS.items() if pattern.search(text)}


def activities_in(text: str) -> set[str]:
    return {name for name, pattern in ACTIVITIES.items() if pattern.search(text)}
