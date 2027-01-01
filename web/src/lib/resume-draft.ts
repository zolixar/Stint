import type { Resume } from "@/lib/api/types";
import { plural } from "@/lib/format";

/*
 * The resume while it is being edited: every field is text, lists have a key for React, and
 * nothing has to be complete yet. `toResume` gives back the strict shape the backend saves.
 */

type Keyed = { key: string; id: string };
export type DraftBullet = Keyed & { text: string; tags: string[] };
type Dated = { start: string; end: string };

/** A job or a volunteering role: they have the same fields. */
export type DraftRole = Keyed &
  Dated & {
    position: string;
    organization: string;
    location: string;
    url: string;
    bullets: DraftBullet[];
  };
type DraftProject = Keyed &
  Dated & { name: string; description: string; url: string; keywords: string; bullets: DraftBullet[] };
type DraftSchool = Keyed &
  Dated & {
    institution: string;
    degree: string;
    field: string;
    location: string;
    score: string;
    courses: string;
  };
type DraftSkills = Keyed & { name: string; keywords: string };
type DraftLink = { key: string; url: string; network: string; username: string; from: string };

export type Draft = {
  name: string;
  label: string;
  email: string;
  phone: string;
  location: string;
  url: string;
  summary: string;
  links: DraftLink[];
  experience: DraftRole[];
  projects: DraftProject[];
  education: DraftSchool[];
  volunteering: DraftRole[];
  skills: DraftSkills[];
};

let made = 0;
const newKey = () => `k${++made}`;

// --------------------------------------------------------------------------- taking out, and back

function withMissing<T extends { key: string }>(before: T[], now: T[]): T[] {
  const there = new Set(now.map((x) => x.key));
  const list = [...now];
  before.forEach((item, i) => {
    if (there.has(item.key)) return;
    // Right after the row that was above it, wherever that one is by now.
    const above = before.slice(0, i).findLast((x) => list.some((y) => y.key === x.key));
    list.splice(above ? list.findIndex((x) => x.key === above.key) + 1 : 0, 0, item);
  });
  return list.length === now.length ? now : list;
}

function withMissingBullets<T extends { key: string; bullets: DraftBullet[] }>(before: T[], now: T[]): T[] {
  return withMissing(before, now).map((row) => {
    const was = before.find((x) => x.key === row.key);
    return was ? { ...row, bullets: withMissing(was.bullets, row.bullets) } : row;
  });
}

/** What was taken out since `before`, back in its place. Everything else stays as it is now. */
export function putBack(before: Draft, now: Draft): Draft {
  return {
    ...now,
    links: withMissing(before.links, now.links),
    experience: withMissingBullets(before.experience, now.experience),
    projects: withMissingBullets(before.projects, now.projects),
    education: withMissing(before.education, now.education),
    volunteering: withMissingBullets(before.volunteering, now.volunteering),
    skills: withMissing(before.skills, now.skills),
  };
}

// --------------------------------------------------------------------------- blank rows

export const blankBullet = (): DraftBullet => ({ key: newKey(), id: "", text: "", tags: [] });
export const blankRole = (): DraftRole => ({
  key: newKey(),
  id: "",
  position: "",
  organization: "",
  location: "",
  url: "",
  start: "",
  end: "",
  bullets: [blankBullet()],
});
export const blankProject = (): DraftProject => ({
  key: newKey(),
  id: "",
  name: "",
  description: "",
  url: "",
  start: "",
  end: "",
  keywords: "",
  bullets: [blankBullet()],
});
export const blankSchool = (): DraftSchool => ({
  key: newKey(),
  id: "",
  institution: "",
  degree: "",
  field: "",
  location: "",
  start: "",
  end: "",
  score: "",
  courses: "",
});
export const blankSkills = (): DraftSkills => ({ key: newKey(), id: "", name: "", keywords: "" });
export const blankLink = (): DraftLink => ({ key: newKey(), url: "", network: "", username: "", from: "" });

export function blankDraft(): Draft {
  return {
    name: "",
    label: "",
    email: "",
    phone: "",
    location: "",
    url: "",
    summary: "",
    links: [],
    experience: [blankRole()],
    projects: [],
    education: [blankSchool()],
    volunteering: [],
    skills: [blankSkills()],
  };
}

// --------------------------------------------------------------------------- opening one

