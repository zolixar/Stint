"use client";

import { useRouter } from "next/navigation";
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { AreaField, TextField } from "@/components/fields";
import { ActionForm, SaveBar, SubmitButton, type Action } from "@/components/forms";
import { ResumeSheet } from "@/components/resume-sheet";
import { MONTHS, plural } from "@/lib/format";
import {
  ENDED,
  blankBullet,
  blankLink,
  blankProject,
  blankRole,
  blankSchool,
  blankSkills,
  problems,
  putBack,
  toResume,
  type Draft,
  type DraftBullet,
  type DraftRole,
} from "@/lib/resume-draft";

type Errors = ReadonlyMap<string, string>;

const draftKey = (masterId?: number) => `stint-draft:${masterId ?? "new"}`;

/** Drops what an editor kept in this browser in case you leave. */
export function forgetDraft(masterId?: number) {
  try {
    sessionStorage.removeItem(draftKey(masterId));
  } catch {
    // Private mode: nothing was kept either.
  }
}

/**
 * The full resume as a form, beside the page it makes. What still has to change is marked in
 * place: right away for an imported resume, after the first try to save for one typed in.
 */
export function ResumeEditor({
  action,
  initial,
  name = "My resume",
  masterId,
  checkNow = false,
  onReset,
  onDirty,
  onEdit,
  unplaced = [],
}: {
  action: Action;
  initial: Draft;
  name?: string;
  masterId?: number;
  checkNow?: boolean;
  onReset?: () => void;
  /** Told whether leaving now would lose something typed here. */
  onDirty?: (dirty: boolean) => void;
  /** Called when the user continues editing so parent discard prompts can close. */
  onEdit?: () => void;
  /** Lines of an imported resume that Stint couldn't put in a section. */
  unplaced?: string[];
}) {
  const router = useRouter();
  const storageKey = draftKey(masterId);
  const [draft, setDraft] = useState(initial);
  const [undo, setUndo] = useState<{ draft: Draft; what: string } | null>(null);
  const [checking, setChecking] = useState(checkNow);
  const [tries, setTries] = useState(0);
  const [title, setTitle] = useState(name);
  const [savedDraft, setSavedDraft] = useState<{ draft: Draft; title: string } | null>(null);
  const [pendingNav, setPendingNav] = useState<string | null>(null);
  /** The draft is also in this tab's storage, so a reload can bring it back. */
  const [inTab, setInTab] = useState(false);
  /** In a narrow window the form and the page it makes take turns. Both stay, so nothing is lost. */
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [large, setLarge] = useState(false);
  const scrolled = useRef(0);
  const form = useRef<HTMLDivElement>(null);
  const json = useRef<HTMLInputElement>(null);

  const found = useMemo(() => problems(draft, title), [draft, title]);
  const errors: Errors = checking ? found : new Map();
  // The page beside the form may lag behind the typing; the form itself may not.
  const settled = useDeferredValue(draft);
  const shown = useMemo(() => toResume(settled), [settled]);
  const started =
    Object.values(shown.basics).some((v) => v?.length) ||
    [shown.experience, shown.projects, shown.education, shown.volunteering, shown.skills].some((s) => s?.length);

  const dirty = draft !== initial || title !== name;

  // Offer to restore an unsaved sessionStorage draft from earlier on this route. Not over a file
  // that was just opened: that is the newer one.
  useEffect(() => {
    if (checkNow) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { draft?: Draft; title?: string };
      if (parsed.draft && typeof parsed.title === "string") {
        // Defer setState to avoid cascading render warning on mount.
        const id = window.setTimeout(() => setSavedDraft({ draft: parsed.draft!, title: parsed.title! }), 0);
        return () => window.clearTimeout(id);
      }
    } catch {
      // Ignore corrupt storage entries.
    }
  }, [checkNow, storageKey]);

  // Keep a lightweight local copy while dirty so accidental reloads/closes don't lose typing.
  useEffect(() => {
    if (!dirty) return;
    let stored = true;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ draft, title }));
    } catch {
      stored = false; // full, or private mode
    }
    const id = window.setTimeout(() => setInTab(stored), 0);
    return () => window.clearTimeout(id);
  }, [dirty, draft, title, storageKey]);

  const turnTo = (next: "edit" | "preview") => {
    if (view === "edit") scrolled.current = window.scrollY;
    setView(next);
  };
  useLayoutEffect(() => {
    window.scrollTo(0, view === "edit" ? scrolled.current : 0);
  }, [view]);

  /** The draft is saved, or thrown away on purpose. This page can come back from Next's memory. */
  const startOver = () => {
    forgetDraft(masterId);
    setDraft(initial);
    setTitle(name);
    setUndo(null);
    setSavedDraft(null);
  };

  useEffect(() => {
    onDirty?.(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const guardLinks = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const target = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      if (target.target === "_blank" || target.hasAttribute("download")) return;
      const dest = new URL(target.href, window.location.href);
      if (dest.origin !== window.location.origin) return;
      if (dest.pathname === window.location.pathname && dest.search === window.location.search) return;
      e.preventDefault();
      e.stopPropagation();
      setPendingNav(`${dest.pathname}${dest.search}${dest.hash}`);
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guardLinks, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guardLinks, true);
    };
  }, [dirty, onDirty]);

  const set = (patch: Partial<Draft>) => {
    setPendingNav(null);
    onEdit?.();
    setDraft((d) => ({ ...d, ...patch }));
  };
  const field = (key: keyof Draft & string) => ({
    value: draft[key] as string,
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }),
    error: errors.get(key),
  });
  /** A list of the draft, with a way back when a row is taken out. */
  const rows = <K extends "links" | "experience" | "projects" | "education" | "volunteering" | "skills">(
    key: K,
  ) => ({
    items: draft[key],
    onChange: (items: Draft[K], removed?: string) => {
      if (removed) setUndo({ draft, what: removed });
      set({ [key]: items } as Partial<Draft>);
    },
  });

  const takeOutBullet = () => setUndo({ draft, what: "a bullet" });

  const goToProblem = () => {
    setChecking(true);
    setView("edit");
    setTries((n) => n + 1);
  };
  useEffect(() => {
    if (tries) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [tries]);

  const role = (r: DraftRole, change: (patch: Partial<DraftRole>) => void, job: boolean) => (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={job ? "Job title" : "Your role"}
          value={r.position}
          onChange={(e) => change({ position: e.target.value })}
          error={errors.get(`${r.key}.position`)}
        />
        <TextField
          label={job ? "Company" : "Organization"}
          value={r.organization}
          onChange={(e) => change({ organization: e.target.value })}
          error={errors.get(`${r.key}.organization`)}
        />
        <Dates
          row={r}
          change={change}
          errors={errors}
          needed
          open={job ? "I still work here" : "I still do this"}
        />
        <TextField
          label="Location"
          optional
          value={r.location}
          onChange={(e) => change({ location: e.target.value })}
          error={errors.get(`${r.key}.location`)}
        />
        <TextField
          label="Website"
          optional
          value={r.url}
          onChange={(e) => change({ url: e.target.value })}
          error={errors.get(`${r.key}.url`)}
        />
      </div>
      <Bullets
        items={r.bullets}
        onChange={(bullets) => change({ bullets })}
        onTakeOut={takeOutBullet}
        errors={errors}
        of={r.organization || (job ? "this job" : "this role")}
      />
    </>
  );

  return (
    <ActionForm
      action={action}
      check={() => {
        if (found.size > 0) {
          goToProblem();
          return false;
        }
        // Written out only now: doing it for every key you press would slow down the typing.
        if (json.current) json.current.value = JSON.stringify(toResume(draft));
        setPendingNav(null);
        return true;
      }}
      statusInBar
      onReset={() => {
        startOver(); // only now is it saved: until then the copy in this browser is the only one
        onReset?.();
      }}
      aria-label="Resume"
      className="mt-6"
    >
      {masterId !== undefined && <input type="hidden" name="master_id" value={masterId} />}
      <input ref={json} type="hidden" name="structured_json" />
      {savedDraft && !dirty && (
        <div
          role="status"
          className="card mb-7 flex max-w-3xl flex-wrap items-center justify-between gap-3 p-4 text-sm"
        >
          <span className="flex items-center gap-2.5 text-ink">
            <span className="chip">Draft</span>
            You have an unsaved draft from earlier.
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setDraft(savedDraft.draft);
                setTitle(savedDraft.title);
                setSavedDraft(null);
              }}
            >
              Restore draft
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                forgetDraft(masterId);
                setSavedDraft(null);
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="max-w-xl">
        <TextField
          label="Resume name"
          name="name"
          value={title}
          onChange={(e) => {
            setPendingNav(null);
            onEdit?.();
            setTitle(e.target.value);
          }}
          error={errors.get("title")}
          hint="Only visible in Stint."
        />
      </div>

      {unplaced.length > 0 && (
        <details open className="card mt-5 max-w-3xl p-5">
          <summary className="title-section cursor-pointer tabular">
            Review unmatched lines ({unplaced.length})
            {errors.size > 0 && (
              <span className="ml-3 text-sm font-medium text-alert">{plural(errors.size, "field")} to fix</span>
            )}
          </summary>
          <p className="mt-1 text-sm text-ink-muted">
            Stint wasn&apos;t sure where these go. Copy what matters into a section below.
          </p>
          <ul className="mt-3 space-y-1.5 text-sm text-ink">
            {unplaced.map((line, i) => (
              <li key={i} className="rounded-tile bg-surface px-3 py-1.5 break-words select-all">
                {line}
              </li>
            ))}
          </ul>
        </details>
      )}

      <nav
        aria-label="Sections"
        className={`glass-panel sticky top-2 z-10 mt-5 w-fit max-w-full gap-1 overflow-x-auto p-1.5 ${view === "edit" ? "flex" : "hidden xl:flex"}`}
      >
        {SECTIONS.map(({ id, label }) => {
          const wrong = problemsIn(id, draft, errors);
          return (
            <a key={id} href={`#${id}`} className="capsule shrink-0 bg-transparent tabular">
              {label}
              {wrong > 0 && (
                <span className="font-semibold text-alert">
                  {wrong}
                  <span className="sr-only"> to fix</span>
                </span>
              )}
            </a>
          );
        })}
      </nav>

      <div ref={form} className="editor-fields mt-5 grid max-w-6xl items-start gap-x-6 xl:grid-cols-[minmax(0,1fr)_25rem]">
        <div className={`max-w-3xl min-w-0 space-y-5 ${view === "edit" ? "" : "hidden xl:block"}`}>
          <Section id="about" title="About you">
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Name" autoComplete="name" {...field("name")} />
              <TextField label="Headline" optional placeholder="Backend engineer" {...field("label")} />
              <TextField label="Email" type="email" autoComplete="email" {...field("email")} />
              <TextField label="Phone" optional autoComplete="tel" {...field("phone")} />
              <TextField label="Location" optional placeholder="City, country" {...field("location")} />
              <TextField label="Website" optional {...field("url")} />
            </div>
            <AreaField
              label="Summary"
              optional
              rows={3}
              className="mt-4"
              hint="Two or three sentences at the top of the page."
              {...field("summary")}
            />
            <div className="mt-4">
              <p className="label">
                Links <span className="font-normal text-ink-muted">optional</span>
              </p>
              <Rows {...rows("links")} blank={blankLink} add="Add a link" name={(l) => l.url} noun="link" slim>
                {(l, change) => (
                  <SlimInput
                    label="Link"
                    placeholder="github.com/you"
                    value={l.url}
                    onChange={(url) => change({ url })}
                    error={errors.get(l.key)}
                  />
                )}
              </Rows>
            </div>
          </Section>

          <Section
            id="experience"
            title="Experience"
            hint="Newest first. Put in every bullet that could matter to someone: each version uses the ones that fit."
          >
            <Rows
              {...rows("experience")}
              blank={blankRole}
              add="Add a job"
              name={(r) => r.organization || r.position}
              noun="job"
            >
              {(r, change) => role(r, change, true)}
            </Rows>
          </Section>

          <Section id="projects" title="Projects">
            <Rows {...rows("projects")} blank={blankProject} add="Add a project" name={(p) => p.name} noun="project">
              {(p, change) => (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <TextField
                      label="Name"
                      value={p.name}
                      onChange={(e) => change({ name: e.target.value })}
                      error={errors.get(`${p.key}.name`)}
                    />
                    <TextField
                      label="Link"
                      optional
                      value={p.url}
                      onChange={(e) => change({ url: e.target.value })}
                      error={errors.get(`${p.key}.url`)}
                    />
                    <TextField
                      label="What it is"
                      optional
                      className="sm:col-span-2"
                      value={p.description}
                      onChange={(e) => change({ description: e.target.value })}
                      error={errors.get(`${p.key}.description`)}
                    />
                    <TextField
                      label="Made with"
                      optional
                      className="sm:col-span-2"
                      placeholder="Python, PostgreSQL"
                      hint="Separate them with commas."
                      value={p.keywords}
                      onChange={(e) => change({ keywords: e.target.value })}
                      error={errors.get(`${p.key}.keywords`)}
                    />
                    <Dates row={p} change={change} errors={errors} open="Still going" />
                  </div>
                  <Bullets
                    items={p.bullets}
                    onChange={(bullets) => change({ bullets })}
                    onTakeOut={takeOutBullet}
                    errors={errors}
                    of={p.name || "this project"}
                  />
                </>
              )}
            </Rows>
          </Section>

          <Section id="education" title="Education">
            <Rows
              {...rows("education")}
              blank={blankSchool}
              add="Add a school"
              name={(s) => s.institution}
              noun="school"
            >
              {(s, change) => (
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField
                    label="School"
                    className="sm:col-span-2"
                    value={s.institution}
                    onChange={(e) => change({ institution: e.target.value })}
                    error={errors.get(`${s.key}.institution`)}
                  />
                  <TextField
                    label="Degree"
                    placeholder="B.S."
                    value={s.degree}
                    onChange={(e) => change({ degree: e.target.value })}
                    error={errors.get(`${s.key}.degree`)}
                  />
                  <TextField
                    label="Field"
                    placeholder="Computer Science"
                    value={s.field}
                    onChange={(e) => change({ field: e.target.value })}
                    error={errors.get(`${s.key}.field`)}
                  />
                  <Dates row={s} change={change} errors={errors} open="Still studying here" />
                  <TextField
                    label="Grade"
                    optional
                    value={s.score}
                    onChange={(e) => change({ score: e.target.value })}
                    error={errors.get(`${s.key}.score`)}
                  />
                  <TextField
                    label="Location"
                    optional
                    className="sm:col-span-2"
                    value={s.location}
                    onChange={(e) => change({ location: e.target.value })}
                    error={errors.get(`${s.key}.location`)}
                  />
                  <TextField
                    label="Courses"
                    optional
                    className="sm:col-span-2"
                    hint="Separate them with commas."
                    value={s.courses}
                    onChange={(e) => change({ courses: e.target.value })}
                    error={errors.get(`${s.key}.courses`)}
                  />
                </div>
              )}
            </Rows>
          </Section>

          <Section id="volunteering" title="Volunteering">
            <Rows
              {...rows("volunteering")}
              blank={blankRole}
              add="Add volunteering"
              name={(r) => r.organization || r.position}
              noun="role"
            >
              {(r, change) => role(r, change, false)}
            </Rows>
          </Section>

          <Section id="skills" title="Skills" hint="Grouped the way you want them on the page.">
            <Rows {...rows("skills")} blank={blankSkills} add="Add a group" name={(s) => s.name} noun="group">
              {(s, change) => (
                <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
                  <TextField
                    label="Group"
                    placeholder="Languages"
                    value={s.name}
                    onChange={(e) => change({ name: e.target.value })}
                    error={errors.get(`${s.key}.name`)}
                  />
                  <TextField
                    label="Skills"
                    placeholder="Python, Go, SQL"
                    value={s.keywords}
                    onChange={(e) => change({ keywords: e.target.value })}
                    error={errors.get(`${s.key}.keywords`)}
                  />
                </div>
              )}
            </Rows>
          </Section>
        </div>

        <aside
          aria-label="Resume preview"
          className={`xl:sticky xl:top-4 xl:block ${view === "preview" ? "" : "hidden"}`}
        >
          <div className="card p-3 sm:p-4">
            <div className="mb-3 flex items-start justify-between gap-3 px-1">
              <div>
                <h2 className="text-sm font-semibold text-ink">Resume preview</h2>
                <p className="text-xs text-ink-muted">Page breaks may change in the PDF.</p>
              </div>
              <button type="button" className="capsule hidden xl:inline-flex" onClick={() => setLarge(true)}>
                Expand
              </button>
            </div>
            <div
              className="mat overflow-y-auto p-2 sm:p-3 xl:max-h-[calc(100vh-13rem)]"
              tabIndex={0}
              role="group"
              aria-label="Your page"
            >
              {started ? (
                <div className="xl:[zoom:0.6]">
                  <ResumeSheet resume={shown} preview />
                </div>
              ) : (
                <p className="px-6 py-20 text-center text-sm text-ink-muted">Your page takes shape here as you type.</p>
              )}
            </div>
          </div>
        </aside>
      </div>
      {large && <LargePreview onClose={() => setLarge(false)}>{<ResumeSheet resume={shown} preview />}</LargePreview>}

      <SaveBar width="max-w-6xl">
        <p className="text-sm text-ink-muted" aria-live="polite">
          {pendingNav ? (
            <>
              Leave without saving?{" "}
              <button
                type="button"
                className="link"
                onClick={() => setPendingNav(null)}
              >
                Stay
              </button>
              {" · "}
              <button
                type="button"
                className="link text-alert"
                onClick={() => {
                  const href = pendingNav;
                  startOver();
                  setPendingNav(null);
                  router.push(href);
                }}
              >
                Leave page
              </button>
            </>
          ) : (
            <>
              {undo && (
                <>
                  Took out {undo.what}.{" "}
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setDraft(putBack(undo.draft, draft)); // only that: what you changed since stays
                      setUndo(null);
                    }}
                  >
                    Put it back
                  </button>{" "}
                </>
              )}
              {errors.size > 0 ? (
                <button type="button" className="link text-alert" onClick={goToProblem}>
                  {plural(errors.size, "thing")} to fix before you can save
                </button>
              ) : dirty ? (
                `Unsaved changes.${inTab ? " Draft available in this tab." : ""}`
              ) : masterId !== undefined ? (
                "No changes yet."
              ) : (
                "Not saved yet."
              )}
            </>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn xl:hidden"
            onClick={() => turnTo(view === "edit" ? "preview" : "edit")}
          >
            {view === "edit" ? "Preview" : "Back to editing"}
          </button>
          <SubmitButton pending="Saving…">Save resume</SubmitButton>
        </div>
      </SaveBar>
    </ActionForm>
  );
}

