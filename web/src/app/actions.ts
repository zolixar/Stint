"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";

import { ApiError, api, unwrap } from "@/lib/api/client";
import { STATUS_LABEL, STATUSES, type ApplicationStatus, type Pairing } from "@/lib/api/types";
import { parsePositiveInt, plural, safeHttpUrl } from "@/lib/format";

/*
 * Every mutation in the UI goes through these server actions; the browser never talks to
 * the backend directly except to load a PDF. Stint is single-user and bound to localhost,
 * so there is no auth layer here, but every input is still validated before it's sent.
 */

export type ActionState = { error?: string; ok?: string } | null;

function text(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function id(form: FormData, key: string): number {
  const raw = form.get(key);
  const parsed = typeof raw === "string" ? parsePositiveInt(raw.trim()) : null;
  if (parsed === null) throw new Error(`Invalid ${key}.`);
  return parsed;
}

function optionalId(form: FormData, key: string): number | null {
  const raw = text(form, key);
  if (!raw) return null;
  const parsed = parsePositiveInt(raw);
  if (parsed === null) throw new Error(`Invalid ${key}.`);
  return parsed;
}

function status(form: FormData): ApplicationStatus | undefined {
  const s = text(form, "status");
  return s && (STATUSES as string[]).includes(s) ? (s as ApplicationStatus) : undefined;
}

/** `<input type="date">` gives YYYY-MM-DD; store 9am local time on this machine. */
function dateAt9(value: string | undefined): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Choose a valid date (YYYY-MM-DD).");
  const dt = new Date(`${value}T09:00:00`);
  if (Number.isNaN(dt.getTime())) throw new Error("Choose a valid date.");
  return dt.toISOString();
}

function validatedUrl(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = safeHttpUrl(value);
  if (!parsed) throw new Error("Enter a full http:// or https:// URL.");
  return parsed.toString();
}

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

// --------------------------------------------------------------------------- applications

