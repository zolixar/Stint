import { beforeEach, describe, expect, it, vi } from "vitest";

const { refresh, setCookie, deleteCookie, answer } = vi.hoisted(() => {
  const answer = vi.fn<(request: Request) => Promise<Response>>();
  globalThis.fetch = ((request: Request) => answer(request)) as typeof fetch; // the client keeps the first one
  return { refresh: vi.fn(), setCookie: vi.fn(), deleteCookie: vi.fn(), answer };
});
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh, revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: setCookie, delete: deleteCookie }) }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`went to ${path}`);
  },
}));

import * as actions from "./actions";

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];

/** Answer the backend's routes, by "METHOD /path". */
function backend(routes: Record<string, { status?: number; json?: unknown }>) {
  calls = [];
  answer.mockImplementation(async (request) => {
    const { pathname } = new URL(request.url);
    const raw = await request.text();
    calls.push({ method: request.method, path: pathname, body: raw ? JSON.parse(raw) : null });
    const { status = 200, json = {} } = routes[`${request.method} ${pathname}`] ?? { status: 404 };
    return status === 204 ? new Response(null, { status }) : Response.json(json, { status });
  });
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => vi.clearAllMocks());

describe("follow-up dates", () => {
  const save = (day: string) =>
    actions.updateApplication(null, form({ application_id: "1", next_follow_up_at: day }));

  it("saves nine in the morning on this machine, and clears an empty date", async () => {
    backend({ "PATCH /api/applications/1": {} });
    expect(await save("2027-02-28")).toEqual({ ok: "Saved." });
    expect(calls[0].body).toEqual({ next_follow_up_at: new Date(2027, 1, 28, 9).toISOString() });
    await save("");
    expect(calls[1].body).toEqual({ next_follow_up_at: null });
  });

  it("refuses days that don't exist instead of rolling over to the next month", async () => {
    backend({});
    for (const day of ["2027-02-31", "2027-02-29", "2027-13-01", "tomorrow", "20270101"]) {
      expect(await save(day), day).toEqual({ error: "Choose a date from the calendar." });
    }
    expect(calls).toEqual([]);
  });

  it("counts the shortcuts in days, and zero as no reminder", async () => {
    backend({ "PATCH /api/applications/1": {} });
    await actions.updateApplication(null, form({ application_id: "1", remind_in: "0" }));
    expect(calls[0].body).toEqual({ next_follow_up_at: null });
  });
});

describe("building the PDF", () => {
  const COMPILE = "POST /api/resumes/7/compile";
  const VERSION = "GET /api/resumes/versions/7";
  const CHECK = "POST /api/resumes/7/ats-test";

  it("shows a PDF that was built even when it couldn't be checked", async () => {
    backend({
      [COMPILE]: {},
      [VERSION]: { json: { has_ats_report: false } },
      [CHECK]: { status: 500, json: { message: "The check broke." } },
    });
    const state = await actions.compileVersion(null, form({ version_id: "7" }));
    expect(state).toEqual({ ok: "The PDF is ready, but Stint couldn't check it: The check broke." });
    expect(deleteCookie).toHaveBeenCalledWith({ name: "stint-build-problem", path: "/versions/7" });
    expect(refresh).toHaveBeenCalled();
  });

  it("clamps oversized build-problem messages before storing them in a cookie", async () => {
    const huge = "é".repeat(1200);
    backend({
      "POST /api/resumes/versions": { json: { id: 8 } },
      "POST /api/resumes/8/compile": { status: 422, json: { message: huge } },
    });
    const made = actions.createVersion(null, form({ master_id: "1", tailored_json: '{"a":1}' }));
    await expect(made).rejects.toThrow("went to /versions/8");
    const savedValue = setCookie.mock.calls[0][1] as string;
    expect(Buffer.byteLength(encodeURIComponent(savedValue))).toBeLessThanOrEqual(1000);
    expect(savedValue.endsWith("…")).toBe(true);
  });

  it("takes the reason along to the page of a new version", async () => {
    backend({
      "POST /api/resumes/versions": { json: { id: 7 } },
      [COMPILE]: { status: 422, json: { message: "Typst could not compile this resume." } },
    });
    const made = actions.createVersion(null, form({ master_id: "1", tailored_json: '{"a":1}' }));
    await expect(made).rejects.toThrow("went to /versions/7");
    expect(setCookie).toHaveBeenCalledWith(
      "stint-build-problem",
      "Typst could not compile this resume.",
      expect.objectContaining({ path: "/versions/7", httpOnly: true }),
    );
    expect(calls[0].body).toMatchObject({ master_id: 1, tailored_json: { a: 1 } });
  });

  it("can save the full resume instead of the proposal beside it", async () => {
    backend({
      "POST /api/resumes/versions": { json: { id: 7 } },
      [COMPILE]: {},
      [VERSION]: { json: { has_ats_report: true } },
    });
    const fields = { master_id: "1", tailored_json: '{"a":1}', unchanged: "1" };
    await expect(actions.createVersion(null, form(fields))).rejects.toThrow("went to /versions/7");
    expect(calls[0].body).toMatchObject({ tailored_json: null });
    expect(setCookie).not.toHaveBeenCalled();
  });
});

describe("the API key", () => {
  it("is removed by its own action and never by saving", async () => {
    backend({
      "PUT /api/system/tailoring": { json: { key_checked: false, openai_host: null } },
      "DELETE /api/system/tailoring/key": { status: 204 },
    });
    const saved = await actions.chooseTailoring(null, form({ provider: "openai", forget_key: "1" }));
    expect(saved?.ok).toContain("the API couldn't confirm your key");
    expect(calls.map((c) => c.method)).toEqual(["PUT"]);
    expect(await actions.forgetApiKey()).toEqual({ ok: "Key removed." });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/api/system/tailoring/key" });
  });
});

it("sends a first resume back to the guide, going by what there is after saving", async () => {
  backend({
    "POST /api/master-resumes": { json: { id: 3 } },
    "GET /api/system/workspace": { json: { resumes: 1, versions: 0 } },
  });
  const fields = { name: "Mine", structured_json: "{}" };
  await expect(actions.createMaster(null, form(fields))).rejects.toThrow("went to /");
  expect(await actions.createMaster(null, form({ structured_json: "{" }))).toMatchObject({
    error: expect.stringContaining("valid JSON"),
  });
});
