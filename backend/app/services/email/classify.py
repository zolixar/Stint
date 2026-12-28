"""Classify a recruiting email by explicit phrase rules. No model, and every result says
which phrase decided it, so a wrong call is easy to see and to fix here."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime

from app.models import ApplicationStatus


@dataclass(frozen=True)
class MailMessage:
    provider_message_id: str
    sender: str  # "Name <address>" or a bare address
    subject: str
    body: str
    received_at: datetime
    reply_to: str = ""

    @property
    def address(self) -> str:
        match = re.search(r"<([^>]+)>", self.sender)
        return (match.group(1) if match else self.sender).strip().lower()

    @property
    def display_name(self) -> str:
        return self.sender.split("<", 1)[0].strip().strip('"') if "<" in self.sender else ""

    @property
    def domain(self) -> str:
        return self.address.rsplit("@", 1)[-1] if "@" in self.address else ""

    @property
    def reply_to_domain(self) -> str:
        if not self.reply_to:
            return ""
        match = re.search(r"<([^>]+)>", self.reply_to)
        addr = (match.group(1) if match else self.reply_to).strip().lower()
        return addr.rsplit("@", 1)[-1] if "@" in addr else ""


def domain_matches_any(domain: str, suffixes: tuple[str, ...]) -> bool:
    """Dot-bounded domain suffix check so 'clever.co' never matches 'lever.co'."""
    d = domain.strip().lower().rstrip(".")
    return any(d == s or d.endswith(f".{s}") for s in suffixes)


@dataclass(frozen=True)
class Classification:
    status: ApplicationStatus
    rule: str
    evidence: str


_I = re.IGNORECASE
# Checked in this order: the first match wins.
# Rejections come before offers so "unable to extend an offer letter" never classifies as Offer,
# and before confirmations because rejections usually also thank you for applying.
RULES: list[tuple[ApplicationStatus, str, re.Pattern[str]]] = [
    (
        ApplicationStatus.REJECTED,
        "rejection",
        re.compile(
            # "Unfortunately" alone decides nothing: interviews are rescheduled with it too.
            r"unfortunately\b[^.!?]{0,160}?\b(?:"
            r"not (?:be )?(?:moving|proceeding|advancing|progressing|going) forward|"
            r"(?:not|won't|unable to|cannot|can't) (?:be able to )?"
            r"(?:move forward|proceed with your|advance your|continue with your (?:app|cand))|"
            r"(?:not|won't be|unable) (?:able )?to (?:offer|extend|make) (?:you|an offer)|"
            r"not (?:been |be )?(?:selected|successful|shortlisted)|unsuccessful|"
            r"decided (?:not to|to (?:go|move|proceed|pursue)\b[^.!?]{0,20} "
            r"(?:a different|another|other)\b)|other (?:candidates|applicants)|"
            r"(?:position|role|job|opening|vacancy)\b[^.!?]{0,60}\b"
            r"(?:filled|closed|cancell?ed|on hold|no longer (?:available|open)))|"
            r"(?:not|won't|will not) be (?:moving|proceeding) forward|"
            r"unable to (?:extend|make) (?:an |you an )?offer|"
            r"decided (?:not to (?:move|proceed)|to (?:move forward|proceed|pursue|go) with other)|"
            r"(?:move|moving|proceed) forward with other candidates|"
            r"regret to inform|not been selected|were not selected|"
            r"position has (?:been|now been) filled|"
            r"no longer (?:being )?consider(?:ed|ing) (?:you|your)",
            _I,
        ),
    ),
    (
        ApplicationStatus.OFFER,
        "offer",
        re.compile(
            r"pleased to (?:extend|offer) you|"
            r"we(?:'d| would) (?:like|love) to (?:extend|offer) you|"
            r"(?:attached|enclosed|formal|your|official) offer letter|\bverbal offer\b|"
            r"congratulations[^.]{0,60}\boffer\b",
            _I,
        ),
    ),
    (
        ApplicationStatus.INTERVIEW,
        "interview",
        re.compile(
            r"\binterview(?:s|ing)?\b[^.\n]{0,80}\b(?:schedul|invit|availab|confirm|book|calendar|"
            r"time slot|next step)|(?:schedul|book|set up|invit)\w*\b[^.\n]{0,60}\b(?:interview|"
            r"phone screen|call|chat with|(?:virtual )?on-?site)|\bphone screen\b|"
            r"\b(?:virtual )?on-?site (?:interview|loop|round|day|visit)\b|\bsuper ?day\b|"
            r"\btechnical interview\b",
            _I,
        ),
    ),
    (
        ApplicationStatus.OA,
        "assessment",
        re.compile(
            r"online assessment|coding (?:challenge|assessment|test|exercise)|"
            r"technical (?:assessment|challenge)|take-?home (?:assignment|exercise|test|project)|"
            r"\b(?:hackerrank|codesignal|codility|coderpad|karat|testgorilla|hirevue)\b",
            _I,
        ),
    ),
    (
        ApplicationStatus.APPLIED,
        "confirmation",
        re.compile(
            r"thank(?:s| you) for (?:applying|your application|submitting your application)|"
            r"(?:we(?:'ve| have)|your application has been) received (?:your )?application|"
            r"application (?:was |has been )?(?:received|submitted)|"
            r"we(?:'ve| have) received your (?:application|resume|interest)|"
            # Reminders to finish an application also say "your application to".
            r"your application (?:to|for|at|with) [^.!?\n]{1,120}? (?:was|has been) "
            r"(?:successfully )?(?:sent|received|submitted)",
            _I,
        ),
    ),
]

ASSESSMENT_DOMAINS = (
    "hackerrank.com",
    "codesignal.com",
    "codility.com",
    "coderpad.io",
    "karat.io",
    "karat.com",
    "testgorilla.com",
    "hirevue.com",
)


def classify(msg: MailMessage) -> Classification | None:
    text = f"{msg.subject}\n{msg.body[:20_000]}"
    for status, rule, pattern in RULES:
        if match := pattern.search(text):
            return Classification(status, rule, match.group(0).strip()[:120])
    if domain_matches_any(msg.domain, ASSESSMENT_DOMAINS):
        return Classification(ApplicationStatus.OA, "assessment", f"sent by {msg.domain}")
    return None
