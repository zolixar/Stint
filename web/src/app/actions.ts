"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { api, unwrap } from "@/lib/api/client";
import { STATUS_LABEL, STATUSES, type ApplicationStatus, type Pairing, type Resume } from "@/lib/api/types";
import { parsePositiveInt, plural, safeHttpUrl } from "@/lib/format";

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

/** `<input type="date">` gives YYYY-MM-DD; store 9am local time on this machine. */
function dateAt9(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(`${value}T09:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime())) {
    throw new Error("Choose a valid date (YYYY-MM-DD).");
  }
  return date.toISOString();
}

function url(form: FormData, key: string): string | null {
  const value = text(form, key);
  if (!value) return null;
  const parsed = safeHttpUrl(value);
  if (!parsed) throw new Error("Enter a full http:// or https:// URL.");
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
    const complaint = "Company and role are both needed.";
    const created = await unwrap(
      api.POST("/api/applications", {
        body: {
          company: required(form, "company", complaint),
          role: required(form, "role", complaint),
          status: status(form) ?? "Saved",
          job_url: url(form, "job_url"),
          archived_jd_markdown: text(form, "archived_jd_markdown") ?? null,
        },
      }),
    );
    return `/applications/${created.id}`;
  });
}

export async function setApplicationStatus(form: FormData): Promise<ActionState> {
  return save(async () => {
    const next = status(form);
    if (!next) throw new Error("Invalid application stage.");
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
    if (form.has("next_follow_up_at")) {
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
    await unwrap(
      api.POST("/api/applications/{application_id}/snapshot", {
        params: { path: { application_id: id(form, "application_id") } },
        body: { url: url(form, "url"), use_as_description: null },
      }),
    );
    return "Snapshot saved.";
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
    return "Refreshed.";
  });
}

// --------------------------------------------------------------------------- resumes

export async function createMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const created = await unwrap(
      api.POST("/api/master-resumes", {
        body: {
          name: text(form, "name") ?? "Master",
          structured_json: resumeJson(form, "Paste your resume JSON first."),
        },
      }),
    );
    return `/resumes/${created.id}`;
  });
}

export async function updateMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await unwrap(
      api.PUT("/api/master-resumes/{master_id}", {
        params: { path: { master_id: id(form, "master_id") } },
        body: {
          name: required(form, "name", "Give the master resume a name."),
          structured_json: resumeJson(form, "Resume JSON can't be empty."),
        },
      }),
    );
    return "Saved.";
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

/** Build the PDF and check it. An existing report is kept if the PDF came out the same. */
async function buildPdf(versionId: number): Promise<void> {
  const params = { path: { version_id: versionId } };
  await unwrap(api.POST("/api/resumes/{version_id}/compile", { params }));
  const version = await unwrap(api.GET("/api/resumes/versions/{version_id}", { params }));
  if (!version.has_ats_report) {
    await unwrap(api.POST("/api/resumes/{version_id}/ats-test", { params, body: { jd_text: null } }));
  }
}

/** Save the master as it is, or a reviewed tailoring proposal, as a version ready to send. */
export async function createVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  return saveAndOpen(async () => {
    const tailored = text(form, "tailored_json");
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
    // installed), its page offers to build it again and shows the reason.
    await buildPdf(created.id).catch(() => undefined);
    return `/versions/${created.id}`;
  });
}

export async function compileVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  return save(async () => {
    await buildPdf(id(form, "version_id"));
    return "Compiled and tested.";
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
    return "Tested.";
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
