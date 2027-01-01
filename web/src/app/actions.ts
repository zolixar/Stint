"use server";

import { refresh, revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { api, unwrap } from "@/lib/api/client";
import {
  STATUS_LABEL,
  STATUSES,
  type ApplicationStatus,
  type ImportedResume,
  type Listing,
  type Pairing,
  type Resume,
} from "@/lib/api/types";
import { BUILD_PROBLEM, CHECK_PROBLEM } from "@/lib/build-problem";
import { parsePositiveInt, plural, webAddress } from "@/lib/format";

/*
 * Every mutation in the UI goes through these server actions; the browser never talks to
 * the backend directly except to load a PDF. Stint is single-user and bound to localhost,
 * so there is no auth layer here, but every input is still validated before it's sent.
 */

export type ActionState = { error?: string; ok?: string } | null;

// --------------------------------------------------------------------------- running an action

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}

/** Make a change, reload the page's data, and show what `change` returns or why it failed. */
async function save(change: () => Promise<string | void>): Promise<ActionState> {
  try {
    const ok = await change();
    refresh();
    return ok ? { ok } : null;
  } catch (err) {
    return { error: message(err) };
  }
}

/** Make a change, then go to the page `change` returns. */
async function saveAndOpen(change: () => Promise<string>): Promise<ActionState> {
  let path: string;
  try {
    path = await change();
  } catch (err) {
    return { error: message(err) };
  }
  redirect(path); // works by throwing, so it has to stay outside the try
}

// --------------------------------------------------------------------------- reading a form

function text(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function required(form: FormData, key: string, complaint: string): string {
  const value = text(form, key);
  if (!value) throw new Error(complaint);
  return value;
}

function optionalId(form: FormData, key: string): number | null {
  const raw = text(form, key);
  if (!raw) return null;
  const parsed = parsePositiveInt(raw);
  if (parsed === null) throw new Error(`Invalid ${key}.`);
  return parsed;
}

function id(form: FormData, key: string): number {
  const parsed = optionalId(form, key);
  if (parsed === null) throw new Error(`Invalid ${key}.`);
  return parsed;
}

function status(form: FormData): ApplicationStatus | undefined {
  return STATUSES.find((s) => s === text(form, "status"));
}

/** 9am on this machine, so many days from now. */
function inDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

/** `<input type="date">` gives YYYY-MM-DD; store 9am local time on this machine. */
function dateAt9(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(`${value}T09:00:00`);
  // JavaScript turns February 31 into March 3 instead of refusing it.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || date.getDate() !== Number(value.slice(8))) {
    throw new Error("Choose a date from the calendar.");
  }
  return date.toISOString();
}

/** The day an application was sent. Nothing for today: the backend then takes the time it is now. */
function appliedOn(form: FormData): string | null {
  const day = text(form, "applied_on");
  const today = new Date().toLocaleDateString("en-CA");
  if (!day || day === today) return null;
  if (day > today) throw new Error("The day you applied can't be in the future.");
  return dateAt9(day);
}

function url(form: FormData, key: string): string | null {
  const value = text(form, key);
  if (!value) return null;
  const parsed = webAddress(value);
  if (!parsed) throw new Error("That isn't a link to a web page. Copy it from your browser's address bar.");
  return parsed.toString();
}

/** The backend validates the shape strictly and reports every problem. */
function resumeJson(form: FormData, complaint: string): Resume {
  const raw = required(form, "structured_json", complaint);
  try {
    return JSON.parse(raw) as Resume;
  } catch (err) {
    throw new Error(`That isn't valid JSON: ${message(err)}`);
  }
}

// --------------------------------------------------------------------------- applications