export async function createApplication(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const company = text(form, "company");
  const role = text(form, "role");
  if (!company || !role) return { error: "Company and role are both needed." };
  let newId: number;
  try {
    const created = await unwrap(
      api.POST("/api/applications", {
        body: {
          company,
          role,
          status: status(form) ?? "Saved",
          job_url: validatedUrl(text(form, "job_url")),
          archived_jd_markdown: text(form, "archived_jd_markdown") ?? null,
        },
      }),
    );
    newId = created.id;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/applications/${newId}`);
}

export async function setApplicationStatus(form: FormData): Promise<ActionState> {
  try {
    const next = status(form);
    if (!next) return { error: "Invalid application stage." };
    await unwrap(
      api.PATCH("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
        body: { status: next },
      }),
    );
    refresh();
    return null;
  } catch (err) {
    return { error: message(err) };
  }
}

export async function updateApplication(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const body: Record<string, string | null> = {};
    if (form.has("company")) {
      const company = text(form, "company");
      if (!company) return { error: "Company name can't be empty." };
      body.company = company;
    }
    if (form.has("role")) {
      const role = text(form, "role");
      if (!role) return { error: "Role can't be empty." };
      body.role = role;
    }
    if (form.has("next_follow_up_at")) {
      body.next_follow_up_at = dateAt9(text(form, "next_follow_up_at"));
    }
    if (form.has("job_url")) body.job_url = validatedUrl(text(form, "job_url"));
    if (form.has("archived_jd_markdown")) {
      body.archived_jd_markdown = text(form, "archived_jd_markdown") ?? null;
    }
    await unwrap(
      api.PATCH("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
        body,
      }),
    );
    refresh();
    return { ok: "Saved." };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function deleteApplication(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.DELETE("/api/applications/{application_id}", {
        params: { path: { application_id: id(form, "application_id") } },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/");
}

// --------------------------------------------------------------------------- resumes

export async function createMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  const name = text(form, "name") ?? "Master";
  const raw = text(form, "structured_json");
  if (!raw) return { error: "Paste your resume JSON first." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { error: `That isn't valid JSON: ${message(err)}` };
  }
  let newId: number;
  try {
    const created = await unwrap(
      api.POST("/api/master-resumes", {
        // The backend validates the shape strictly and reports every problem.
        body: { name, structured_json: parsed as never },
      }),
    );
    newId = created.id;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/resumes/${newId}`);
}

export async function updateMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  const name = text(form, "name");
  const raw = text(form, "structured_json");
  if (!name) return { error: "Give the master resume a name." };
  if (!raw) return { error: "Resume JSON can't be empty." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { error: `That isn't valid JSON: ${message(err)}` };
  }
  try {
    await unwrap(
      api.PUT("/api/master-resumes/{master_id}", {
        params: { path: { master_id: id(form, "master_id") } },
        body: { name, structured_json: parsed as never },
      }),
    );
    refresh();
    return { ok: "Saved." };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function deleteMaster(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.DELETE("/api/master-resumes/{master_id}", {
        params: { path: { master_id: id(form, "master_id") } },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect("/resumes");
}

export async function createVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId: number;
  try {
    const created = await unwrap(
      api.POST("/api/resumes/versions", {
        body: {
          master_id: id(form, "master_id"),
          job_application_id: optionalId(form, "job_application_id"),
        },
      }),
    );
    newId = created.id;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/versions/${newId}`);
}

export async function compileVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.POST("/api/resumes/{version_id}/compile", {
        params: { path: { version_id: id(form, "version_id") } },
      }),
    );
    refresh();
    return { ok: "Compiled." };
  } catch (err) {
    if (err instanceof ApiError && err.body && typeof err.body === "object") {
      const detail = (err.body as { detail?: { diagnostics?: string } }).detail;
      if (detail?.diagnostics) return { error: `${err.message}\n\n${detail.diagnostics}` };
    }
    return { error: message(err) };
  }
}

export async function runAtsTest(_prev: ActionState, form: FormData): Promise<ActionState> {
  let versionId: number;
  try {
    versionId = id(form, "version_id");
    await unwrap(
      api.POST("/api/resumes/{version_id}/ats-test", {
        params: { path: { version_id: versionId } },
        body: { jd_text: text(form, "jd_text") ?? null },
      }),
    );
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/versions/${versionId}?tab=ats`);
}

// --------------------------------------------------------------------------- Phase 3

export async function snapshotListing(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.POST("/api/applications/{application_id}/snapshot", {
        params: { path: { application_id: id(form, "application_id") } },
        body: { url: validatedUrl(text(form, "url")), use_as_description: null },
      }),
    );
    refresh();
    return { ok: "Snapshot saved." };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function refreshGitHubMatches(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.GET("/api/applications/{application_id}/github-matches", {
        params: {
          path: { application_id: id(form, "application_id") },
          query: { refresh: true },
        },
      }),
    );
    refresh();
    return { ok: "Refreshed." };
  } catch (err) {
    return { error: message(err) };
  }
}

/**
 * Save a reviewed tailoring proposal as a version. Edits the user unticked are put back to
 * the master's wording first; the backend re-checks everything against its guardrails.
 */
export async function saveTailoredVersion(_prev: ActionState, form: FormData): Promise<ActionState> {
  let newId: number;
  try {
    const tailored = JSON.parse(String(form.get("tailored_json"))) as {
      basics?: { summary?: string | null };
      experience?: { highlights?: { id: string; text: string }[] }[];
      projects?: { highlights?: { id: string; text: string }[] }[];
    };
    const edits = JSON.parse(String(form.get("edits"))) as {
      path: string;
      bullet_id: string | null;
      before: string;
    }[];
    if (!tailored || typeof tailored !== "object" || !Array.isArray(edits)) {
      return { error: "The proposal couldn't be read; run tailoring again." };
    }
    const accepted = new Set(form.getAll("accept").map(String));
    for (const edit of edits) {
      if (accepted.has(edit.path)) continue;
      if (edit.path === "basics.summary" && tailored.basics) {
        tailored.basics.summary = edit.before;
        continue;
      }
      for (const entry of [...(tailored.experience ?? []), ...(tailored.projects ?? [])]) {
        for (const bullet of entry.highlights ?? []) {
          if (bullet.id === edit.bullet_id) bullet.text = edit.before;
        }
      }
    }
    const created = await unwrap(
      api.POST("/api/resumes/versions", {
        body: {
          master_id: id(form, "master_id"),
          job_application_id: id(form, "job_application_id"),
          tailored_json: tailored as never,
        },
      }),
    );
    newId = created.id;
  } catch (err) {
    return { error: message(err) };
  }
  redirect(`/versions/${newId}`);
}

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
  try {
    const provider = text(form, "provider");
    if (provider !== "gmail" && provider !== "outlook") return { error: "Invalid provider." };
    await unwrap(api.POST("/api/email/{provider}/disconnect", { params: { path: { provider } } }));
    refresh();
    return null;
  } catch (err) {
    return { error: message(err) };
  }
}

