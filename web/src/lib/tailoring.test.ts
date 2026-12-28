import { describe, expect, it } from "vitest";

import type { TailorProposal } from "@/lib/api/types";

import { applyAccepted, suggester } from "./tailoring";

const edit = (path: string, bullet_id: string | null, before: string, after: string) => ({
  path,
  bullet_id,
  before,
  after,
  reason: null,
});
const bullet = (id: string, before: string, after: string) => ({
  id,
  before,
  after,
  status: before === after ? ("unchanged" as const) : ("edited" as const),
  moved: false,
  from_index: 0,
  to_index: 0,
});

const proposal = {
  tailored_json: {
    basics: { name: "N", email: "n@example.com", summary: "New summary" },
    experience: [
      { id: "e", highlights: [{ id: "e.1", text: "New one" }, { id: "e.2", text: "New two" }] },
    ],
    projects: [{ id: "p", highlights: [{ id: "p.1", text: "Same" }] }],
  },
  edits: [
    edit("basics.summary", null, "Old summary", "New summary"),
    edit("experience.e.e.1", "e.1", "Old one", "New one"),
    edit("experience.e.e.2", "e.2", "Old two", "New two"),
  ],
  diff: {
    base: {},
    basics: [{ field: "summary", status: "edited", before: "Old summary", after: "New summary" }],
    profiles: [],
    entries: [
      {
        section: "experience",
        id: "e",
        status: "kept",
        items: [],
        bullets: [bullet("e.1", "Old one", "New one"), bullet("e.2", "Old two", "New two")],
      },
    ],
    stats: { bullets_unchanged: 0, bullets_edited: 2, bullets_moved: 0, bullets_removed: 0 },
  },
} as unknown as TailorProposal;
const all = proposal.edits.map((e) => e.path);

describe("applyAccepted", () => {
  it("keeps the proposal as it is when everything is accepted", () => {
    const { resume, diff } = applyAccepted(proposal, new Set(all));
    expect(resume).toBe(proposal.tailored_json);
    expect(diff).toBe(proposal.diff);
  });

  it("puts a refused bullet back in both the resume and the diff, and leaves the others", () => {
    const { resume, diff } = applyAccepted(proposal, new Set(all.filter((p) => !p.endsWith("e.1"))));
    expect(resume.experience?.[0].highlights?.map((b) => b.text)).toEqual(["Old one", "New two"]);
    expect(resume.basics.summary).toBe("New summary");
    expect(diff.entries[0].bullets.map((b) => [b.status, b.after])).toEqual([
      ["unchanged", "Old one"],
      ["edited", "New two"],
    ]);
    expect(diff.stats).toMatchObject({ bullets_unchanged: 1, bullets_edited: 1, header_changed: true });
  });

  it("puts a refused summary back", () => {
    const { resume, diff } = applyAccepted(proposal, new Set(all.slice(1)));
    expect(resume.basics.summary).toBe("Old summary");
    expect(diff.basics[0]).toMatchObject({ status: "unchanged", after: "Old summary" });
    expect(diff.stats).toMatchObject({ bullets_edited: 2, header_changed: false });
  });

  it("puts a refused volunteering bullet back", () => {
    const tutored = {
      ...proposal,
      tailored_json: {
        ...proposal.tailored_json,
        volunteering: [{ id: "v", highlights: [{ id: "v.1", text: "New tutoring" }] }],
      },
      edits: [...proposal.edits, edit("volunteering.v.v.1", "v.1", "Old tutoring", "New tutoring")],
    } as unknown as TailorProposal;
    const { resume } = applyAccepted(tutored, new Set(all));
    expect(resume.volunteering?.[0].highlights?.[0].text).toBe("Old tutoring");
    expect(resume.experience?.[0].highlights?.[0].text).toBe("New one");
  });

  it("never changes the proposal itself, so an edit can be accepted again", () => {
    const before = JSON.stringify(proposal);
    applyAccepted(proposal, new Set());
    expect(JSON.stringify(proposal)).toBe(before);
  });
});

describe("suggester", () => {
  const status = { ollama_model: "m", openai_model: "g", openai_host: "api.test", openai_key: null };

  it("is off until a model on this Mac runs or someone chooses one", () => {
    const untouched = { ...status, provider: "ollama" as const, chosen: false };
    expect(suggester({ ...untouched, ready: false })).toBe("keywords");
    expect(suggester({ ...untouched, ready: true })).toBe("ollama");
    expect(suggester({ ...untouched, chosen: true, ready: false })).toBe("ollama");
    expect(suggester({ ...status, provider: "openai", chosen: true, ready: false })).toBe("openai");
  });
});