export async function createApplication(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const complaint = "Add the company and the role.";
    const link = url(form, "job_url");
    const description = text(form, "archived_jd_markdown") ?? null;
    const created = await unwrap(
      api.POST("/api/applications", {
        body: {
          company: required(form, "company", complaint),
          role: required(form, "role", complaint),
          status: status(form) ?? "Saved",
          applied_at: status(form) === "Saved" ? null : appliedOn(form),
          job_url: link,
          archived_jd_markdown: description,
        },
      }),
    );
    if (link) {
      // Listings get taken down, so keep a copy. A page that can't be read is no failure. It's
      // usually quick, and only worth a long wait when the description has to come from it.
      const copy = saveListingCopy(created.id, link).catch(() => undefined);
      after(copy);
      await (description ? Promise.race([copy, new Promise((r) => setTimeout(r, 1500))]) : copy);
    }
    return `/applications/${created.id}`;
  });
}

/** Read a job page to fill in the form. Nothing is saved. */
export async function readListing(link: string): Promise<{ listing?: Listing; error?: string }> {
  try {
    const parsed = webAddress(link);
    if (!parsed) {
      return { error: "That isn't a link to a web page. Copy it from your browser's address bar." };
    }
    return {
      listing: await unwrap(
        api.POST("/api/applications/read-listing", { body: { url: parsed.toString() } }),
      ),
    };
  } catch (err) {
    return { error: message(err) };
  }
}

async function saveListingCopy(applicationId: number, link: string | null): Promise<void> {
  await unwrap(
    api.POST("/api/applications/{application_id}/snapshot", {
      params: { path: { application_id: applicationId } },
      body: { url: link, use_as_description: null },
    }),
  );
}

export async function markApplied(_prev: ActionState, form: FormData): Promise<ActionState> {
  form.set("status", "Applied");
  return setApplicationStatus(form);
}

export async function setApplicationStatus(form: FormData): Promise<ActionState> {
  return save(async () => {
    const next = status(form);
    if (!next) throw new Error("Choose a stage.");
    await unwrap(
      api.PATCH("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
        body: { status: next },
      }),
    );
  });
}

/** Saves whichever fields the form has, so each part of the page can have its own form. */
export async function updateApplication(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    const body: Record<string, string | null> = {};
    if (form.has("company")) body.company = required(form, "company", "Company name can't be empty.");
    if (form.has("role")) body.role = required(form, "role", "Role can't be empty.");
    const days = Number(text(form, "remind_in") ?? NaN);
    if (Number.isInteger(days)) body.next_follow_up_at = days > 0 ? inDays(days) : null;
    else if (form.has("next_follow_up_at")) {
      body.next_follow_up_at = dateAt9(text(form, "next_follow_up_at"));
    }
    if (form.has("job_url")) body.job_url = url(form, "job_url");
    if (form.has("archived_jd_markdown")) {
      body.archived_jd_markdown = text(form, "archived_jd_markdown") ?? null;
    }
    await unwrap(
      api.PATCH("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
        body,
      }),
    );
    return "Saved.";
  });
}

export async function deleteApplication(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    await unwrap(
      api.DELETE("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
      }),
    );
    return "/";
  });
}

export async function snapshotListing(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await saveListingCopy(id(form, "application_id"), url(form, "url"));
    return "Copy saved.";
  });
}

export async function refreshGitHubMatches(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.GET("/api/applications/{application_id}/github-matches", {
        params: {
          path: { application_id: id(form, "application_id") },
          query: { refresh: true },
        },
      }),
    );
    return "Checked.";
  });
}

// --------------------------------------------------------------------------- resumes

/** Read a resume PDF into a draft to check. Nothing is saved. */
export async function readResumePdf(form: FormData): Promise<{ draft?: ImportedResume; error?: string }> {
  try {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF first." };
    return {
      draft: await unwrap(
        api.POST("/api/master-resumes/import", {
          body: file as unknown as string, // the client's types have no word for raw bytes
          bodySerializer: (body) => body,
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function createMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const created = await unwrap(
      api.POST("/api/master-resumes", {
        body: {
          name: text(form, "name") ?? "My resume",
          structured_json: resumeJson(form, "Fill in your resume first."),
        },
      }),
    );
    // Someone just starting goes back to the guide on the first page, which has the next step.
    const { resumes, versions } = await unwrap(api.GET("/api/system/workspace"));
    return resumes === 1 && versions === 0 ? "/" : `/resumes/${created.id}`;
  });
}

export async function updateMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const masterId = id(form, "master_id");
    await unwrap(
      api.PUT("/api/master-resumes/{master_id}", {
        params: { path: { master_id: masterId } },
        body: {
          name: required(form, "name", "Give this resume a name."),
          structured_json: resumeJson(form, "Fill in your resume first."),
        },
      }),
    );
    return `/resumes/${masterId}`;
  });
}

