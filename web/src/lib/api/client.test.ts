import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ApiError, BackendUnreachableError, describeError, unwrap } from "./client";

describe("describeError", () => {
  it("reads Stint ErrorBody messages and FastAPI string details", () => {
    expect(describeError({ message: "Tailoring rejected" }, 422)).toBe("Tailoring rejected");
    expect(describeError({ detail: "Not found" }, 404)).toBe("Not found");
  });

  it("flattens FastAPI validation errors without the leading body segment", () => {
    const body = {
      detail: [
        { loc: ["body", "structured_json", "basics", "email"], msg: "value is not a valid email" },
        { loc: ["body", "name"], msg: "Field required" },
      ],
    };
    expect(describeError(body, 422)).toBe(
      "structured_json.basics.email: value is not a valid email; name: Field required",
    );
  });

  it("surfaces structured guardrail violations and install hints", () => {
    const withViolations = {
      message: "Tailoring rejected",
      detail: {
        violations: [
          { path: "experience[0].highlights[0]", message: "claims Rust, which the master lacks" },
        ],
      },
    };
    expect(describeError(withViolations, 422)).toContain("claims Rust, which the master lacks");

    const withHint = {
      message: "Typst is not installed.",
      detail: { install_hint: "brew install typst" },
    };
    expect(describeError(withHint, 503)).toBe("Typst is not installed. (brew install typst)");
  });

  it("falls back to the HTTP status when no message is present", () => {
    expect(describeError(null, 500)).toBe("Request failed with status 500");
    expect(describeError({}, 503)).toBe("Request failed with status 503");
  });
});

describe("unwrap", () => {
  it("returns data on an ok response", async () => {
    const data = await unwrap(
      Promise.resolve({ data: { ok: true }, response: new Response(null, { status: 200 }) }),
    );
    expect(data).toEqual({ ok: true });
  });

  it("throws ApiError with parsed message on non-ok responses", async () => {
    await expect(
      unwrap(
        Promise.resolve({
          error: { message: "Cannot delete linked master" },
          response: new Response(null, { status: 409 }),
        }),
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 409,
      message: "Cannot delete linked master",
    } satisfies Partial<ApiError>);
  });

  it("wraps fetch rejections as BackendUnreachableError", async () => {
    await expect(unwrap(Promise.reject(new TypeError("fetch failed")))).rejects.toBeInstanceOf(
      BackendUnreachableError,
    );
  });
});
