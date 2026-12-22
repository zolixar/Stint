import "server-only";

import createClient from "openapi-fetch";

import type { paths } from "./schema";

/** Stint's local FastAPI backend handles all configured model requests. */
export const API_URL = process.env.STINT_API_URL ?? "http://127.0.0.1:8000";

export const api = createClient<paths>({ baseUrl: API_URL, cache: "no-store" });

export class BackendUnreachableError extends Error {
  constructor(cause: unknown) {
    super(
      `Can't reach the Stint backend at ${API_URL}. Start it with: ` +
        "cd backend && .venv/bin/uvicorn app.main:app --reload --no-access-log",
      { cause },
    );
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

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Await an openapi-fetch call and return its data, or throw a typed, readable error. */
export async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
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
