import type { ReactNode } from "react";

import type { Resume } from "@/lib/api/types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatYearMonth(value: string | null | undefined): string {
  if (!value) return "Present";
  const [year, month] = value.split("-");
  return month ? `${MONTHS[Number(month) - 1]} ${year}` : year;
}

export function dateRange(start?: string | null, end?: string | null): string {
  if (!start) return end ? formatYearMonth(end) : "";
  return `${formatYearMonth(start)} – ${formatYearMonth(end)}`;
}

const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The master resume as a page proof. It mirrors the Typst template's structure so what you
 * read here is what gets compiled, and shows each bullet's stable id in the margin.
 */
export function ResumeSheet({ resume }: { resume: Resume }) {
  const b = resume.basics;
  const contact = [b.email, b.phone, b.location, b.url && bare(b.url), ...(b.profiles ?? []).map((p) => bare(p.url))]
    .filter(Boolean)
    .join("  |  ");

  return (
    <article className="bg-sheet px-6 py-10 font-serif shadow-[0_0_0_1px_var(--color-rule)] sm:px-12 md:pl-40">
      <header className="text-center">
        <h2 className="text-3xl font-semibold">{b.name}</h2>
        {b.label && <p className="mt-1 text-lg">{b.label}</p>}
        <p className="mt-2 text-sm text-graphite">{contact}</p>
      </header>

      {b.summary && (
        <Section title="Summary">
          <p className="leading-relaxed">{b.summary}</p>
        </Section>
      )}

      {resume.experience && resume.experience.length > 0 && (
        <Section title="Experience">
          {resume.experience.map((job) => (
            <Entry
              key={job.id}
              id={job.id}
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
        <Section title="Projects">
          {resume.projects.map((p) => (
            <Entry
              key={p.id}
              id={p.id}
              head={
                <>
                  <strong>{p.name}</strong>
                  {p.url && <span className="text-graphite"> | {bare(p.url)}</span>}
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
        <Section title="Education">
          {resume.education.map((e) => (
            <Entry
              key={e.id}
              id={e.id}
              head={<strong>{e.institution}</strong>}
              dates={dateRange(e.start_date, e.end_date)}
              sub={`${e.study_type} in ${e.area}${e.score ? ` - ${e.score}` : ""}`}
            >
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
        <Section title="Volunteering">
          {resume.volunteering.map((v) => (
            <Entry
              key={v.id}
              id={v.id}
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
        <Section title="Skills">
          {resume.skills.map((g) => (
            <div key={g.id} className="relative">
              <Margin>{g.id}</Margin>
              <p>
                <strong>{g.name}:</strong> {g.keywords.join(", ")}
              </p>
            </div>
          ))}
        </Section>
      )}
    </article>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7">
      <h3 className="border-b border-ink pb-0.5 text-lg font-semibold">{title}</h3>
      <div className="mt-3 space-y-4">{children}</div>
    </section>
  );
}

function Entry({
  id,
  head,
  dates,
  sub,
  children,
}: {
  id: string;
  head: ReactNode;
  dates: string;
  sub?: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="relative">
      <Margin>{id}</Margin>
      <div className="flex flex-wrap justify-between gap-x-4">
        <p>{head}</p>
        {dates && <p className="text-graphite">{dates}</p>}
      </div>
      {sub && <p className="text-[0.95rem] italic">{sub}</p>}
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
          <Margin>{it.id}</Margin>
          <span aria-hidden className="absolute left-0">
            •
          </span>
          {it.text}
        </li>
      ))}
    </ul>
  );
}

/** Stable ids live in the left margin of the proof, like a compositor's notes. */
function Margin({ children }: { children: ReactNode }) {
  return (
    <span className="absolute top-1 -left-36 hidden w-32 truncate text-right font-mono text-xs text-graphite md:block">
      {children}
    </span>
  );
}
