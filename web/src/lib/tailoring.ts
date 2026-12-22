import type { Resume, ResumeDiff, TailorProposal } from "@/lib/api/types";

type Bulleted = { highlights?: { id: string; text: string }[] };

/**
 * A proposal with every wording change you turned down put back to the master's sentence: the
 * resume to save, and its diff. The backend checks the result against its guardrails again.
 */
export function applyAccepted(
  proposal: TailorProposal,
  accepted: ReadonlySet<string>,
): { resume: Resume; diff: ResumeDiff } {
  const refused = proposal.edits.filter((e) => !accepted.has(e.path));
  const resume = proposal.tailored_json as Resume;
  if (refused.length === 0) return { resume, diff: proposal.diff };

  const summary = refused.find((e) => e.bullet_id === null)?.before;
  const original = new Map(refused.map((e) => [e.bullet_id, e.before]));
  const restore = <T extends Bulleted>(entries: T[] = []) =>
    entries.map((entry) => ({
      ...entry,
      highlights: entry.highlights?.map((b) => ({ ...b, text: original.get(b.id) ?? b.text })),
    }));

  const entries = proposal.diff.entries.map((entry) => ({
    ...entry,
    bullets: entry.bullets.map((b) =>
      original.has(b.id) ? { ...b, status: "unchanged" as const, after: b.before } : b,
    ),
  }));
  const kept = entries.filter((e) => e.status === "kept").flatMap((e) => e.bullets);
  const count = (status: string) => kept.filter((b) => b.status === status).length;
  return {
    resume: {
      ...resume,
      basics: { ...resume.basics, summary: summary ?? resume.basics.summary },
      experience: restore(resume.experience),
      projects: restore(resume.projects),
    },
    diff: {
      ...proposal.diff,
      basics: proposal.diff.basics.map((f) =>
        f.field === "summary" && summary ? { ...f, status: "unchanged" as const, after: f.before } : f,
      ),
      entries,
      stats: {
        ...proposal.diff.stats,
        bullets_unchanged: count("unchanged"),
        bullets_edited: count("edited"),
      },
    },
  };
}
