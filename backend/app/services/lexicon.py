"""A small, curated technical vocabulary for deterministic JD keyword extraction.

JD keywords = (terms below) ∪ (skills/keywords in the candidate's verified resume) that
literally occur in the job description. Extend this list; never replace it with an LLM.
"""

from __future__ import annotations

TECH_TERMS: frozenset[str] = frozenset(
    {
        # languages
        # (bare "Go", "C" and "R" are left out on purpose: too many false positives in prose)
        "Python",
        "TypeScript",
        "JavaScript",
        "Golang",
        "Rust",
        "Java",
        "Kotlin",
        "Swift",
        "C++",
        "C#",
        "Ruby",
        "PHP",
        "Scala",
        "Elixir",
        "Haskell",
        "SQL",
        "Bash",
        "Objective-C",
        "Dart",
        "Lua",
        "Zig",
        "OCaml",
        # web / frontend
        "React",
        "Next.js",
        "Vue",
        "Nuxt",
        "Svelte",
        "Angular",
        "HTML",
        "CSS",
        "Tailwind",
        "Redux",
        "GraphQL",
        "REST",
        "gRPC",
        "WebSocket",
        "WebSockets",
        "Node.js",
        "Deno",
        "Bun",
        "Express",
        "Vite",
        "Webpack",
        "SwiftUI",
        "React Native",
        "Flutter",
        "Electron",
        "Tauri",
        # backend / frameworks
        "FastAPI",
        "Django",
        "Flask",
        "Rails",
        "Spring",
        "Spring Boot",
        ".NET",
        "ASP.NET",
        "Laravel",
        "Phoenix",
        "SQLAlchemy",
        "Pydantic",
        "Celery",
        # data
        "PostgreSQL",
        "Postgres",
        "MySQL",
        "SQLite",
        "MongoDB",
        "Redis",
        "Cassandra",
        "DynamoDB",
        "Elasticsearch",
        "OpenSearch",
        "ClickHouse",
        "Snowflake",
        "BigQuery",
        "Redshift",
        "Kafka",
        "RabbitMQ",
        "Spark",
        "Airflow",
        "dbt",
        "Pandas",
        "NumPy",
        "Flink",
        "Hadoop",
        "ETL",
        "data pipelines",
        "data modeling",
        # ml
        "PyTorch",
        "TensorFlow",
        "JAX",
        "scikit-learn",
        "machine learning",
        "deep learning",
        "NLP",
        "computer vision",
        "LLM",
        "LLMs",
        "RAG",
        "embeddings",
        "MLOps",
        "Hugging Face",
        # infra / cloud
        "AWS",
        "GCP",
        "Azure",
        "Kubernetes",
        "Docker",
        "Terraform",
        "Pulumi",
        "Ansible",
        "Helm",
        "Linux",
        "Nginx",
        "Lambda",
        "EC2",
        "S3",
        "CloudFormation",
        "serverless",
        "CI/CD",
        "GitHub Actions",
        "Jenkins",
        "GitLab CI",
        "Prometheus",
        "Grafana",
        "OpenTelemetry",
        "Datadog",
        "observability",
        "microservices",
        "distributed systems",
        "event-driven",
        "message queues",
        "load balancing",
        "caching",
        "CDN",
        # practices
        "unit testing",
        "integration testing",
        "TDD",
        "code review",
        "Agile",
        "Scrum",
        "system design",
        "API design",
        "security",
        "OAuth",
        "authentication",
        "performance",
        "accessibility",
        "Git",
        "monorepo",
        "on-call",
        "SRE",
        "incident response",
        "concurrency",
        "multithreading",
        "embedded",
        "networking",
        "TCP/IP",
        "compilers",
    }
)

# Terms that collide with common English words (or 1-2 character identifiers) when matched
# case-insensitively. Everything else in TECH_TERMS (MySQL, gRPC, OAuth, AWS, SQL, CI/CD…)
# matches case-insensitively so lowercase job descriptions, tags and repo names still match.
CASE_SENSITIVE_TERMS: frozenset[str] = frozenset(
    {
        "REST",
        "RAG",
        "Go",
        "C",
        "R",
        "S3",
        "AI",
        "CI",
        "ML",
        "QA",
        "UI",
        "UX",
        "OS",
        "DB",
        "IO",
        "VM",
        "IP",
        "ID",
        "PR",
        "PM",
        "BI",
        "VR",
        "AR",
        "XR",
    }
)


# Different spellings of one thing. The first is the one to show when a job uses several. Only
# true equivalents belong here: "Postgres" is PostgreSQL, but "SQL" isn't.
SPELLINGS: tuple[tuple[str, ...], ...] = (
    ("PostgreSQL", "Postgres"),
    ("Go", "Golang"),
    ("WebSockets", "WebSocket"),
    ("LLMs", "LLM"),
    ("Kubernetes", "K8s"),
    ("Node.js", "NodeJS"),
    ("Next.js", "NextJS"),
    ("Vue", "Vue.js", "VueJS"),
    ("React", "React.js", "ReactJS"),
    ("CI/CD", "CICD"),
    ("REST", "RESTful"),
    ("scikit-learn", "sklearn"),
    ("Elasticsearch", "Elastic Search"),
    ("Spring Boot", "SpringBoot"),
    ("AWS", "Amazon Web Services"),
    ("GCP", "Google Cloud Platform", "Google Cloud"),
    ("NLP", "natural language processing"),
    ("machine learning", "ML"),
    ("microservices", "microservice"),
    ("Hugging Face", "HuggingFace"),
)
_GROUP_OF = {name.lower(): group for group in SPELLINGS for name in group}


def spellings(term: str) -> tuple[str, ...]:
    """Every way to write ``term``, itself included."""
    group = _GROUP_OF.get(term.lower())
    return tuple(dict.fromkeys((term, *group))) if group else (term,)


def canonical(term: str) -> str:
    """One name, in lower case, for all spellings of a term."""
    group = _GROUP_OF.get(term.lower())
    return (group[0] if group else term).lower()


def normalize_tag(tag: str) -> str:
    """Turn slug-style bullet tags ('api-design', 'ci-cd') into prose-matchable text."""
    return tag.replace("_", " ").replace("-", " ")


# Phrases a tailored bullet may not *introduce*. If the master already says it, it stays;
# tailoring just can't add corporate filler the candidate never wrote.
BUZZWORDS: frozenset[str] = frozenset(
    {
        "spearheaded",
        "spearheading",
        "leveraged",
        "leveraging",
        "synergy",
        "synergies",
        "synergized",
        "championed",
        "visionary",
        "results-driven",
        "results-oriented",
        "dynamic",
        "passionate",
        "rockstar",
        "ninja",
        "guru",
        "cutting-edge",
        "best-in-class",
        "world-class",
        "game-changing",
        "game-changer",
        "thought leader",
        "thought leadership",
        "go-getter",
        "self-starter",
        "detail-oriented",
        "team player",
        "utilized",
        "utilize",
        "revolutionized",
        "transformative",
        "innovative",
        "seamlessly",
        "robust",
        "paradigm",
        "holistic",
        "proactively",
        "value-add",
        "move the needle",
        "deep dive",
        "end-to-end ownership",
    }
)
