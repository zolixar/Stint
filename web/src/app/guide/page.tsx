import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "How it works" };

const link = (href: string, label: string) => (
  <Link href={href} className="font-medium text-blue-pencil hover:underline">
    {label}
  </Link>
);

const STEPS: { title: string; text: ReactNode }[] = [
  {
    title: "Add your full resume",
    text: (
      <>
        {link("/resumes/new", "Import the PDF you have")}, or type it in. Include every job and every bullet,
        even those you usually leave out for space.
      </>
    ),
  },
  {
    title: "Add a job",
    text: (
      <>
        {link("/applications/new", "Paste the link to a listing")}. Stint fills in the company, the role and the
        description, and keeps a copy of the page for when it&apos;s taken down.
      </>
    ),
  },
  {
    title: "Tailor your resume to it",
    text: (
      <>
        What fits the job moves to the top. If you like, an AI model suggests better wording; turn that on in{" "}
        {link("/settings", "Settings")}. You see every change and save only what you agree with.
      </>
    ),
  },
  {
    title: "Download the PDF and apply",
    text: "Send it through the company's site as you normally would. Stint never sends anything for you.",
  },
  {
    title: "Mark it as applied",
    text: "Then set a reminder to follow up. Your applications list always shows the next step for each job.",
  },
  {
    title: "Prepare for the interview",
    text: "The interview brief lists what the job asks for, the lines of your resume that show it, and the gaps.",
  },
];

export default function GuidePage() {
  return (
    <div className="max-w-4xl">
      <PageHeader title="How it works">
        You keep one full resume. Stint makes a version of it for each job, and remembers what you sent where.
      </PageHeader>

      <ol className="bento-hairline mt-8 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
        {STEPS.map((step, i) => (
          <li key={step.title} className="p-6">
            <span
              aria-hidden
              className="grid size-8 place-items-center rounded-[10px] bg-well font-display text-sm font-bold text-ink tabular"
            >
              {i + 1}
            </span>
            <h2 className="heading-card mt-4">{step.title}</h2>
            <p className="mt-1.5 text-sm text-ink-muted">{step.text}</p>
          </li>
        ))}
      </ol>

      <div className="mt-8 space-y-6">
        <Section title="Reading the marks">
          <Item term={<del className="mark-del">Red and crossed out</del>}>
            In your full resume, left out of this version.
          </Item>
          <Item term={<ins className="mark-ins">Green and underlined</ins>}>New wording you approved.</Item>
          <Item term={<span className="margin-note">moved from 3rd to 1st</span>}>
            Notes between the two columns say what moved.
          </Item>
        </Section>

        <Section title="What you can leave for later">
          <Item term={link("/inbox", "Email")}>
            Reads application emails from Gmail or Outlook and moves each job along for you. It takes some setup.
          </Item>
          <Item term={link("/files", "Files")}>
            Keeps a copy of every PDF you save in your resume folders, even after you overwrite it.
          </Item>
          <Item term={link("/phone", "Phone")}>
            Puts your PDFs, job descriptions and reminders on your iPhone, without a connection.
          </Item>
        </Section>

        <Section title="What Stint won't do">
          <Item term="Make things up">
            A version can only say what your full resume says. A suggestion with a new number, skill or claim is
            blocked, and you see why.
          </Item>
          <Item term="Give you a score">
            The ATS check shows the text that programs really read from your PDF, not an invented percentage.
          </Item>
          <Item term="Touch your full resume">Only you edit it. Versions you made earlier never change either.</Item>
        </Section>

        <Section title="What leaves this Mac">
          <Item term="Job links">Stint opens the pages you paste, like a browser does.</Item>
          <Item term="GitHub">
            If your resume links to your GitHub profile, Stint reads your public projects from there.
          </Item>
          <Item term="Wording suggestions">
            Off until you set them up. With OpenAI, each click sends the job description and your summary, jobs,
            projects and skills, but not your name or contact details.
          </Item>
          <Item term="Email">Read-only, and straight between this Mac and your mailbox.</Item>
          <Item term="Everything else">Stays here. There is no Stint account and no Stint server.</Item>
        </Section>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card-glass p-6">
      <h2 className="heading-section">{title}</h2>
      <dl className="mt-4 divide-y divide-hair-soft">{children}</dl>
    </section>
  );
}

function Item({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-1 py-3.5 text-sm first:pt-0 last:pb-0 sm:grid-cols-[13rem_1fr]">
      <dt className="font-display font-semibold text-ink">{term}</dt>
      <dd className="text-ink-muted">{children}</dd>
    </div>
  );
}
