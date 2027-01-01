import type { components } from "./schema";

type S = components["schemas"];

export type Application = S["ApplicationRead"];
export type ApplicationStatus = S["ApplicationStatus"];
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
export type Snapshot = S["SnapshotRead"];
export type TailorProposal = S["TailorProposal"];
export type TailoringStatus = S["TailoringStatus"];
export type Listing = S["ListingRead"];
export type ImportedResume = S["ImportedResume"];
export type MasterSummary = S["MasterResumeSummary"];
export type Requirement = S["RequirementRead"];
export type EmailAccount = S["AccountRead"];
export type EmailEvent = S["EmailEventRead"];
export type GitHubMatches = S["GitHubMatchesRead"];
export type Analytics = S["AnalyticsRead"];
export type Funnel = S["FunnelRead"];
export type SentApplication = S["SentRead"];
export type Pairing = S["PairingRead"];
export type Brief = S["BriefRead"];
export type Workspace = S["WorkspaceRead"];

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

/** For the dots and bars of a stage. Its name is always written next to them. */
export const STAGE_COLOR: Record<ApplicationStatus, string> = {
  Saved: "var(--stage-saved)",
  Applied: "var(--stage-applied)",
  OA: "var(--stage-assessment)",
  Interview: "var(--stage-interview)",
  Offer: "var(--stage-offer)",
  Rejected: "var(--stage-rejected)",
  Ghosted: "var(--stage-ghosted)",
};

export function groupByStatus(applications: Application[]): Map<ApplicationStatus, Application[]> {
  const groups = new Map<ApplicationStatus, Application[]>(STATUSES.map((s) => [s, []]));
  for (const a of applications) groups.get(a.status)?.push(a);
  return groups;
}