type Json = Record<string, unknown>;
const record = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const records = (v: unknown): Json[] => (Array.isArray(v) ? v.map(record) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const words = (v: unknown): string => (Array.isArray(v) ? v.filter((w) => typeof w === "string").join(", ") : "");

const bullets = (v: unknown): DraftBullet[] =>
  records(v).map((b) => ({
    key: newKey(),
    id: text(b.id),
    text: text(b.text),
    tags: Array.isArray(b.tags) ? b.tags.filter((t): t is string => typeof t === "string") : [],
  }));

const role = (r: Json, organization: string): DraftRole => ({
  key: newKey(),
  id: text(r.id),
  position: text(r.position),
  organization: text(r[organization]),
  location: text(r.location),
  url: text(r.url),
  start: text(r.start_date),
  end: text(r.end_date),
  bullets: bullets(r.highlights),
});

/** Open a saved resume, an imported PDF or a .json file. Whatever is missing stays empty. */
export function toDraft(resume: unknown): Draft {
  const doc = record(resume);
  const b = record(doc.basics);
  return {
    name: text(b.name),
    label: text(b.label),
    email: text(b.email),
    phone: text(b.phone),
    location: text(b.location),
    url: text(b.url),
    summary: text(b.summary),
    links: records(b.profiles).map((p) => ({
      key: newKey(),
      url: text(p.url),
      network: text(p.network),
      username: text(p.username),
      from: text(p.url),
    })),
    experience: records(doc.experience).map((r) => role(r, "company")),
    projects: records(doc.projects).map((p) => ({
      key: newKey(),
      id: text(p.id),
      name: text(p.name),
      description: text(p.description),
      url: text(p.url),
      start: text(p.start_date),
      end: text(p.end_date),
      keywords: words(p.keywords),
      bullets: bullets(p.highlights),
    })),
    education: records(doc.education).map((e) => ({
      key: newKey(),
      id: text(e.id),
      institution: text(e.institution),
      degree: text(e.study_type),
      field: text(e.area),
      location: text(e.location),
      start: text(e.start_date),
      end: text(e.end_date),
      score: text(e.score),
      courses: words(e.courses),
    })),
    volunteering: records(doc.volunteering).map((r) => role(r, "organization")),
    skills: records(doc.skills).map((s) => ({
      key: newKey(),
      id: text(s.id),
      name: text(s.name),
      keywords: words(s.keywords),
    })),
  };
}

// --------------------------------------------------------------------------- what is missing

/** The limits of the backend's schema. */
const MAX_TEXT = 500;
const MAX_SUMMARY = 1000;
const MAX_URL = 2000;
const MAX_NAME = 200;

/** An end that is blank means "still going". This stands for one that isn't filled in yet. */
export const ENDED = "-";
const DATE = /^(19|20)\d{2}(-(0[1-9]|1[0-2]))?$/;

const blank = (...values: string[]) => values.every((v) => !v.trim());
const noBullets = (list: DraftBullet[]) => list.every((b) => blank(b.text));

/** An untouched row is left out when saving instead of being complained about. */
const undated = ({ start, end }: Dated) => blank(start) && (blank(end) || end === ENDED);
const emptyRole = (r: DraftRole) =>
  undated(r) && blank(r.position, r.organization, r.location, r.url) && noBullets(r.bullets);
const emptyProject = (p: DraftProject) =>
  undated(p) && blank(p.name, p.description, p.url, p.keywords) && noBullets(p.bullets);
const emptySchool = (s: DraftSchool) =>
  undated(s) && blank(s.institution, s.degree, s.field, s.location, s.score, s.courses);
const emptySkills = (s: DraftSkills) => blank(s.name, s.keywords);

/** "github.com/me" is fine to type; saved links are complete. */
function fullUrl(raw: string): string {
  const value = raw.trim();
  return !value || /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

function badUrl(raw: string): boolean {
  if (blank(raw)) return false;
  try {
    return /\s/.test(raw.trim()) || !new URL(fullUrl(raw)).hostname.includes(".");
  } catch {
    return true;
  }
}

/**
 * Every field that has to change before the resume can be saved, by field id, in page order.
 * `title` is what you call it in Stint.
 */
export function problems(draft: Draft, title?: string): Map<string, string> {
  const found = new Map<string, string>();
  const need = (field: string, value: string, say: string) => {
    if (blank(value)) found.set(field, say);
  };
  const tooLong = (field: string, value: string, max = MAX_TEXT) => {
    const n = [...value.trim()].length; // as the backend counts: an emoji is one character
    if (n > max) found.set(field, `Shorten this by ${plural(n - max, "character")}.`);
  };
  const link = (field: string, value: string) => {
    if (badUrl(value)) found.set(field, "This isn't a web address.");
    else tooLong(field, fullUrl(value), MAX_URL);
  };
  const words = (field: string, raw: string) => splitWords(raw).forEach((w) => tooLong(field, w));
  const dates = (key: string, { start, end }: Dated, startNeeded: boolean) => {
    if (startNeeded && blank(start)) found.set(`${key}.start`, "Add when it started.");
    else if (start && !DATE.test(start)) found.set(`${key}.start`, "Add the year, such as 2021.");
    if (end === ENDED && !blank(start)) found.set(`${key}.end`, "Add when it ended.");
    else if (end && end !== ENDED && !DATE.test(end)) found.set(`${key}.end`, "Add the year, such as 2023.");
    else if (end && DATE.test(start) && isBefore(end, start)) {
      found.set(`${key}.end`, "The end is before the start.");
    }
  };
  const list = (items: DraftBullet[]) => items.forEach((b) => tooLong(b.key, b.text));

  need("name", draft.name, "Add your name.");
  need("email", draft.email, "Add your email address.");
  if (!found.has("email") && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.email.trim())) {
    found.set("email", "This email address isn't complete.");
  }
  for (const key of ["name", "label", "phone", "location"] as const) tooLong(key, draft[key]);
  tooLong("email", draft.email, 320);
  link("url", draft.url);
  draft.links.forEach((l) => link(l.key, l.url));
  tooLong("summary", draft.summary, MAX_SUMMARY);

  const roles = (items: DraftRole[], organization: string) => {
    for (const r of items) {
      if (emptyRole(r)) continue;
      need(`${r.key}.position`, r.position, "Add your role.");
      need(`${r.key}.organization`, r.organization, organization);
      for (const f of ["position", "organization", "location"] as const) tooLong(`${r.key}.${f}`, r[f]);
      link(`${r.key}.url`, r.url);
      dates(r.key, r, true);
      list(r.bullets);
    }
  };
  roles(draft.experience, "Add the company.");
  for (const p of draft.projects) {
    if (emptyProject(p)) continue;
    need(`${p.key}.name`, p.name, "Name the project.");
    for (const f of ["name", "description"] as const) tooLong(`${p.key}.${f}`, p[f]);
    link(`${p.key}.url`, p.url);
    words(`${p.key}.keywords`, p.keywords);
    dates(p.key, p, false);
    list(p.bullets);
  }
  for (const s of draft.education) {
    if (emptySchool(s)) continue;
    need(`${s.key}.institution`, s.institution, "Add the school.");
    need(`${s.key}.degree`, s.degree, "Add the degree, such as B.S.");
    need(`${s.key}.field`, s.field, "Add the field, such as Computer Science.");
    for (const f of ["institution", "degree", "field", "location", "score"] as const) {
      tooLong(`${s.key}.${f}`, s[f]);
    }
    words(`${s.key}.courses`, s.courses);
    dates(s.key, s, false);
  }
  roles(draft.volunteering, "Add the organization.");
  for (const s of draft.skills) {
    if (emptySkills(s)) continue;
    need(`${s.key}.name`, s.name, "Name this group, such as Languages.");
    tooLong(`${s.key}.name`, s.name);
    words(`${s.key}.keywords`, s.keywords);
    if (splitWords(s.keywords).length === 0) found.set(`${s.key}.keywords`, "List at least one skill.");
  }
  if (title !== undefined) {
    need("title", title, "Give this resume a name.");
    tooLong("title", title, MAX_NAME);
  }
  return found;
}

/** Compares only as much as both dates say: 2020 is not before 2020-06. */
function isBefore(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length);
  return a.slice(0, n) < b.slice(0, n);
}