// --------------------------------------------------------------------------- parts

const SECTIONS = [
  { id: "about", label: "About you" },
  { id: "experience", label: "Experience" },
  { id: "projects", label: "Projects" },
  { id: "education", label: "Education" },
  { id: "volunteering", label: "Volunteering" },
  { id: "skills", label: "Skills" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

/** How many fields of a section still have to change. Their names start with the key of their row. */
function problemsIn(id: SectionId, draft: Draft, errors: Errors): number {
  if (errors.size === 0) return 0;
  const within = (section: Exclude<SectionId, "about">, field: string) =>
    draft[section].some(
      (row) =>
        field === row.key ||
        field.startsWith(`${row.key}.`) ||
        ("bullets" in row && row.bullets.some((b) => b.key === field)),
    );
  const fields = [...errors.keys()].filter((f) => f !== "title");
  if (id !== "about") return fields.filter((f) => within(id, f)).length;
  return fields.filter((f) => !SECTIONS.some((s) => s.id !== "about" && within(s.id, f))).length;
}

/** The page at its own size. A dialog closes with Escape and gives the keyboard back by itself. */
function LargePreview({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const shown = dialog.current;
    shown?.showModal();
    return () => shown?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label="Resume preview"
      onClose={onClose}
      className="m-auto max-h-[92vh] w-[min(56rem,94vw)] overflow-y-auto rounded-card bg-paper p-5 text-ink shadow-window backdrop:bg-[#0009]"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Page breaks may change in the PDF.</p>
        <button type="button" className="btn" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <div className="mat p-4">{children}</div>
    </dialog>
  );
}

function Section({
  id,
  title,
  hint,
  children,
}: {
  id: SectionId;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="card scroll-mt-20 p-5 sm:p-6">
      <h2 id={`${id}-heading`} className="title-card">
        {title}
      </h2>
      {hint && <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{hint}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A list you can add to, reorder and take from. `slim` puts each row on one line. */
function Rows<T extends { key: string }>({
  items,
  onChange,
  blank,
  add,
  name,
  noun,
  slim = false,
  children,
}: {
  items: T[];
  onChange: (items: T[], removed?: string) => void;
  blank: () => T;
  add: string;
  name: (item: T) => string;
  noun: string;
  slim?: boolean;
  children: (item: T, change: (patch: Partial<T>) => void) => ReactNode;
}) {
  return (
    <>
      {items.length > 0 && (
        <ul className={slim ? "mb-2 space-y-1.5" : "mb-5 space-y-6"}>
          {items.map((item, i) => {
            const spoken = name(item) || `this ${noun}`;
            const tools = (
              <Tools
                name={spoken}
                up={i > 0 ? () => onChange(moved(items, i, -1)) : undefined}
                down={i < items.length - 1 ? () => onChange(moved(items, i, 1)) : undefined}
                remove={() => onChange(items.filter((x) => x !== item), name(item) || `a ${noun}`)}
              />
            );
            const body = children(item, (patch) =>
              onChange(items.map((x) => (x === item ? { ...x, ...patch } : x))),
            );
            return slim ? (
              <li key={item.key} className="flex items-start gap-1.5">
                <div className="min-w-0 flex-1">{body}</div>
                {tools}
              </li>
            ) : (
              <li
                key={item.key}
                className="inset p-4"
              >
                <div className="mb-3 flex items-center justify-between gap-4">
                  <p className="truncate text-sm font-semibold text-ink">
                    {name(item) || `New ${noun}`}
                  </p>
                  {tools}
                </div>
                {body}
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className="btn" onClick={() => onChange([...items, blank()])}>
        {add}
      </button>
    </>
  );
}

function moved<T>(items: T[], from: number, by: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(from + by, 0, item);
  return next;
}

const ICONS = { up: "M3.5 10 8 5.5 12.5 10", down: "M3.5 6 8 10.5 12.5 6", remove: "M4 4l8 8M12 4l-8 8" };

function Tools({
  name,
  up,
  down,
  remove,
}: {
  name: string;
  up?: () => void;
  down?: () => void;
  remove: () => void;
}) {
  const button = (icon: keyof typeof ICONS, label: string, onClick?: () => void) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!onClick}
      onClick={onClick}
      className="icon-button size-7 text-ink-muted hover:text-ink disabled:invisible pointer-coarse:size-11"
    >
      <svg aria-hidden viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-[1.5]">
        <path d={ICONS[icon]} />
      </svg>
    </button>
  );
  return (
    <div className="flex shrink-0">
      {button("up", `Move ${name} up`, up)}
      {button("down", `Move ${name} down`, down)}
      <span className="ml-1.5 border-l border-frame pl-1.5">{button("remove", `Take out ${name}`, remove)}</span>
    </div>
  );
}

/** One line of a list, without a visible label of its own. */
function SlimInput({
  label,
  value,
  onChange,
  placeholder,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
}) {
  const id = useId();
  return (
    <>
      <input
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="field"
      />
      {error && (
        <p id={id} className="field-error">
          {error}
        </p>
      )}
    </>
  );
}

/** Bullets behave like a list in a text editor: Enter starts one, pasted lines become several. */
function Bullets({
  items,
  onChange,
  onTakeOut,
  errors,
  of,
}: {
  items: DraftBullet[];
  onChange: (items: DraftBullet[]) => void;
  onTakeOut: () => void;
  errors: Errors;
  of: string;
}) {
  const id = useId();
  const [fresh, setFresh] = useState<string>();
  const insert = (at: number, added: DraftBullet[], current?: DraftBullet) => {
    const before = items.slice(0, at);
    if (current) before[at - 1] = current;
    onChange([...before, ...added, ...items.slice(at)]);
    setFresh(added.at(-1)?.key);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>, i: number) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    insert(i + 1, [blankBullet()]);
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>, i: number) => {
    const lines = e.clipboardData
      .getData("text")
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[•●▪◦‣·*–-]\s+)?/, "").trim())
      .filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    const { selectionStart: from, selectionEnd: to, value } = e.currentTarget;
    const current = { ...items[i], text: value.slice(0, from) + lines[0] + value.slice(to) };
    insert(i + 1, lines.slice(1).map((text) => ({ ...blankBullet(), text })), current);
  };

  return (
    <div className="group/bullets mt-4">
      <p className="label">What you did</p>
      <ul className="space-y-1.5">
        {items.map((b, i) => {
          const error = errors.get(b.key);
          const note = `${id}-${b.key}`;
          return (
            <li key={b.key} className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <textarea
                  aria-label={`Bullet ${i + 1} of ${of}`}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? note : undefined}
                  rows={2}
                  value={b.text}
                  autoFocus={b.key === fresh}
                  placeholder={i === 0 ? "What you did, and what came of it" : undefined}
                  onChange={(e) =>
                    onChange(items.map((x) => (x === b ? { ...x, text: e.target.value } : x)))
                  }
                  onKeyDown={(e) => onKeyDown(e, i)}
                  onPaste={(e) => onPaste(e, i)}
                  className="field block field-sizing-content min-h-9 resize-none leading-relaxed"
                />
                {error && (
                  <p id={note} className="field-error">
                    {error}
                  </p>
                )}
              </div>
              <Tools
                name={`bullet ${i + 1}`}
                up={i > 0 ? () => onChange(moved(items, i, -1)) : undefined}
                down={i < items.length - 1 ? () => onChange(moved(items, i, 1)) : undefined}
                remove={() => {
                  onChange(items.filter((x) => x !== b));
                  if (b.text.trim()) onTakeOut();
                }}
              />
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="link mt-2 text-sm"
        onClick={() => insert(items.length, [blankBullet()])}
      >
        Add a bullet
      </button>
      <p className="mt-1 hidden text-xs text-ink-muted group-focus-within/bullets:block">
        Enter adds a bullet. Shift+Enter starts a new line.
      </p>
    </div>
  );
}

/**
 * An end that is blank means "still going", so unticking that leaves `ENDED` until it's filled in:
 * the end is then needed, whatever the row is. Without a start there is nothing to be going on.
 */
function Dates({
  row,
  change,
  errors,
  open,
  needed = false,
}: {
  row: { key: string; start: string; end: string };
  change: (patch: { start?: string; end?: string }) => void;
  errors: Errors;
  open: string;
  needed?: boolean;
}) {
  const ongoing = row.end === "" && (needed || row.start !== "");
  return (
    <>
      <MonthField
        label="Started"
        optional={!needed}
        value={row.start}
        onChange={(start) => change(start || needed || row.end !== ENDED ? { start } : { start, end: "" })}
        error={errors.get(`${row.key}.start`)}
      />
      <div>
        {ongoing ? (
          <p className="label">Ended</p>
        ) : (
          <MonthField
            label="Ended"
            optional={!needed && row.start === ""}
            value={row.end === ENDED ? "" : row.end}
            onChange={(end) => change({ end: end || (needed || row.start ? ENDED : "") })}
            error={errors.get(`${row.key}.end`)}
          />
        )}
        {(needed || row.start !== "") && (
          <label className={`flex w-fit cursor-pointer items-center gap-2 ${ongoing ? "py-1.5" : "mt-1.5 text-sm"}`}>
            <input
              type="checkbox"
              checked={ongoing}
              onChange={(e) => change({ end: e.target.checked ? "" : ENDED })}
              className="size-3.5"
            />
            {open}
          </label>
        )}
      </div>
    </>
  );
}

/** A month you may leave out and a year. Safari has no month picker of its own. */
function MonthField({
  label,
  value,
  onChange,
  error,
  optional,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  optional?: boolean;
}) {
  const id = useId();
  const [year = "", month = ""] = value.split("-");
  const say = (y: string, m: string) => onChange(m ? `${y}-${m}` : y);
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
        {optional && <span className="font-normal text-ink-muted"> optional</span>}
      </label>
      <div className="flex gap-1.5">
        <select
          aria-label={`${label}: month`}
          value={month}
          onChange={(e) => say(year, e.target.value)}
          className="field w-auto flex-1"
        >
          <option value="">Month</option>
          {MONTHS.map((m, i) => (
            <option key={m} value={String(i + 1).padStart(2, "0")}>
              {m}
            </option>
          ))}
        </select>
        <input
          id={id}
          inputMode="numeric"
          maxLength={4}
          placeholder="Year"
          autoComplete="off"
          value={year}
          onChange={(e) => say(e.target.value.replace(/\D/g, ""), month)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-note` : undefined}
          className="field w-20 tabular"
        />
      </div>
      {error && (
        <p id={`${id}-note`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
