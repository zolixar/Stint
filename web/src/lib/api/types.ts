import type { components } from "./schema";

type S = components["schemas"];

export type Application = S["ApplicationRead"];
export type ApplicationStatus = S["ApplicationStatus"];
export type MasterSummary = S["MasterResumeSummary"];
export type Master = S["MasterResumeRead"];
export type Resume = S["ResumeDocument"];
export type Version = S["VersionRead"];
export type ResumeDiff = S["ResumeDiff"];
export type EntryDiff = S["EntryDiff"];
export type BulletDiff = S["BulletDiff"];
export type ItemDiff = S["ItemDiff"];
export type FieldDiff = S["FieldDiff"];
export type DiffStats = S["DiffStats"];
export type ATSReport = S["ATSReport"];
export type EngineResult = S["EngineResult"];
export type Flag = S["Flag"];
export type ToolStatus = S["ToolStatusRead"];
export type Ghost = S["GhostRead"];
export type Snapshot = S["SnapshotRead"];
export type TailorProposal = S["TailorProposal"];
export type TailoringStatus = S["TailoringStatus"];
export type ProposedEdit = S["ProposedEdit"];
export type RejectedChange = S["RejectedChange"];
export type Brief = S["BriefRead"];
export type Requirement = S["RequirementRead"];
export type EmailAccount = S["AccountRead"];
export type EmailEvent = S["EmailEventRead"];
export type SyncReport = S["SyncReportRead"];
export type GitHubMatches = S["GitHubMatchesRead"];
export type Analytics = S["AnalyticsRead"];
export type Funnel = S["FunnelRead"];
export type SentApplication = S["SentRead"];
export type LibraryFile = S["LibraryFileRead"];
export type LibraryStatus = S["LibraryStatus"];
export type PhoneAccess = S["MobileStatus"];
export type Pairing = S["PairingRead"];

export const STATUSES: ApplicationStatus[] = [
  "Saved",
  "Applied",
  "OA",
  "Interview",
  "Offer",
  "Rejected",
  "Ghosted",
];

export const CLOSED_STATUSES: ReadonlySet<ApplicationStatus> = new Set(["Rejected", "Ghosted"]);

export const STATUS_LABEL: Record<ApplicationStatus, string> = {
  Saved: "Saved",
  Applied: "Applied",
  OA: "Online assessment",
  Interview: "Interviewing",
  Offer: "Offer",
  Rejected: "Rejected",
  Ghosted: "No reply",
};
