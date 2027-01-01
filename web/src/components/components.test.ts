import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ATSReport, Resume, ResumeDiff } from "@/lib/api/types";

import { AtsInspector, highlightKeywords } from "./ats-inspector";
import { JobText } from "./job-text";
import { Proof } from "./proof";
import { ProofDiff, countChanges } from "./proof-diff";
import { ResumeSheet, dateRange, formatYearMonth } from "./resume-sheet";

const sampleResume: Resume = {
  schema_version: 1,
  basics: {
    name: "Nadia Okafor",
    label: "Backend Engineer",
    email: "nadia@example.com",
    phone: "+1 555 0100",
    location: "Chicago, IL",
    url: "https://nadia.dev/",
    summary: "Backend engineer building Python services.",
    profiles: [{ network: "GitHub", username: "nadia", url: "https://github.com/nadia/" }],
  },
  experience: [
    {
      id: "exp.ledgerline",
      company: "Ledgerline",
      position: "Senior Software Engineer",
      location: "Chicago, IL",
      start_date: "2023-03",
      end_date: null,
      highlights: [
        { id: "exp.ledgerline.1", text: "Rebuilt invoice reconciliation in Python.", tags: [] },
        { id: "exp.ledgerline.2", text: "Mentored three junior engineers.", tags: [] },
      ],
    },
  ],
  projects: [],
  education: [
    {
      id: "edu.uiuc",
      institution: "University of Illinois",
      study_type: "B.S.",
      area: "Computer Science",
      start_date: "2016-08",
      end_date: "2020-05",
      courses: ["Distributed Systems"],
    },
  ],
  skills: [{ id: "skills.lang", name: "Languages", keywords: ["Python", "SQL", "Bash"] }],
};

describe("ResumeSheet", () => {
  it("formats YYYY-MM dates and ranges", () => {
    expect(formatYearMonth("2023-03")).toBe("Mar 2023");
    expect(formatYearMonth(null)).toBe("Present");
    expect(dateRange("2023-03", null)).toBe("Mar 2023 – Present");
    expect(dateRange(null, null)).toBe("");
    expect(dateRange(null, "2026-12")).toBe("Dec 2026"); // same as the PDF template
    expect(dateRange("2022", "2022")).toBe("2022"); // this too
  });

  it("shows nothing for dates that are still being typed", () => {
    for (const typing of ["-", "20", "-03", "2023-1"]) expect(formatYearMonth(typing), typing).toBe("");
    expect(formatYearMonth("2023-13")).toBe("2023");
    expect(dateRange("2023-03", "-")).toBe("Mar 2023");
  });

  it("shows where a school is, as the PDF does", () => {
    const education = [{ ...sampleResume.education![0], location: "Urbana, IL", score: "GPA 3.8" }];
    const html = renderToStaticMarkup(createElement(ResumeSheet, { resume: { ...sampleResume, education } }));
    expect(html).toContain("Urbana, IL");
    expect(html).toContain("B.S. in Computer Science - GPA 3.8");
  });

  it("has no headings beside the form, which has the same ones", () => {
    const html = renderToStaticMarkup(createElement(ResumeSheet, { resume: sampleResume, preview: true }));
    expect(html).toContain("Experience");
    expect(html).not.toMatch(/<h\d/);
  });

  it("reads like the page: links without https, and no internal ids", () => {
    const html = renderToStaticMarkup(createElement(ResumeSheet, { resume: sampleResume }));
    expect(html).toContain("Nadia Okafor");
    expect(html).toContain("Rebuilt invoice reconciliation in Python.");
    expect(html).not.toContain("exp.ledgerline");
    expect(html).toContain("nadia.dev");
    expect(html).not.toContain("https://nadia.dev");
    expect(html).not.toContain("Volunteering");
  });

  it("shows volunteering between education and skills", () => {
    const resume: Resume = {
      ...sampleResume,
      volunteering: [
        {
          id: "vol.library",
          organization: "City Library",
          position: "Coding tutor",
          start_date: "2019-09",
          end_date: "2020-03",
          highlights: [{ id: "vol.library.1", text: "Taught a weekly class.", tags: [] }],
        },
      ],
    };
    const html = renderToStaticMarkup(createElement(ResumeSheet, { resume }));
    const order = ["Education", "Volunteering", "City Library", "Sep 2019 – Mar 2020", "weekly class", "Skills"];
    const found = order.map((text) => html.indexOf(text));
    expect(found).not.toContain(-1);
    expect(found).toEqual([...found].sort((a, b) => a - b));
  });
});

