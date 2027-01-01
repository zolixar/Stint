import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ENDED,
  blankBullet,
  blankDraft,
  blankLink,
  blankProject,
  blankRole,
  blankSchool,
  blankSkills,
  problems,
  profileOf,
  putBack,
  toDraft,
  toResume,
  type Draft,
} from "./resume-draft";

const seed = JSON.parse(
  readFileSync(new URL("../../../backend/seed/seed_resume.json", import.meta.url), "utf8"),
);

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function complete(): Draft {
  return { ...blankDraft(), name: "Nadia Okafor", email: "nadia@example.com" };
}

describe("a resume that was saved before", () => {
  it("comes back exactly, ids and tags included", () => {
    const again = toResume(toDraft(seed));
    expect(problems(toDraft(seed)).size).toBe(0);
    expect(again.basics).toEqual(seed.basics);
    expect(again.skills).toEqual(seed.skills);
    expect(again.education).toEqual(seed.education);
    expect(again.experience?.map((e) => [e.id, e.company, e.highlights])).toEqual(
      seed.experience.map((e: { id: string; company: string; highlights: unknown }) => [
        e.id,
        e.company,
        e.highlights,
      ]),
    );
    expect(again.projects?.map((p) => p.highlights)).toEqual(
      seed.projects.map((p: { highlights: unknown }) => p.highlights),
    );
  });

  it("keeps a line's id when it is edited or moved, and never reuses one", () => {
    const draft = toDraft(seed);
    const [job] = draft.experience;
    const [first, second, ...rest] = job.bullets;
    job.bullets = [second, { ...first, text: "Reworded." }, ...rest, { ...blankBullet(), text: "New line." }];
    const saved = toResume(draft).experience![0].highlights!;
    expect(saved.map((b) => b.id)).toEqual([
      "exp.ledgerline.2",
      "exp.ledgerline.1",
      "exp.ledgerline.3",
      "exp.ledgerline.4",
      "exp.ledgerline.5",
    ]);
    expect(saved[1]).toMatchObject({ text: "Reworded.", tags: first.tags });
  });
});

