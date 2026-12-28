"""Link an email to the application it is about."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from app.models import ApplicationStatus, JobApplication
from app.services.email.classify import ASSESSMENT_DOMAINS, MailMessage, domain_matches_any

# Applicant-tracking systems send mail for many companies from their own domains.
ATS_DOMAINS = (
    "greenhouse.io",
    "greenhouse-mail.io",
    "lever.co",
    "hire.lever.co",
    "ashbyhq.com",
    "myworkday.com",
    "myworkdayjobs.com",
    "workday.com",
    "smartrecruiters.com",
    "icims.com",
    "jobvite.com",
    "bamboohr.com",
    "workablemail.com",
    "workable.com",
    "teamtailor.com",
    "recruitee.com",
    "rippling.com",
    "successfactors.com",
    "taleo.net",
    "breezy.hr",
)
_GENERIC = {
    "inc",
    "llc",
    "ltd",
    "gmbh",
    "corp",
    "co",
    "company",
    "the",
    "labs",
    "group",
    "technologies",
    "technology",
    "systems",
    "software",
    "ai",
    "io",
    "hq",
}


@dataclass(frozen=True)
class Match:
    application: JobApplication
    reason: str


# What companies add to their name to get a free domain: "acmehq.com", "acmejobs.com".
_DOMAIN_ENDINGS = _GENERIC | {
    "app",
    "career",
    "careers",
    "email",
    "global",
    "hiring",
    "jobs",
    "mail",
    "online",
    "people",
    "recruiting",
    "talent",
    "team",
    "tech",
    "us",
    "work",
}


def company_tokens(company: str) -> list[str]:
    """The words that tell a company apart. A name of only general words keeps all of them."""
    words = re.findall(r"[a-z0-9]+", company.lower())
    return [t for t in words if t not in _GENERIC] or words


def _second_level(domain: str) -> str:
    parts = domain.split(".")
    if len(parts) >= 3 and parts[-2] in {"co", "com", "org", "net", "ac"}:
        return parts[-3]
    return parts[-2] if len(parts) >= 2 else domain


def _is_name_with_ending(label: str, compact: str) -> bool:
    """ "metahq" and "meta-careers" are Meta's, "metabase" is another company's."""
    ending = label.removeprefix(compact)
    return ending != label and ending.strip("-") in _DOMAIN_ENDINGS


def _domain_matches(domain: str, company: str) -> bool:
    tokens = company_tokens(company)
    if not tokens:
        return False
    label = _second_level(domain)
    compact = "".join(tokens)
    return (
        label == compact
        or (label == tokens[0] and len(tokens[0]) >= 4)
        or (len(compact) >= 4 and _is_name_with_ending(label, compact))
    )


def _named_in(text: str, company: str) -> bool:
    tokens = company_tokens(company)
    if not tokens:
        return False
    pattern = r"\b" + r"[\s\-&,.]*".join(map(re.escape, tokens)) + r"\b"
    return re.search(pattern, text, re.IGNORECASE) is not None


_CLOSED = {ApplicationStatus.REJECTED}


def _role_score(role: str, text: str) -> int:
    # Include short meaningful tech/level tokens (iOS, ML, SRE, L5, II) with word boundaries.
    tokens = [w for w in re.findall(r"[a-z0-9]+", role.lower()) if len(w) >= 2]
    return sum(1 for w in tokens if re.search(rf"\b{re.escape(w)}\b", text, re.IGNORECASE))


def match_application(msg: MailMessage, applications: Sequence[JobApplication]) -> Match | None:
    platform_domains = ATS_DOMAINS + ASSESSMENT_DOMAINS
    via_platform = domain_matches_any(msg.domain, platform_domains)
    reply_domain = msg.reply_to_domain
    reply_is_company = bool(reply_domain and not domain_matches_any(reply_domain, platform_domains))
    body = msg.body[:20_000]
    text = f"{msg.display_name}\n{msg.subject}\n{body}"

    # Weight matches by header signal strength so "meet.google.com" in an ATS email body never
    # outranks "Acme Recruiting" in the sender display name or subject.
    candidates: list[tuple[int, JobApplication, str]] = []
    for app in applications:
        if not via_platform and _domain_matches(msg.domain, app.company):
            candidates.append((5, app, f"sent from {msg.domain}"))
            continue
        if reply_is_company and _domain_matches(reply_domain, app.company):
            candidates.append((4, app, f"reply-to {reply_domain}"))
            continue
        if via_platform:
            if _named_in(msg.display_name, app.company):
                candidates.append((3, app, f"names {app.company}, sent via {msg.domain}"))
            elif _named_in(msg.subject, app.company):
                candidates.append((2, app, f"names {app.company} in subject, via {msg.domain}"))
            elif _named_in(body, app.company):
                candidates.append((1, app, f"names {app.company}, sent via {msg.domain}"))
    if not candidates:
        return None
    if len(candidates) > 1:

        def rank(item: tuple[int, JobApplication, str]) -> tuple[int, int, int, float]:
            strength, app, _ = item
            return (
                strength,
                _role_score(app.role, text),
                int(app.status not in _CLOSED),
                app.updated_at.timestamp(),
            )

        candidates.sort(key=rank, reverse=True)
    _, app, reason = candidates[0]
    return Match(app, reason)
