import type { ReactNode } from "react";

import type { ATSReport, EngineResult, Flag } from "@/lib/api/types";
import { formatTime, plural } from "@/lib/format";

/*
 * What real programs read from the PDF. No scores: the text each one gets, the checks run
 * against it, and the problems found, in plain words.
 */

const ENGINE_LABEL: Record<EngineResult["engine"], string> = {
  pypdf: "pypdf",
  pdfplumber: "pdfplumber",
  pdftotext: "pdftotext (poppler)",
};

const SEVERITY_ORDER: Flag["severity"][] = ["error", "warning", "info"];
const SEVERITY_LABEL: Record<Flag["severity"], string> = {
  error: "Problem",
  warning: "Check",
  info: "Note",
};
const SEVERITY_PILL: Record<Flag["severity"], string> = {
  error: "pill pill-red",
  warning: "pill pill-amber",
  info: "pill",
};

const CASE_SENSITIVE_TERMS = new Set([
  "rest",
  "rag",
  "go",
  "c",
  "r",
  "s3",
  "ai",
  "ci",
  "ml",
  "qa",
  "ui",
  "ux",
  "os",
  "db",
  "io",
  "vm",
  "ip",
  "id",
  "pr",
  "pm",
  "bi",
  "vr",
  "ar",
  "xr",
]);

function needsExactCase(term: string): boolean {
  return CASE_SENSITIVE_TERMS.has(term.toLowerCase()) || (term.length <= 2 && /^[a-z]+$/i.test(term));
}