export async function deleteMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    await unwrap(
      api.DELETE("/api/master-resumes/{master_id}", {
        params: { path: { master_id: id(form, "master_id") } },
      }),
    );
    return "/resumes";
  });
}

/**
 * Build the PDF and check it. An existing report is kept if the PDF came out the same. A check
 * that fails doesn't undo the PDF, so its reason is returned instead of thrown.
 */
async function buildPdf(versionId: number): Promise<string | null> {
  const params = { path: { version_id: versionId } };
  await unwrap(api.POST("/api/resumes/{version_id}/compile", { params }));
  try {
    const version = await unwrap(api.GET("/api/resumes/versions/{version_id}", { params }));
    if (!version.has_ats_report) {
      await unwrap(api.POST("/api/resumes/{version_id}/ats-test", { params, body: { jd_text: null } }));
    }
    return null;
  } catch (err) {
    return message(err);
  }
}

/** Keep error text under 1 KB percent-encoded so browsers never drop the cookie at 4 KB. */
function clampCookie(value: string, maxEncodedBytes = 1000): string {
  if (encodeURIComponent(value).length <= maxEncodedBytes) return value;
  let text = value.slice(0, maxEncodedBytes);
  while (encodeURIComponent(`${text}…`).length > maxEncodedBytes && text.length > 0) {
    text = text.slice(0, -16);
  }
  return `${text}…`;
}

/** Tell the page of a version what just went wrong, or that it no longer is. */
async function noteProblem(name: string, versionId: number, problem: string | null): Promise<void> {
  const path = `/versions/${versionId}`;
  const all = await cookies();
  if (problem === null) all.delete({ name, path });
  else all.set(name, clampCookie(problem), { path, maxAge: 60, httpOnly: true, sameSite: "strict" });
}

/** Save the master as it is, or a reviewed tailoring proposal, as a version ready to send. */
export async function createVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const tailored = form.has("unchanged") ? undefined : text(form, "tailored_json");
    const created = await unwrap(
      api.POST("/api/resumes/versions", {
        body: {
          master_id: id(form, "master_id"),
          job_application_id: optionalId(form, "job_application_id"),
          tailored_json: tailored ? (JSON.parse(tailored) as Resume) : null,
        },
      }),
    );
    // The version is saved either way. If the PDF can't be built (say, Typst isn't
    // installed), its page shows this reason and offers to build it again.
    try {
      await noteProblem(CHECK_PROBLEM, created.id, await buildPdf(created.id));
    } catch (err) {
      await noteProblem(BUILD_PROBLEM, created.id, message(err));
    }
    return `/versions/${created.id}`;
  });
}

export async function compileVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    const versionId = id(form, "version_id");
    await noteProblem(BUILD_PROBLEM, versionId, null);
    const problem = await buildPdf(versionId);
    await noteProblem(CHECK_PROBLEM, versionId, problem);
    return problem ? `The PDF is ready, but Stint couldn't check it: ${problem}` : "PDF ready.";
  });
}

export async function runAtsTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.POST("/api/resumes/{version_id}/ats-test", {
        params: { path: { version_id: id(form, "version_id") } },
        body: { jd_text: text(form, "jd_text") ?? null },
      }),
    );
    await noteProblem(CHECK_PROBLEM, id(form, "version_id"), null);
    return "Checked.";
  });
}

// --------------------------------------------------------------------------- settings