// --------------------------------------------------------------------------- saving it

const splitWords = (raw: string): string[] => [
  ...new Set(
    raw
      .split(/[,\n;]/)
      .map((w) => w.trim())
      .filter(Boolean),
  ),
];

const orNull = (raw: string): string | null => raw.trim() || null;

const slug = (raw: string): string =>
  raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "item";

const SITES: Record<string, string> = {
  "github.com": "GitHub",
  "gitlab.com": "GitLab",
  "linkedin.com": "LinkedIn",
  "x.com": "X",
  "twitter.com": "X",
  "stackoverflow.com": "Stack Overflow",
  "dribbble.com": "Dribbble",
  "behance.net": "Behance",
  "medium.com": "Medium",
  "kaggle.com": "Kaggle",
  "youtube.com": "YouTube",
};

/** "caf%C3%A9" is "café". A % that stands for nothing, as while typing, stays as it is. */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The site and username a profile link stands for. */
export function profileOf(url: string): { network: string; username: string; url: string } {
  const full = fullUrl(url);
  let host = full;
  let path: string[] = [];
  try {
    const parsed = new URL(full);
    host = parsed.hostname.replace(/^www\./, "");
    path = parsed.pathname.split("/").filter(Boolean);
  } catch {
    // Kept as typed; `problems` has already asked for a real address.
  }
  const site = Object.keys(SITES).find((s) => host === s || host.endsWith(`.${s}`));
  return {
    network: site ? SITES[site] : host,
    username: decoded(path.at(-1) ?? "").replace(/^@/, "").trim() || host,
    url: full,
  };
}