export function AtsInspector({ report }: { report: ATSReport }) {
  const ok = report.engines.filter((e) => e.status === "ok");
  const flags = mergeFlags(report.flags).sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const errors = flags.filter((f) => f.severity === "error");
  const total = ok[0]?.bullets?.total ?? 0;
  const passed = report.passed && ok.length > 0;

  const verdict =
    ok.length === 0
      ? "No program could read this PDF"
      : report.passed
        ? "Software can read this PDF"
        : `Software may misread this PDF: ${plural(errors.length, "problem")}`;

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="verdict"
        className={`card-glass p-6 ${passed ? "card-glass-accent" : "card-glass-danger"}`}
      >
        <div className="flex items-start gap-3.5">
          <span
            className="icon-tile mt-0.5"
            style={{ "--tile-c": passed ? "var(--green)" : "var(--red)" } as React.CSSProperties}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2.2]">
              {passed ? (
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6 6 18" />
              )}
            </svg>
          </span>
          <div>
            <h2 id="verdict" className={`heading-section ${passed ? "" : "text-red-pencil"}`}>
              {verdict}
            </h2>
            <p className="mt-1.5 max-w-prose text-sm text-ink-muted">
              Companies often run resumes through an applicant tracking system (ATS), which first turns the
              PDF into plain text. Stint did the same with{" "}
              {plural(ok.length, "program")}
              {passed && total > 0
                ? `, and ${ok.length === 1 ? "it" : "each"} got back ${total === 1 ? "your bullet" : `all ${total} bullets in the right order`}`
                : ""}
              . Checked <span className="tabular">{formatTime(report.generated_at)}</span>.
            </p>
          </div>
        </div>

        {flags.length > 0 && (
          <ul className="mt-5 divide-y divide-hair-soft border-t border-hair-soft pt-3">
            {flags.map((f, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-3 py-2.5 text-sm">
                <span className={SEVERITY_PILL[f.severity]}>{SEVERITY_LABEL[f.severity]}</span>
                <span className="min-w-0 flex-1 text-ink">
                  {f.message}
                  {f.engines.length > 0 && (
                    <span className="text-ink-muted">
                      {" "}
                      (
                      {ok.length > 1 && f.engines.length === ok.length
                        ? "every program"
                        : f.engines.join(", ")}
                      )
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <EngineMatrix engines={report.engines} />
      <Keywords engines={ok} />
      <RawText engines={report.engines} />
      <Fonts report={report} />
    </div>
  );
}

/** The same finding from several programs reads once, naming every one that hit it. */
function mergeFlags(flags: Flag[]): Flag[] {
  const merged = new Map<string, Flag>();
  for (const f of flags) {
    const key = `${f.severity}|${f.code}|${f.message}`;
    const seen = merged.get(key);
    if (seen) seen.engines = [...new Set([...seen.engines, ...f.engines])];
    else merged.set(key, { ...f, engines: [...new Set(f.engines)] });
  }
  return [...merged.values()];
}

function EngineMatrix({ engines }: { engines: EngineResult[] }) {
  const rows: { label: string; cell: (e: EngineResult) => ReactNode }[] = [
    { label: "Characters read", cell: (e) => <span className="tabular">{e.char_count.toLocaleString("en-US")}</span> },
    {
      label: "Bullets read",
      cell: (e) => {
        const b = e.bullets!;
        const good = b.exact + b.spacing_only;
        return (
          <>
            <span className={`tabular font-semibold ${good < b.total ? "text-red-pencil" : "text-brand-lift"}`}>
              {good} of {b.total}
            </span>
            {b.spacing_only > 0 && (
              <span className="block text-xs text-amber">{b.spacing_only} with broken spacing</span>
            )}
            {b.checks
              .filter((c) => c.level === "missing")
              .map((c) => (
                <span key={c.id} className="block text-xs text-red-pencil" title={c.text}>
                  {Math.round(c.best_overlap * 100)}% of “{c.text.split(" ").slice(0, 5).join(" ")}…”
                </span>
              ))}
          </>
        );
      },
    },
    {
      label: "Reading order",
      cell: (e) =>
        e.reading_order!.in_order ? (
          <span className="text-brand-lift">Same as your resume</span>
        ) : (
          <span className="text-red-pencil">
            {plural(e.reading_order!.out_of_order_ids.length, "bullet")} out of order
          </span>
        ),
    },
    {
      label: "Contact details",
      cell: (e) => {
        const bad = e.contact.filter((c) => c.level !== "exact");
        return bad.length === 0 ? (
          `All ${e.contact.length} readable`
        ) : (
          <>
            {bad.map((c) => (
              <span key={c.field} className={`block ${c.level === "missing" ? "text-red-pencil" : "text-amber"}`}>
                {c.field.replace("profile:", "")} {c.level === "missing" ? "missing" : "with broken spacing"}
              </span>
            ))}
          </>
        );
      },
    },
    {
      label: "Broken characters",
      cell: (e) =>
        e.glyph_issues.length === 0 ? (
          "None"
        ) : (
          <span className="text-red-pencil">
            {e.glyph_issues.map((g) => `${g.count} ${g.kind.replaceAll("_", " ")}`).join(", ")}
          </span>
        ),
    },
    {
      label: "Job keywords found",
      cell: (e) =>
        e.keyword_coverage ? (
          <span className="tabular">
            {e.keyword_coverage.matched.length} of {e.keyword_coverage.jd_keywords.length}
          </span>
        ) : (
          <span className="text-ink-faint">No job description</span>
        ),
    },
  ];

  return (
    <section aria-labelledby="engines" className="card-glass p-6">
      <h2 id="engines" className="heading-section">
        Check by check
      </h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hair">
              <th scope="col" className="w-44 py-2.5 pr-4 font-normal text-ink-muted">
                <span className="sr-only">Check</span>
              </th>
              {engines.map((e) => (
                <th key={e.engine} scope="col" className="py-2.5 pr-4 font-display font-semibold text-ink">
                  {ENGINE_LABEL[e.engine]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hair-soft">
            {rows.map((row) => (
              <tr key={row.label} className="align-top">
                <th scope="row" className="py-3 pr-4 font-medium text-ink-muted">
                  {row.label}
                </th>
                {engines.map((e) => (
                  <td key={e.engine} className="py-3 pr-4">
                    {e.status === "ok" ? (
                      row.cell(e)
                    ) : (
                      <span className="text-ink-faint">{e.status === "skipped" ? "Not installed" : "Failed"}</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Keywords({ engines }: { engines: EngineResult[] }) {
  const sourceEngine = engines.find((e) => e.keyword_coverage);
  const kc = sourceEngine?.keyword_coverage;
  if (!sourceEngine || !kc || kc.jd_keywords.length === 0) return null;
  const counts = new Set(
    engines.filter((e) => e.keyword_coverage).map((e) => e.keyword_coverage!.matched.length),
  );
  return (
    <section aria-labelledby="keywords" className="card-glass max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="keywords" className="heading-section">
          Words the job uses
        </h2>
        <span className="pill pill-green tabular">
          {kc.matched.length} / {kc.jd_keywords.length}
        </span>
      </div>
      <p className="mt-1.5 text-sm text-ink-muted">
        Technical terms and skills in the {kc.jd_source === "job_application" ? "saved" : "pasted"} job
        description, looked up word for word in your PDF.
        {counts.size > 1 && (
          <span className="text-amber"> The programs found different ones; compare their text below.</span>
        )}
      </p>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-[8.5rem_1fr]">
        <dt className="eyebrow pt-1">In the PDF</dt>
        <dd className="flex flex-wrap gap-1.5">
          {kc.matched.length ? (
            kc.matched.map((kw) => (
              <span key={kw} className="pill pill-green">
                {kw}
              </span>
            ))
          ) : (
            <span className="text-ink-muted">None</span>
          )}
        </dd>
        <dt className="eyebrow pt-1">Not in the PDF</dt>
        <dd className="flex flex-wrap gap-1.5">
          {kc.missing.length ? (
            kc.missing.map((kw) => (
              <span key={kw} className="pill pill-red">
                {kw}
              </span>
            ))
          ) : (
            <span className="text-ink-muted">None</span>
          )}
        </dd>
      </dl>
      {kc.missing.length > 0 && (
        <p className="mt-4 text-xs text-ink-muted">
          Done one of the missing ones for real? Add it to your full resume first. A version can&apos;t
          claim anything your resume doesn&apos;t.
        </p>
      )}
    </section>
  );
}

/**
 * Highlight matched technical terms with the same token boundaries and acronym case sensitivity
 * as backend `term_pattern`.
 */
export function highlightKeywords(raw: string, terms: string[]): ReactNode[] {
  if (terms.length === 0) return [raw];
  const sorted = [...new Set(terms)].sort((a, b) => b.length - a.length);
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const spans: { start: number; end: number }[] = [];
  for (const term of sorted) {
    const flags = needsExactCase(term) ? "g" : "gi";
    const re = new RegExp(`(?<![\\w+#.])${escape(term)}(?![\\w+#])`, flags);
    for (const m of raw.matchAll(re)) {
      if (m.index !== undefined) spans.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  if (spans.length === 0) return [raw];
  spans.sort((a, b) => a.start - b.start || b.end - a.end);

  const merged: { start: number; end: number }[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (!last || s.start >= last.end) merged.push(s);
    else if (s.end > last.end) last.end = s.end;
  }

  const out: ReactNode[] = [];
  let pos = 0;
  for (let i = 0; i < merged.length; i++) {
    const { start, end } = merged[i];
    if (start > pos) out.push(raw.slice(pos, start));
    out.push(
      <mark key={i} className="bg-blue-wash text-blue-pencil">
        {raw.slice(start, end)}
      </mark>,
    );
    pos = end;
  }
  if (pos < raw.length) out.push(raw.slice(pos));
  return out;
}

function RawText({ engines }: { engines: EngineResult[] }) {
  return (
    <section aria-labelledby="raw" className="card-glass p-6">
      <h2 id="raw" className="heading-section">
        What the programs read
      </h2>
      <p className="mt-1.5 max-w-prose text-sm text-ink-muted">
        The text exactly as each one got it from the PDF, line breaks included. Words the job uses are
        highlighted.
      </p>
      <div className="mt-5 grid gap-4 2xl:grid-cols-3">
        {engines.map((e) => (
          <figure key={e.engine} className="min-w-0">
            <figcaption className="mb-2 flex items-center justify-between text-xs">
              <span className="font-display font-semibold text-ink">{ENGINE_LABEL[e.engine]}</span>
              <span className="pill tabular">
                {e.status === "ok" ? `${e.char_count.toLocaleString("en-US")} chars` : e.status}
              </span>
            </figcaption>
            {e.status === "ok" ? (
              <pre
                tabIndex={0}
                aria-label={`Text extracted by ${e.engine}`}
                className="showcase-well h-80 overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre text-[#E5E7EB] 2xl:h-[34rem]"
              >
                {highlightKeywords(e.raw_text, e.keyword_coverage?.matched ?? [])}
              </pre>
            ) : (
              <p className="rounded-[16px] border border-dashed border-hair p-4 text-sm text-ink-muted">
                {e.detail}
              </p>
            )}
          </figure>
        ))}
      </div>
    </section>
  );
}

function Fonts({ report }: { report: ATSReport }) {
  if (report.fonts.length === 0) return null;
  return (
    <details className="card-glass max-w-3xl p-6">
      <summary className="cursor-pointer font-display text-base font-semibold text-ink">
        Fonts in the PDF <span className="ml-2 pill tabular">{report.fonts.length}</span>
      </summary>
      <table className="mt-4 w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-hair text-ink-muted">
            <th scope="col" className="py-2 pr-4 font-display font-semibold">Font</th>
            <th scope="col" className="py-2 pr-4 font-display font-semibold">Included in the file</th>
            <th scope="col" className="py-2 font-display font-semibold">Letters</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hair-soft">
          {report.fonts.map((f) => (
            <tr key={`${f.name}-${f.subtype}`}>
              <td className="py-2.5 pr-4 font-mono text-xs">{f.name.replace(/^[A-Z]{6}\+/, "")}</td>
              <td className="py-2.5 pr-4">{f.embedded ? "Yes" : "No"}</td>
              <td className={`py-2.5 ${f.has_to_unicode ? "text-brand-lift" : "text-red-pencil"}`}>
                {f.has_to_unicode ? "Readable" : "May come out garbled"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
