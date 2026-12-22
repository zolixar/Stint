from __future__ import annotations

import copy
from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas.resume import ResumeDocument


def test_seed_is_valid(seed_resume: ResumeDocument) -> None:
    assert seed_resume.basics.name == "Jordan Rivera"
    bullet_ids = [b.id for _, b in seed_resume.iter_bullets()]
    assert len(bullet_ids) == 10
    assert len(set(seed_resume.all_ids())) == len(list(seed_resume.all_ids()))


def test_bullets_iterate_in_document_order(seed_resume: ResumeDocument) -> None:
    parents = [parent for parent, _ in seed_resume.iter_bullets()]
    assert parents[0] == "exp.ledgerline"
    assert parents[-1] == "proj.quarry"


def test_duplicate_ids_rejected(seed_json: dict[str, Any]) -> None:
    bad = copy.deepcopy(seed_json)
    bad["experience"][1]["highlights"][0]["id"] = "exp.ledgerline.1"
    with pytest.raises(ValidationError, match="duplicate ids"):
        ResumeDocument.model_validate(bad)


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("basics", "email"), "not-an-email"),
        (("experience", 0, "start_date"), "March 2023"),
        (("experience", 0, "highlights", 0, "id"), "Has Spaces"),
        (("experience", 0, "highlights", 0, "text"), "   "),
        (("basics", "url"), "javascript:alert(1)"),
    ],
)
def test_invalid_values_rejected(
    seed_json: dict[str, Any], path: tuple[Any, ...], value: str
) -> None:
    bad = copy.deepcopy(seed_json)
    target = bad
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        ResumeDocument.model_validate(bad)


def test_unknown_fields_rejected(seed_json: dict[str, Any]) -> None:
    bad = copy.deepcopy(seed_json)
    bad["basics"]["ats_score"] = 99
    with pytest.raises(ValidationError, match="Extra inputs"):
        ResumeDocument.model_validate(bad)


def test_volunteering_is_optional_and_its_ids_are_checked(
    volunteer_json: dict[str, Any], seed_resume: ResumeDocument
) -> None:
    assert seed_resume.volunteering == []  # resumes saved before the section still load
    parents = [p for p, _ in ResumeDocument.model_validate(volunteer_json).iter_bullets()]
    assert parents[-1] == "vol.library"  # printed after projects
    volunteer_json["volunteering"][0]["id"] = "edu.utexas"
    with pytest.raises(ValidationError, match="duplicate ids"):
        ResumeDocument.model_validate(volunteer_json)
