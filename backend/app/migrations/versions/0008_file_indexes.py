"""index files by content and record each one once

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-28 22:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Two copies of Stint could record the same file twice. The first row is the one to keep.
    op.execute(
        "DELETE FROM library_file WHERE id NOT IN "
        "(SELECT MIN(id) FROM library_file GROUP BY source_path, sha256)"
    )
    with op.batch_alter_table("library_file", schema=None) as batch_op:
        batch_op.create_unique_constraint("uq_library_file_source_sha", ["source_path", "sha256"])
        batch_op.create_index(
            batch_op.f("ix_library_file_resume_version_id"), ["resume_version_id"], unique=False
        )
    with op.batch_alter_table("resume_version", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_resume_version_pdf_sha256"), ["pdf_sha256"], unique=False
        )


def downgrade() -> None:
    with op.batch_alter_table("resume_version", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_resume_version_pdf_sha256"))
    with op.batch_alter_table("library_file", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_library_file_resume_version_id"))
        batch_op.drop_constraint("uq_library_file_source_sha", type_="unique")
