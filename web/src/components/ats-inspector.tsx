import type { ReactNode } from "react";

import { Chip } from "@/components/chip";
import type { ATSReport, EngineResult, Flag } from "@/lib/api/types";
import { formatTime, listJoin, plural } from "@/lib/format";
import { keywordPattern } from "@/lib/keywords";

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

export function AtsInspector({ report }: { report: ATSReport }) {
  const ok = report.engines.filter((e) => e.status === "ok");
  // The words the job uses have a section of their own. They say nothing about the file.
  const flags = mergeFlags(report.flags.filter((f) => f.code !== "keywords_missing")).sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const errors = flags.filter((f) => f.severity === "error");
  const warnings = flags.filter((f) => f.severity === "warning");
  const total = ok[0]?.bullets?.total ?? 0;
  const passed = report.passed && ok.length > 0;
  const whole = ok.every((e) => e.bullets?.exact === total && e.reading_order?.in_order);
  const source = ok.find((e) => e.keyword_coverage)?.keyword_coverage?.jd_source;
  const not = (status: EngineResult["status"]) =>
    report.engines.filter((e) => e.status === status).map((e) => ENGINE_LABEL[e.engine]);
  const skipped = not("skipped");
  const failed = not("error");

  const verdict =
    ok.length === 0
      ? "No program could read this PDF"
      : errors.length > 0
        ? `Software may misread this PDF: ${plural(errors.length, "problem")}`
        : whole && total > 0
          ? `${plural(ok.length, "reader")} recovered ${total === 1 ? "your bullet" : `all ${total} bullets in order`}`
          : warnings.length > 0
            ? `The text can be read, with ${plural(warnings.length, "warning")}`
            : `${plural(ok.length, "reader")} could read the text`;

  return (
    <div className="space-y-6">
      <section aria-labelledby="verdict" className="card p-6">
        <div className="flex items-start gap-3.5">
          <span className="tile mt-0.5">
            <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[2.2]">
              {passed ? (
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6 6 18" />
              )}
            </svg>
          </span>
          <div>
            <h2 id="verdict" className={`title-card ${passed ? "" : "text-alert"}`}>
              {verdict}
            </h2>
            <p className="mt-1.5 max-w-prose text-sm text-ink-muted">
              Companies often run resumes through an applicant tracking system (ATS), which first turns the
              PDF into plain text. Stint did the same with {plural(ok.length, "program")} on this Mac. It can&apos;t
              tell how an employer&apos;s system rates you.
              {failed.length > 0 && ` ${listJoin(failed)} couldn't open the file.`}
              {skipped.length > 0 && ` ${listJoin(skipped)} isn't installed, so it was skipped.`}
            </p>
            <p className="mt-1.5 text-xs text-ink-muted tabular">
              Checked {formatTime(report.generated_at)}
              {source === "job_application"
                ? ", against the description saved with this job"
                : source === "request"
                  ? ", against a description you pasted"
                  : ", without a job description"}
              .
            </p>
          </div>
        </div>

        {flags.length > 0 && (
          <ul className="mt-5 divide-y divide-hairline border-t border-hairline pt-3">
            {flags.map((f, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-3 py-2.5 text-sm">
                <Chip mark={f.severity === "warning" ? "attention" : undefined} wrong={f.severity === "error"}>
                  {SEVERITY_LABEL[f.severity]}
                </Chip>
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

      <Keywords engines={ok} />

      <details open={!passed || warnings.length > 0 || failed.length > 0}>
        <summary className="title-section w-fit cursor-pointer">Technical details</summary>
        <div className="mt-4 space-y-6">
          <EngineMatrix engines={report.engines} />
          <RawText engines={report.engines} />
          <Fonts report={report} />
        </div>
      </details>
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
            <span className={`tabular font-semibold ${good < b.total ? "text-alert" : "text-ink"}`}>
              {good} of {b.total}
            </span>
            {b.spacing_only > 0 && (
              <span className="block text-xs text-ink">{b.spacing_only} with broken spacing</span>
            )}
            {b.checks
              .filter((c) => c.level === "missing")
              .map((c) => (
                <span key={c.id} className="block text-xs text-alert tabular" title={c.text}>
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
          <span className="text-ink">Same as your resume</span>
        ) : (
          <span className="text-alert tabular">
            {plural(e.reading_order!.out_of_order_ids.length, "bullet")} out of order
          </span>
        ),
    },
    {
      label: "Contact details",
      cell: (e) => {
        const bad = e.contact.filter((c) => c.level !== "exact");
        return bad.length === 0 ? (
          <span className="tabular">All {e.contact.length} readable</span>
        ) : (
          <>
            {bad.map((c) => (
              <span key={c.field} className={`block ${c.level === "missing" ? "text-alert" : "text-ink"}`}>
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
          <span className="text-alert tabular">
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
          <span className="text-ink-muted">No job description</span>
        ),
    },
  ];

  return (
    <section aria-labelledby="engines" className="card p-6">
      <h2 id="engines" className="title-card">
        Check by check
      </h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-hairline">
              <th scope="col" className="w-44 py-2.5 pr-4 font-normal text-ink-muted">
                <span className="sr-only">Check</span>
              </th>
              {engines.map((e) => (
                <th key={e.engine} scope="col" className="py-2.5 pr-4 font-semibold text-ink">
                  {ENGINE_LABEL[e.engine]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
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
                      <span className="text-ink-muted">{e.status === "skipped" ? "Not installed" : "Failed"}</span>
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
    <section aria-labelledby="keywords" className="card max-w-4xl p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="keywords" className="title-card">
          Job terms
        </h2>
        <span className="chip">
          {kc.matched.length} / {kc.jd_keywords.length}
        </span>
      </div>
      <p className="mt-1.5 text-sm text-ink-muted">
        Technical terms and skills in the {kc.jd_source === "job_application" ? "saved" : "pasted"} job
        description, looked up word for word in your PDF.
        {counts.size > 1 && (
          <span className="text-ink"> The programs found different ones; compare their text below.</span>
        )}
      </p>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-[8.5rem_1fr]">
        <dt className="group-label pt-1">In the PDF</dt>
        <dd className="flex flex-wrap gap-1.5">
          {kc.matched.length ? (
            kc.matched.map((kw) => (
              <span key={kw} className="chip">
                {kw}
              </span>
            ))
          ) : (
            <span className="text-ink-muted">None</span>
          )}
        </dd>
        <dt className="group-label pt-1">Not in the PDF</dt>
        <dd className="flex flex-wrap gap-1.5">
          {kc.missing.length ? (
            kc.missing.map((kw) => (
              <span key={kw} className="chip chip-missing">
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
          These terms weren&apos;t found in the PDF. Include them only if they describe your experience: add them
          to your full resume first, and then make a new version.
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

  const spans: { start: number; end: number }[] = [];
  for (const term of sorted) {
    for (const m of raw.matchAll(keywordPattern(term, "g"))) {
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
      <mark key={i} className="hit">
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
    <section aria-labelledby="raw" className="card p-6">
      <h2 id="raw" className="title-card">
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
              <span className="font-semibold text-ink">{ENGINE_LABEL[e.engine]}</span>
              <span className="chip">
                {e.status === "ok" ? `${e.char_count.toLocaleString("en-US")} chars` : e.status}
              </span>
            </figcaption>
            {e.status === "ok" ? (
              <pre
                tabIndex={0}
                aria-label={`Text extracted by ${e.engine}`}
                className="code-block h-80 text-xs leading-relaxed whitespace-pre 2xl:h-[34rem]"
              >
                {highlightKeywords(e.raw_text, e.keyword_coverage?.matched ?? [])}
              </pre>
            ) : (
              <p className="rounded-row border border-dashed border-control p-4 text-sm text-ink-muted">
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
    <details className="card max-w-3xl p-6">
      <summary className="cursor-pointer text-base font-semibold text-ink">
        Fonts in the PDF <span className="chip ml-2">{report.fonts.length}</span>
      </summary>
      <table className="mt-4 w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-hairline text-ink-muted">
            <th scope="col" className="py-2 pr-4 font-medium">Font</th>
            <th scope="col" className="py-2 pr-4 font-medium">Included in the file</th>
            <th scope="col" className="py-2 font-medium">Letters</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {report.fonts.map((f) => (
            <tr key={`${f.name}-${f.subtype}`}>
              <td className="py-2.5 pr-4 font-mono text-xs">{f.name.replace(/^[A-Z]{6}\+/, "")}</td>
              <td className="py-2.5 pr-4">{f.embedded ? "Yes" : "No"}</td>
              <td className={`py-2.5 ${f.has_to_unicode ? "text-ink" : "text-alert"}`}>
                {f.has_to_unicode ? "Readable" : "May come out garbled"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