export async function chooseTailoring(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    const provider = text(form, "provider");
    if (provider !== "ollama" && provider !== "openai" && provider !== "keywords") {
      throw new Error("Choose how to tailor.");
    }
    const saved = await unwrap(
      api.PUT("/api/system/tailoring", { body: { provider, api_key: text(form, "api_key") ?? null } }),
    );
    if (saved.key_checked === null) return "Saved.";
    return saved.key_checked
      ? "Saved. Your key works."
      : `Saved, but ${saved.openai_host ?? "the API"} couldn't confirm your key just now. You'll find out when you ask for suggestions.`;
  });
}

export async function forgetApiKey(): Promise<ActionState> {
  return save(async () => {
    await unwrap(api.DELETE("/api/system/tailoring/key"));
    return "Key removed.";
  });
}

export async function loadSample(): Promise<ActionState> {
  return saveAndOpen(async () => {
    await unwrap(api.POST("/api/system/sample"));
    revalidatePath("/", "layout"); // the banner about it is part of every page
    return "/";
  });
}

export async function removeSample(): Promise<ActionState> {
  return saveAndOpen(async () => {
    await unwrap(api.DELETE("/api/system/sample"));
    revalidatePath("/", "layout");
    return "/";
  });
}

// --------------------------------------------------------------------------- mail

export async function connectEmail(provider: "gmail" | "outlook"): Promise<{ url?: string; error?: string }> {
  try {
    const res = await unwrap(
      api.POST("/api/email/{provider}/connect", { params: { path: { provider } } }),
    );
    return { url: res.authorize_url };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function disconnectEmail(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    const provider = text(form, "provider");
    if (provider !== "gmail" && provider !== "outlook") throw new Error("Invalid provider.");
    await unwrap(api.POST("/api/email/{provider}/disconnect", { params: { path: { provider } } }));
  });
}

export async function syncEmail(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const days = Number(text(form, "days") ?? 30);
    const reports = await unwrap(api.POST("/api/email/sync", { body: { days, provider: null } }));
    refresh();
    if (reports.length === 0) return { error: "No mail account is connected." };
    const failed = reports.filter((r) => r.error);
    const error = failed.map((r) => r.error).join(" ") || undefined;
    if (failed.length === reports.length) return { error };
    const total = (key: "scanned" | "relevant") => reports.reduce((n, r) => n + r[key], 0);
    const moved = reports
      .flatMap((r) => r.changes)
      .map((c) => `${c.company} to ${STATUS_LABEL[c.to_status as ApplicationStatus] ?? c.to_status}`)
      .join(", ");
    return {
      ok:
        `Read ${plural(total("scanned"), "email")}, ${total("relevant")} about applications.` +
        (moved ? ` Moved ${moved}.` : " No stage changes."),
      error,
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function assignEmail(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.PATCH("/api/email/events/{event_id}", {
        params: { path: { event_id: id(form, "event_id") } },
        body: { job_application_id: id(form, "job_application_id") },
      }),
    );
    return "Linked.";
  });
}

// --------------------------------------------------------------------------- files

export async function scanLibrary(): Promise<ActionState> {
  return save(async () => {
    const added = await unwrap(api.POST("/api/library/scan"));
    return added.length ? `Found ${plural(added.length, "new PDF")}.` : "No new PDFs found.";
  });
}

export async function linkLibraryFile(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.PATCH("/api/library/files/{file_id}", {
        params: { path: { file_id: id(form, "file_id") } },
        body: { job_application_id: optionalId(form, "job_application_id") },
      }),
    );
    return "Saved.";
  });
}

// --------------------------------------------------------------------------- phone

export async function setPhoneAccess(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const res = await unwrap(
      api.PUT("/api/mobile", { body: { enabled: text(form, "enabled") === "true" } }),
    );
    refresh();
    return res.error ? { error: res.error } : null;
  } catch (err) {
    return { error: message(err) };
  }
}

export async function startPairing(): Promise<{ pairing?: Pairing; error?: string }> {
  try {
    return { pairing: await unwrap(api.POST("/api/mobile/pairing")) };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function removePhone(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.DELETE("/api/mobile/devices/{device_id}", {
        params: { path: { device_id: id(form, "device_id") } },
      }),
    );
  });
}
