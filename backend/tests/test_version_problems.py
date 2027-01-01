"""How many problems a version's list entry counts: each one once, whoever reported it."""

from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.models import ResumeVersion
from tests.conftest import requires_typst


@requires_typst
def test_a_problem_two_programs_report_counts_once(client: TestClient) -> None:
    assert client.post("/api/system/sample").status_code < 300
    with Session(client.app.state.engine) as session:  # type: ignore[attr-defined]
        version = session.exec(select(ResumeVersion)).first()
        assert version is not None and version.id is not None
        path = f"/api/resumes/versions/{version.id}"

        def flag(severity: str, code: str, engine: str) -> dict[str, object]:
            return {"severity": severity, "code": code, "message": code, "engines": [engine]}

        version.ats_score_json = {
            "flags": [
                flag("error", "bullets_missing", "pypdf"),
                flag("error", "bullets_missing", "pdfplumber"),
                flag("warning", "glyphs", "pypdf"),
                flag("info", "keywords_missing", "pypdf"),
            ]
        }
        session.add(version)
        session.commit()
        assert client.get(path).json()["ats_problems"] == 2

        version.ats_score_json = None
        session.add(version)
        session.commit()
        assert client.get(path).json()["ats_problems"] is None  # not checked isn't the same as fine