describe("ProofDiff", () => {
  it("renders struck deletions, inserted text, and move annotations", () => {
    const diff: ResumeDiff = {
      base: sampleResume,
      basics: [{ field: "summary", status: "unchanged", before: "x", after: "x" }],
      profiles: [],
      entries: [
        {
          section: "experience",
          id: "exp.ledgerline",
          title: "Senior Software Engineer, Ledgerline",
          status: "kept",
          moved: false,
          from_index: 0,
          to_index: 0,
          bullets: [
            {
              id: "exp.ledgerline.1",
              status: "edited",
              moved: true,
              from_index: 1,
              to_index: 0,
              before: "Rebuilt invoice reconciliation in Python.",
              after: "Rebuilt the invoice pipeline in Python.",
            },
            {
              id: "exp.ledgerline.2",
              status: "removed",
              moved: false,
              from_index: 0,
              to_index: null,
              before: "Mentored three junior engineers.",
              after: null,
            },
          ],
          items: [
            { value: "Python", status: "kept", moved: false },
            { value: "Bash", status: "removed", moved: false },
          ],
        },
      ],
      stats: {
        bullets_unchanged: 0,
        bullets_edited: 1,
        bullets_moved: 1,
        bullets_removed: 1,
        entries_moved: 0,
        entries_removed: 0,
        header_changed: false,
        skills_moved: false,
        skills_removed: true,
      },
    };
    const html = renderToStaticMarkup(createElement(ProofDiff, { diff }));
    expect(html).toContain('class="mark-del"');
    expect(html).toContain('class="mark-ins"');
    expect(html).toContain("Wording changed · Moved from 2nd to 1st");
    expect(html).toContain("Left out here: Bash");
    expect(countChanges(diff)).toBe(html.split('data-diff-change="true"').length - 1);
  });

  it("shows master order on the left and tailored order on the right for reordered skills", () => {
    const diff: ResumeDiff = {
      base: sampleResume,
      basics: [],
      profiles: [],
      entries: [
        {
          section: "skills",
          id: "skills.lang",
          title: "Languages",
          status: "kept",
          moved: false,
          from_index: 0,
          to_index: 0,
          bullets: [],
          items: [
            { value: "SQL", status: "kept", moved: true },
            { value: "Python", status: "kept", moved: false },
            { value: "Bash", status: "removed", moved: false },
          ],
        },
      ],
      stats: {
        bullets_unchanged: 0,
        bullets_edited: 0,
        bullets_moved: 0,
        bullets_removed: 0,
        entries_moved: 0,
        entries_removed: 0,
        header_changed: false,
        skills_moved: false,
        skills_removed: true,
      },
    };
    const html = renderToStaticMarkup(createElement(ProofDiff, { diff }));
    // Left column preserves master order: Python, SQL, Bash
    expect(html).toContain(
      '<span>Python</span><span>, SQL</span><span>, <del class="mark-del">Bash</del></span>',
    );
    // Right column reflects tailored order: SQL, Python
    expect(html).toContain("<span>SQL</span><span>, Python</span>");
    expect(html).toContain("Left out here: Bash · Reordered");
    expect(countChanges(diff)).toBe(1);
    // The single column of a narrow screen has the new order, with what was cut struck out.
    expect(html).toContain(
      '<span>SQL</span><span>, Python</span><span>, <del class="mark-del">Bash</del></span>',
    );
  });

  it("puts away what stayed the same when only changes are wanted, volunteering included", () => {
    const entry = (section: "experience" | "volunteering", id: string, bullets: ResumeDiff["entries"][0]["bullets"]) => ({
      section,
      id,
      title: `Title of ${id}`,
      status: "kept" as const,
      moved: false,
      from_index: 0,
      to_index: 0,
      bullets,
      items: [],
    });
    const bullet = (id: string, after: string) => ({
      id,
      status: after === "Same." ? ("unchanged" as const) : ("edited" as const),
      moved: false,
      from_index: 0,
      to_index: 0,
      before: "Same.",
      after,
    });
    const diff = {
      base: sampleResume,
      basics: [],
      profiles: [],
      entries: [
        entry("experience", "exp.ledgerline", [bullet("a", "Same.")]),
        entry("volunteering", "vol.library", [bullet("b", "Same."), bullet("c", "Different.")]),
      ],
      stats: {},
    } as unknown as ResumeDiff;
    const html = renderToStaticMarkup(createElement(Proof, { diff }));
    const quiet = "group-data-only-changes/proof:hidden";
    expect(html).toContain("Changes only");
    const [experience, volunteering] = html.split("<section").slice(1);
    expect(experience.split(">")[0]).toContain(quiet);
    expect(volunteering.split(">")[0]).not.toContain(quiet);
    expect(volunteering).toContain("Title of vol.library");
    expect(volunteering.split(quiet).length - 1).toBe(1); // only the bullet that stayed the same
    // Heard rather than seen, the two columns have names, and the same line isn't said twice.
    expect(volunteering).toContain('<span class="sr-only">Before: </span>');
    expect(experience).toContain('aria-hidden="true"');
    // Changed rows get stable anchors and jump markers.
    expect(volunteering).toContain('id="diff-c"');
    expect(volunteering).toContain('data-diff-change="true"');
  });

  it("hides the empty sticky header on narrow screens when there is no changes-only toggle", () => {
    const unchanged: ResumeDiff = {
      base: sampleResume,
      basics: [],
      profiles: [],
      entries: [
        {
          section: "experience",
          id: "exp.ledgerline",
          title: "Senior Software Engineer, Ledgerline",
          status: "kept",
          moved: false,
          from_index: 0,
          to_index: 0,
          bullets: [
            {
              id: "exp.ledgerline.1",
              status: "unchanged",
              moved: false,
              from_index: 0,
              to_index: 0,
              before: "Same.",
              after: "Same.",
            },
          ],
          items: [],
        },
      ],
      stats: {
        bullets_unchanged: 1,
        bullets_edited: 0,
        bullets_moved: 0,
        bullets_removed: 0,
        entries_moved: 0,
        entries_removed: 0,
        header_changed: false,
        skills_moved: false,
        skills_removed: false,
      },
    };
    const html = renderToStaticMarkup(createElement(Proof, { diff: unchanged }));
    expect(html).toContain("hidden @3xl:block");
    expect(html).not.toContain("Next");
    expect(html).not.toContain("Changes only");
  });
});

