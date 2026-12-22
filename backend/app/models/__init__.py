"""SQLModel table definitions. Importing this package registers every table on the metadata."""

from app.models.base import utcnow
from app.models.email_event import EmailEvent, EmailProvider
from app.models.job_application import STAGE_RANK, ApplicationStatus, JobApplication
from app.models.job_snapshot import JobSnapshot, ListingState
from app.models.library_file import LibraryFile
from app.models.master_resume import MasterResume
from app.models.mobile_device import MobileDevice
from app.models.resume_version import ResumeVersion
from app.models.status_event import StatusEvent, StatusSource

__all__ = [
    "STAGE_RANK",
    "ApplicationStatus",
    "EmailEvent",
    "EmailProvider",
    "JobApplication",
    "JobSnapshot",
    "LibraryFile",
    "ListingState",
    "MasterResume",
    "MobileDevice",
    "ResumeVersion",
    "StatusEvent",
    "StatusSource",
    "utcnow",
]