export type SyncState = { error?: string; summary?: string } | null;

export async function syncEmail(_prev: SyncState, form: FormData): Promise<SyncState> {
  const rawDays = text(form, "days");
  const parsed = rawDays ? Number(rawDays) : 30;
  const days = Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 30;
  try {
    const reports = await unwrap(
      api.POST("/api/email/sync", { body: { days, provider: null } }),
    );
    refresh();
    if (reports.length === 0) return { error: "No mail account is connected." };
    const failed = reports.filter((r) => r.error);
    if (failed.length === reports.length) return { error: failed.map((r) => r.error).join(" ") };
    const changes = reports.flatMap((r) => r.changes);
    const relevant = reports.reduce((n, r) => n + r.relevant, 0);
    const scanned = reports.reduce((n, r) => n + r.scanned, 0);
    const moved = changes
      .map((c) => `${c.company} to ${STATUS_LABEL[c.to_status as ApplicationStatus] ?? c.to_status}`)
      .join(", ");
    return {
      summary:
        `Read ${plural(scanned, "email")}, ${relevant} about applications.` +
        (changes.length ? ` Moved ${moved}.` : " No stage changes."),
      error: failed.length ? failed.map((r) => r.error).join(" ") : undefined,
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function assignEmail(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.PATCH("/api/email/events/{event_id}", {
        params: { path: { event_id: id(form, "event_id") } },
        body: { job_application_id: id(form, "job_application_id") },
      }),
    );
    refresh();
    return { ok: "Linked." };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function scanLibrary(): Promise<ActionState> {
  try {
    const added = await unwrap(api.POST("/api/library/scan"));
    refresh();
    return {
      ok: added.length ? `Found ${plural(added.length, "new PDF")}.` : "No new PDFs found.",
    };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function linkLibraryFile(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await unwrap(
      api.PATCH("/api/library/files/{file_id}", {
        params: { path: { file_id: id(form, "file_id") } },
        body: { job_application_id: optionalId(form, "job_application_id") },
      }),
    );
    refresh();
    return { ok: "Saved." };
  } catch (err) {
    return { error: message(err) };
  }
}

// --------------------------------------------------------------------------- phone

export async function setPhoneAccess(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const res = await unwrap(
      api.PUT("/api/mobile", { body: { enabled: text(form, "enabled") === "true" } }),
    );
    refresh();
    if (res.error) return { error: res.error };
    return null;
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
  try {
    await unwrap(
      api.DELETE("/api/mobile/devices/{device_id}", {
        params: { path: { device_id: id(form, "device_id") } },
      }),
    );
    refresh();
    return null;
  } catch (err) {
    return { error: message(err) };
  }
}