describe("AtsInspector", () => {
  it("merges duplicate flags across engines and highlights matched keywords", () => {
    const engine = (name: "pypdf" | "pdfplumber") => ({
      engine: name,
      status: "ok" as const,
      detail: null,
      raw_text: "Nadia Okafor built Python and PostgreSQL services.",
      char_count: 50,
      contact: [{ field: "email", expected: "nadia@example.com", level: "exact" as const }],
      bullets: {
        total: 1,
        exact: 1,
        spacing_only: 0,
        missing: 0,
        ratio: 1,
        checks: [
          {
            id: "exp.ledgerline.1",
            parent_id: "exp.ledgerline",
            text: "Rebuilt invoice reconciliation in Python.",
            level: "exact" as const,
            best_overlap: 1,
          },
        ],
      },
      reading_order: { in_order: true, out_of_order_ids: [] },
      glyph_issues: [],
      keyword_coverage: {
        jd_source: "job_application" as const,
        jd_keywords: ["Python", "PostgreSQL", "Kafka"],
        matched: ["Python", "PostgreSQL"],
        missing: ["Kafka"],
        ratio: 0.667,
      },
    });
    const report: ATSReport = {
      generated_at: "2026-06-15T12:00:00Z",
      pdf_sha256: "abcdef0123456789",
      page_count: 1,
      fonts: [
        { name: "ABCDEF+LibertinusSerif", subtype: "Type0", embedded: true, has_to_unicode: true },
      ],
      engines: [engine("pypdf"), engine("pdfplumber")],
      flags: [
        {
          severity: "info",
          code: "keywords_missing",
          message: "1/3 JD keywords absent: Kafka",
          engines: ["pypdf"],
        },
        {
          severity: "info",
          code: "keywords_missing",
          message: "1/3 JD keywords absent: Kafka",
          engines: ["pdfplumber"],
        },
      ],
      passed: true,
    };
    const html = renderToStaticMarkup(createElement(AtsInspector, { report }));
    expect(html).toContain("2 readers recovered your bullet");
    // What the job asks for says nothing about the file, so it isn't among what is wrong with it.
    expect(html).not.toContain("1/3 JD keywords absent");
    expect(html).toContain("Job terms");
    expect(html).toContain("<mark class=\"hit\">Python</mark>");
    expect(html).toContain("LibertinusSerif");
    expect(html).not.toContain("ABCDEF+LibertinusSerif");
  });

  it("explains a program that failed and one that isn't installed", () => {
    const report: ATSReport = {
      generated_at: "2026-06-15T12:00:00Z",
      pdf_sha256: "abcdef0123456789",
      page_count: 1,
      fonts: [],
      engines: [
        { engine: "pypdf", status: "error", detail: "PdfReadError: broken" },
        { engine: "pdftotext", status: "skipped", detail: "`pdftotext` was not found" },
      ],
      flags: [
        { severity: "warning", code: "engine_error", message: "PdfReadError: broken", engines: ["pypdf"] },
        { severity: "info", code: "engine_skipped", message: "`pdftotext` was not found", engines: ["pdftotext"] },
        { severity: "error", code: "no_extractors_succeeded", message: "No program could read this PDF", engines: [] },
      ],
      passed: false,
    } as unknown as ATSReport;
    const html = renderToStaticMarkup(createElement(AtsInspector, { report }));
    expect(html).toContain("No program could read this PDF");
    expect(html).toContain("PdfReadError: broken");
    expect(html).not.toContain("Software can read this PDF");
  });

  it("highlights whole-token keywords without false substring or acronym matches", () => {
    const html = renderToStaticMarkup(
      createElement(
        "pre",
        null,
        highlightKeywords(
          "Good interest in JavaScript and REST APIs with Go and Java.",
          ["REST", "Java", "Go"],
        ),
      ),
    );
    expect(html).not.toContain("inte<mark");
    expect(html).not.toContain("<mark class=\"hit\">Java</mark>Script");
    expect(html).not.toContain("<mark class=\"hit\">Go</mark>od");
    expect(html).toContain("<mark class=\"hit\">REST</mark> APIs");
    expect(html).toContain("with <mark class=\"hit\">Go</mark>");
    expect(html).toContain("and <mark class=\"hit\">Java</mark>.");
  });
});

describe("JobText", () => {
  const html = (text: string) => renderToStaticMarkup(createElement(JobText, { text }));

  it("turns a page's Markdown into headings, lists and paragraphs", () => {
    const page = html(
      "## What you'll do\n- Own **Python** services.\n- Keep PostgreSQL\n  fast.\n\nMore than 50% of the Fortune 100\\* trust [us](https://x.test).",
    );
    expect(page).toContain(">What you&#x27;ll do</h3>");
    expect(page).toContain("<li>Own <strong>Python</strong> services.</li><li>Keep PostgreSQL fast.</li>");
    expect(page).toContain("Fortune 100* trust us.");
  });

  it("keeps the line breaks of plain text and never makes markup of it", () => {
    const typed = html("Salary: 5 * 12 * 1000\nC++ and snake_case_names\n<script>alert(1)</script>");
    expect(typed).toContain("Salary: 5 * 12 * 1000\nC++ and snake_case_names\n&lt;script&gt;");
    expect(typed).not.toContain("<strong>");
  });
});
