import type { ReactNode } from "react";

import type { Resume } from "@/lib/api/types";
import { MONTHS } from "@/lib/format";

/** "Mar 2023", or nothing for a date that is still being typed. */
export function formatYearMonth(value: string | null | undefined): string {
  if (!value) return "Present";
  const [, year, month] = /^(\d{4})(?:-(\d{2}))?$/.exec(value) ?? [];
  if (!year) return "";
  const name = month && MONTHS[Number(month) - 1];
  return name ? `${name} ${year}` : year;
}

export function dateRange(start?: string | null, end?: string | null): string {
  if (!start) return end ? formatYearMonth(end) : "";
  if (start === end) return formatYearMonth(end); // one date is printed once, as in the PDF
  return [formatYearMonth(start), formatYearMonth(end)].filter(Boolean).join(" – ");
}

const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The full resume as a printed page preview (always crisp white paper with dark ink so it matches
 * the compiled Typst PDF regardless of UI theme).
 */
export function ResumeSheet({ resume, preview = false }: { resume: Resume; preview?: boolean }) {
  const Name = preview ? "p" : "h2";
  const b = resume.basics;
  const contact = [b.email, b.phone, b.location, b.url && bare(b.url), ...(b.profiles ?? []).map((p) => bare(p.url))]
    .filter(Boolean)
    .join("  |  ");

  return (
    <article className="rounded-[14px] bg-white px-6 py-10 font-serif leading-[1.6] text-[#1C1C1E] shadow-[0_2px_10px_rgba(0,0,0,0.22)] sm:px-12">
      <header className="text-center">
        <Name className="text-[2.25rem] leading-[1.2] font-semibold text-[#1C1C1E]">{b.name}</Name>
        {b.label && <p className="mt-1 text-lg text-[#1C1C1E]">{b.label}</p>}
        <p className="mt-2 text-sm text-[#55565E]">{contact}</p>
      </header>

      {b.summary && (
        <Section plain={preview} title="Summary">
          <p className="leading-relaxed">{b.summary}</p>
        </Section>
      )}

      {resume.experience && resume.experience.length > 0 && (
        <Section plain={preview} title="Experience">
          {resume.experience.map((job) => (
            <Entry
              key={job.id}
              head={
                <>
                  <strong>{job.position}</strong>, {job.company}
                </>
              }
              dates={dateRange(job.start_date, job.end_date)}
              sub={job.location}
            >
              <Bullets items={job.highlights ?? []} />
            </Entry>
          ))}
        </Section>
      )}

      {resume.projects && resume.projects.length > 0 && (
        <Section plain={preview} title="Projects">
          {resume.projects.map((p) => (
            <Entry
              key={p.id}
              head={
                <>
                  <strong>{p.name}</strong>
                  {p.url && <span className="text-[#55565E]"> | {bare(p.url)}</span>}
                </>
              }
              dates={dateRange(p.start_date, p.end_date)}
              sub={p.description}
            >
              {p.keywords && p.keywords.length > 0 && (
                <p className="text-[0.95rem]">
                  <em>Tech:</em> {p.keywords.join(", ")}
                </p>
              )}
              <Bullets items={p.highlights ?? []} />
            </Entry>
          ))}
        </Section>
      )}

      {resume.education && resume.education.length > 0 && (
        <Section plain={preview} title="Education">
          {resume.education.map((e) => (
            <Entry
              key={e.id}
              head={<strong>{e.institution}</strong>}
              dates={dateRange(e.start_date, e.end_date)}
              sub={e.location}
            >
              <p>
                {`${e.study_type} in ${e.area}`}
                {e.score && ` - ${e.score}`}
              </p>
              {e.courses && e.courses.length > 0 && (
                <p className="text-[0.95rem]">
                  <em>Courses:</em> {e.courses.join(", ")}
                </p>
              )}
            </Entry>
          ))}
        </Section>
      )}

      {resume.volunteering && resume.volunteering.length > 0 && (
        <Section plain={preview} title="Volunteering">
          {resume.volunteering.map((v) => (
            <Entry
              key={v.id}
              head={
                <>
                  <strong>{v.position}</strong>, {v.organization}
                </>
              }
              dates={dateRange(v.start_date, v.end_date)}
              sub={v.location}
            >
              <Bullets items={v.highlights ?? []} />
            </Entry>
          ))}
        </Section>
      )}

      {resume.skills && resume.skills.length > 0 && (
        <Section plain={preview} title="Skills">
          {resume.skills.map((g) => (
            <p key={g.id}>
              <strong>{g.name}:</strong> {g.keywords.join(", ")}
            </p>
          ))}
        </Section>
      )}
    </article>
  );
}

function Section({ title, plain, children }: { title: string; plain: boolean; children: ReactNode }) {
  const Title = plain ? "p" : "h3";
  return (
    <section className="mt-7">
      <Title className="border-b border-[#1C1C1E] pb-0.5 text-lg font-semibold text-[#1C1C1E]">{title}</Title>
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}

function Entry({
  head,
  dates,
  sub,
  children,
}: {
  head: ReactNode;
  dates: string;
  sub?: string | null;
  children?: ReactNode;
}) {
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-x-4">
        <p>{head}</p>
        {dates && <p className="text-[#55565E] tabular">{dates}</p>}
      </div>
      {sub && <p className="text-[0.95rem] italic text-[#55565E]">{sub}</p>}
      <div className="mt-1">{children}</div>
    </div>
  );
}

function Bullets({ items }: { items: { id: string; text: string }[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 space-y-1">
      {items.map((it) => (
        <li key={it.id} className="relative pl-4 leading-relaxed">
          <span aria-hidden className="absolute left-0">
            •
          </span>
          {it.text}
        </li>
      ))}
    </ul>
  );
}
