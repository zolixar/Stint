import "server-only";

import createClient from "openapi-fetch";
import { cache } from "react";

import type { paths } from "./schema";

/** Stint's local FastAPI backend handles all configured model requests. */
const API_URL = process.env.STINT_API_URL ?? "http://127.0.0.1:8000";

export const api = createClient<paths>({ baseUrl: API_URL, cache: "no-store" });

/*
 * These are asked for by a page and by its title, or by the layout too. `cache` answers the second
 * time from the first, for as long as one page is being made. After a change, ask `api` itself.
 */

export const getApplication = cache((id: number) =>
  api.GET("/api/applications/{application_id}", { params: { path: { application_id: id } } }),
);

export const getMaster = cache((id: number) =>
  api.GET("/api/master-resumes/{master_id}", { params: { path: { master_id: id } } }),
);

/** What there is so far: enough to know whether someone is just starting. */
export const getWorkspace = cache(() => api.GET("/api/system/workspace"));

/** Against the version made for this job, or against one resume when `masterId` names it. */
export const getBrief = cache((id: number, masterId?: number) =>
  api.GET("/api/applications/{application_id}/brief", {
    params: { path: { application_id: id }, query: { master_id: masterId } },
  }),
);

export class BackendUnreachableError extends Error {
  constructor(cause: unknown) {
    super("Stint's engine isn't answering. Quit Stint and open it again.", { cause });
    this.name = "BackendUnreachableError";
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ValidationItem = { loc?: (string | number)[]; msg?: string };
type ViolationItem = { path?: string; message?: string };

/** Turn any backend error body (ours or FastAPI's validation errors) into readable text. */
export function describeError(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.message === "string") {
      const detail = b.detail && typeof b.detail === "object" ? (b.detail as Record<string, unknown>) : null;
      if (detail) {
        if (typeof detail.diagnostics === "string") return `${b.message}\n\n${detail.diagnostics}`;
        if (Array.isArray(detail.violations) && detail.violations.length > 0) {
          const lines = (detail.violations as ViolationItem[])
            .slice(0, 6)
            .map((v) => (v.path ? `${v.path}: ${v.message ?? "invalid"}` : (v.message ?? "invalid")));
          return `${b.message}\n${lines.join("\n")}`;
        }
        const hint =
          typeof detail.install_hint === "string"
            ? detail.install_hint
            : typeof detail.hint === "string"
              ? detail.hint
              : null;
        if (hint && !b.message.includes(hint)) return `${b.message} (${hint})`;
      }
      return b.message;
    }
    if (typeof b.detail === "string") return b.detail;
    if (Array.isArray(b.detail)) {
      return (b.detail as ValidationItem[])
        .map((d) => `${(d.loc ?? []).filter((p) => p !== "body").join(".")}: ${d.msg ?? "invalid"}`)
        .join("; ");
    }
  }
  return `Request failed with status ${status}`;
}

export type ApiResult<T> = { data?: T; error?: unknown; response: Response };

/** Await an openapi-fetch call and return its data, or throw a typed, readable error. */
export async function unwrap<T>(call: Promise<ApiResult<T>>): Promise<T> {
  let result: ApiResult<T>;
  try {
    result = await call;
  } catch (err) {
    throw new BackendUnreachableError(err);
  }
  if (result.error !== undefined || !result.response.ok) {
    const status = result.response.status;
    throw new ApiError(describeError(result.error, status), status, result.error);
  }
  return result.data as T;
}