describe("a resume typed in", () => {
  it("is only missing a name and an email when nothing is filled in", () => {
    expect([...problems(blankDraft())]).toEqual([
      ["name", "Add your name."],
      ["email", "Add your email address."],
    ]);
  });

  it("leaves out rows that were never touched", () => {
    const saved = toResume(complete());
    expect(saved).toMatchObject({ experience: [], projects: [], education: [], volunteering: [], skills: [] });
    expect(saved.basics).toEqual({
      name: "Nadia Okafor",
      label: null,
      email: "nadia@example.com",
      phone: null,
      location: null,
      url: null,
      summary: null,
      profiles: [],
    });
  });

  it("asks for the rest of a row once it is started", () => {
    const job = { ...blankRole(), position: "Engineer" };
    const skills = { ...blankSkills(), name: "Languages", keywords: " , " };
    const found = problems({ ...complete(), experience: [job], skills: [skills] });
    expect(Object.fromEntries(found)).toEqual({
      [`${job.key}.organization`]: "Add the company.",
      [`${job.key}.start`]: "Add when it started.",
      [`${skills.key}.keywords`]: "List at least one skill.",
    });
  });

  it("gives new rows valid ids that never clash", () => {
    const at = (organization: string) => ({
      ...blankRole(),
      organization,
      position: "Engineer",
      start: "2021-05",
      bullets: [{ ...blankBullet(), text: "Did a thing." }],
    });
    const long = "A".repeat(90);
    const saved = toResume({ ...complete(), experience: [at("Café Zürich"), at("Café Zürich"), at("東京"), at(long)] });
    const ids = saved.experience!.flatMap((e) => [e.id, ...e.highlights!.map((b) => b.id)]);
    expect(ids.slice(0, 6)).toEqual([
      "exp.cafe-zurich",
      "exp.cafe-zurich.1",
      "exp.cafe-zurich-2",
      "exp.cafe-zurich-2.1",
      "exp.item",
      "exp.item.1",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(ID);
  });

  it("checks dates without being strict about months", () => {
    const at = (start: string, end: string) => {
      const job = { ...blankRole(), position: "Engineer", organization: "Acme", start, end };
      return [...problems({ ...complete(), experience: [job] }).values()];
    };
    expect(at("2020-06", "2020")).toEqual([]);
    expect(at("2020", "")).toEqual([]);
    expect(at("2020-06", "2020-05")).toEqual(["The end is before the start."]);
    expect(at("-06", "")).toEqual(["Add the year, such as 2021."]);
    expect(at("2020-06", "20")).toEqual(["Add the year, such as 2023."]);
  });

  it("needs an end once you say something is over, and forgets it with the start", () => {
    const at = (start: string) => {
      const project = { ...blankProject(), name: "tidepool", start, end: ENDED };
      return [...problems({ ...complete(), projects: [project] }).values()];
    };
    expect(at("2021")).toEqual(["Add when it ended."]);
    expect(at("")).toEqual([]);
    // Unticking "I still work here" doesn't make an empty row one to fill in.
    const rows = {
      experience: [{ ...blankRole(), end: ENDED }],
      projects: [{ ...blankProject(), end: ENDED }],
      education: [{ ...blankSchool(), end: ENDED }],
      volunteering: [{ ...blankRole(), end: ENDED }],
    };
    expect(problems({ ...complete(), ...rows }).size).toBe(0);
    expect(toResume({ ...complete(), ...rows })).toMatchObject({
      experience: [],
      projects: [],
      education: [],
      volunteering: [],
    });
    // A project or school with optional dates never emits the internal ENDED sentinel.
    const optional = toResume({
      ...complete(),
      projects: [{ ...blankProject(), name: "tidepool", start: "", end: ENDED }],
      education: [{ ...blankSchool(), institution: "MIT", degree: "B.S.", field: "CS", start: "", end: ENDED }],
    });
    expect(optional.projects?.[0]?.end_date).toBeNull();
    expect(optional.education?.[0]?.end_date).toBeNull();
  });

  it("checks everything the backend would refuse", () => {
    const long = "x".repeat(501);
    const job = { ...blankRole(), position: long, organization: "A", start: "2020", url: "not a link" };
    const school = { ...blankSchool(), institution: "S", degree: "B.S.", field: "CS", courses: `OS, ${long}` };
    const draft = { ...complete(), label: long, experience: [job], education: [school] };
    expect(Object.fromEntries(problems(draft, " "))).toEqual({
      label: "Shorten this by 1 character.",
      [`${job.key}.position`]: "Shorten this by 1 character.",
      [`${job.key}.url`]: "This isn't a web address.",
      [`${school.key}.courses`]: "Shorten this by 1 character.",
      title: "Give this resume a name.",
    });
    expect(problems({ ...complete(), label: "🙂".repeat(500) }, "Mine").size).toBe(0);
  });

  it("keeps volunteering, its links and its bullets", () => {
    const role = {
      ...blankRole(),
      position: "Tutor",
      organization: "City Library",
      url: "library.example",
      start: "2019-09",
      bullets: [{ ...blankBullet(), text: "Taught a weekly class." }],
    };
    const saved = toResume({ ...complete(), volunteering: [role] }).volunteering;
    expect(saved).toEqual([
      {
        id: "vol.city-library",
        position: "Tutor",
        organization: "City Library",
        location: null,
        url: "https://library.example",
        start_date: "2019-09",
        end_date: null,
        highlights: [{ id: "vol.city-library.1", text: "Taught a weekly class.", tags: [] }],
      },
    ]);
    expect(toResume(toDraft({ basics: {}, volunteering: saved })).volunteering).toEqual(saved);
  });

  it("accepts links without https and rejects text that is no link", () => {
    const link = { ...blankLink(), url: "github.com/nadia" };
    const project = { ...blankProject(), name: "tidepool", url: "not a link" };
    const draft = { ...complete(), url: "nadia.dev", links: [link, blankLink()], projects: [project] };
    expect([...problems(draft).keys()]).toEqual([`${project.key}.url`]);
    expect(toResume(draft).basics).toMatchObject({
      url: "https://nadia.dev",
      profiles: [{ network: "GitHub", username: "nadia", url: "https://github.com/nadia" }],
    });
  });

  it("says how much too long a line is", () => {
    const bullet = { ...blankBullet(), text: "x".repeat(512) };
    const job = { ...blankRole(), position: "E", organization: "A", start: "2020", bullets: [bullet] };
    expect(problems({ ...complete(), experience: [job] }).get(bullet.key)).toBe(
      "Shorten this by 12 characters.",
    );
    expect(problems({ ...complete(), summary: "x".repeat(1000) }).size).toBe(0);
  });
});

describe("profileOf", () => {
  it.each([
    ["https://www.linkedin.com/in/jordan-rivera/", "LinkedIn", "jordan-rivera"],
    ["medium.com/@jo", "Medium", "jo"],
    ["https://jo.gitlab.com", "GitLab", "jo.gitlab.com"],
    ["https://blog.example.org/about", "blog.example.org", "about"],
    ["https://example.com/100%", "example.com", "100%"],
    ["https://example.com/caf%C3%A9", "example.com", "café"],
    ["https://x.com/@", "X", "x.com"],
    ["https://x.com/%20", "X", "x.com"],
  ])("reads %s", (url, network, username) => {
    expect(profileOf(url)).toMatchObject({ network, username });
  });
});

describe("an import that is missing things", () => {
  it("opens with the gaps empty and points at each one", () => {
    const draft = toDraft({
      basics: { name: "Jo", email: "" },
      experience: [{ id: "exp.acme", company: "Acme", position: "", start_date: "", highlights: [{ id: "exp.acme.1", text: "Built it." }] }],
      skills: "nonsense",
    });
    const [job] = draft.experience;
    expect([...problems(draft).keys()]).toEqual(["email", `${job.key}.position`, `${job.key}.start`]);
    expect(draft.skills).toEqual([]);
    expect(job.bullets[0]).toMatchObject({ id: "exp.acme.1", text: "Built it.", tags: [] });
  });

  it("copes with something that isn't a resume at all", () => {
    for (const junk of [null, 3, "x", [], {}]) expect(toDraft(junk).name).toBe("");
  });
});

describe("putting back what was taken out", () => {
  it("brings back only that row, where it was, and keeps later edits", () => {
    const before = toDraft(seed);
    const [first, second] = before.experience;
    const now = {
      ...before,
      email: "new@example.com",
      experience: [{ ...second, position: "Staff Engineer" }],
    };
    const again = putBack(before, now);
    expect(again.email).toBe("new@example.com");
    expect(again.experience.map((r) => r.key)).toEqual([first.key, second.key]);
    expect(again.experience[1].position).toBe("Staff Engineer");
  });

  it("brings back a bullet under the one that was above it", () => {
    const before = toDraft(seed);
    const [first, ...rest] = before.experience;
    const [a, b, c, ...more] = first.bullets;
    const edited = { ...a, text: "Edited since" };
    const now = { ...before, experience: [{ ...first, bullets: [c, edited, ...more] }, ...rest] };
    const bullets = putBack(before, now).experience[0].bullets;
    expect(bullets.map((x) => x.key)).toEqual([c.key, a.key, b.key, ...more.map((x) => x.key)]);
    expect(bullets[1].text).toBe("Edited since");
  });

  it("changes nothing when nothing is missing", () => {
    const draft = toDraft(seed);
    expect(putBack(draft, { ...draft, summary: "New" })).toEqual({ ...draft, summary: "New" });
  });
});