/**
 * The complete resume. Rows you already saved keep their id, so versions made earlier can still
 * tell which line is which; new rows get one from their name.
 */
export function toResume(draft: Draft): Resume {
  const used = new Set<string>();
  const kept = [draft.experience, draft.projects, draft.education, draft.volunteering, draft.skills].flat();
  for (const row of kept) {
    if (row.id) used.add(row.id);
    if ("bullets" in row) row.bullets.forEach((b) => b.id && used.add(b.id));
  }
  const claim = (wanted: (n: number) => string): string => {
    for (let n = 1; ; n++) {
      const id = wanted(n);
      if (used.has(id)) continue;
      used.add(id);
      return id;
    }
  };
  const entryId = (row: Keyed, prefix: string, name: string) =>
    row.id || claim((n) => `${prefix}.${slug(name)}${n > 1 ? `-${n}` : ""}`);
  const lines = (id: string, items: DraftBullet[]) =>
    items
      .filter((b) => !blank(b.text))
      .map((b) => ({
        id: b.id || claim((n) => `${id.slice(0, 58)}.${n}`),
        text: b.text.trim(),
        tags: b.tags,
      }));
  const endOrNull = (value: string) => (value === ENDED ? null : orNull(value));
  const role = (r: DraftRole, prefix: string) => {
    const id = entryId(r, prefix, r.organization);
    return {
      id,
      position: r.position.trim(),
      location: orNull(r.location),
      url: orNull(fullUrl(r.url)),
      start_date: r.start,
      end_date: endOrNull(r.end),
      highlights: lines(id, r.bullets),
    };
  };
  const filled = (items: DraftRole[]) => items.filter((r) => !emptyRole(r));

  return {
    schema_version: 1,
    basics: {
      name: draft.name.trim(),
      label: orNull(draft.label),
      email: draft.email.trim(),
      phone: orNull(draft.phone),
      location: orNull(draft.location),
      url: orNull(fullUrl(draft.url)),
      summary: orNull(draft.summary),
      profiles: draft.links
        .filter((l) => !blank(l.url))
        .map((l) =>
          l.url === l.from && l.network && l.username
            ? { network: l.network, username: l.username, url: l.url }
            : profileOf(l.url),
        ),
    },
    experience: filled(draft.experience).map((r) => ({
      ...role(r, "exp"),
      company: r.organization.trim(),
    })),
    projects: draft.projects
      .filter((p) => !emptyProject(p))
      .map((p) => {
        const id = entryId(p, "proj", p.name);
        return {
          id,
          name: p.name.trim(),
          description: orNull(p.description),
          url: orNull(fullUrl(p.url)),
          start_date: orNull(p.start),
          end_date: endOrNull(p.end),
          keywords: splitWords(p.keywords),
          highlights: lines(id, p.bullets),
        };
      }),
    education: draft.education
      .filter((s) => !emptySchool(s))
      .map((s) => ({
        id: entryId(s, "edu", s.institution),
        institution: s.institution.trim(),
        area: s.field.trim(),
        study_type: s.degree.trim(),
        location: orNull(s.location),
        start_date: orNull(s.start),
        end_date: endOrNull(s.end),
        score: orNull(s.score),
        courses: splitWords(s.courses),
      })),
    volunteering: filled(draft.volunteering).map((r) => ({
      ...role(r, "vol"),
      organization: r.organization.trim(),
    })),
    skills: draft.skills
      .filter((s) => !emptySkills(s))
      .map((s) => ({
        id: entryId(s, "skills", s.name),
        name: s.name.trim(),
        keywords: splitWords(s.keywords),
      })),
  };
}
