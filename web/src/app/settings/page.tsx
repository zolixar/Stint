import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { loadSample, removeSample } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { TailoringSettings } from "@/components/tailoring-settings";
import { api, getWorkspace, unwrap } from "@/lib/api/client";
import type { ToolStatus } from "@/lib/api/types";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" />
      <Suspense fallback={<p className="mt-8 text-sm text-ink-muted">Loading settings…</p>}>
        <Settings />
      </Suspense>
    </div>
  );
}

async function Settings() {
  await connection();
  const [tailoring, tools, workspace] = await Promise.all([
    unwrap(api.GET("/api/system/tailoring")),
    unwrap(api.GET("/api/system/tools")),
    unwrap(getWorkspace()),
  ]);
  const empty = workspace.resumes === 0 && workspace.applications === 0;

  return (
    <div className="mt-8 space-y-6">
      <Section
        id="wording"
        title="Wording suggestions"
        text="An AI model can suggest small changes to your sentences for each job. You approve each one, and Stint blocks any that add something your resume doesn't say."
      >
        <TailoringSettings status={tailoring} />
      </Section>

      <Section id="tools" title="Tools Stint uses" text="Free programs that run on this Mac.">
        <ul className="mt-4 divide-y divide-hair-soft">
          {tools
            .filter((t) => t.name in TOOLS)
            .map((t) => (
              <Tool key={t.name} tool={t} />
            ))}
        </ul>
      </Section>

      <Section
        id="data"
        title="Your data"
        text={
          <>
            Everything is in{" "}
            <code className="rounded-[6px] bg-well px-1.5 py-0.5 font-mono text-xs text-ink">
              {workspace.data_dir}
            </code>{" "}
            on this Mac. Copy that folder or run{" "}
            <code className="rounded-[6px] bg-well px-1.5 py-0.5 font-mono text-xs text-ink">
              python -m app.cli backup
            </code>{" "}
            to back it up.
          </>
        }
      >
        {(workspace.sample || empty) && (
          <ActionForm
            action={workspace.sample ? removeSample : loadSample}
            aria-label="Sample data"
            className="mt-5 border-t border-hair-soft pt-4"
          >
            <p className="mb-3 max-w-prose text-sm text-ink-muted">
              {workspace.sample
                ? "The sample resume and applications are still in it. Removing them leaves everything you added yourself."
                : "It's empty. You can fill it with a made-up person's resume and applications to look around."}
            </p>
            <SubmitButton quiet pending={workspace.sample ? "Removing…" : "Filling Stint…"}>
              {workspace.sample ? "Remove the sample data" : "Try it with sample data"}
            </SubmitButton>
          </ActionForm>
        )}
      </Section>
    </div>
  );
}

function Section({
  id,
  title,
  text,
  children,
}: {
  id: string;
  title: string;
  text: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="card-glass scroll-mt-6 p-6">
      <h2 id={`${id}-heading`} className="heading-section">
        {title}
      </h2>
      <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{text}</p>
      {children}
    </section>
  );
}

const TOOLS: Record<string, { name: string; use: string }> = {
  typst: { name: "Typst", use: "Makes the PDFs. Stint needs it." },
  pdftotext: { name: "pdftotext", use: "A third program for the ATS check, which works without it too." },
};

function Tool({ tool }: { tool: ToolStatus }) {
  const { name, use } = TOOLS[tool.name];
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="font-display font-semibold text-ink">{name}</p>
        <span className={tool.available ? "pill pill-green" : "pill pill-red"}>
          {tool.available ? "Installed" : "Missing"}
        </span>
      </div>
      <p className="mt-1 text-sm text-ink-muted">{use}</p>
      {!tool.available && (
        <p className="mt-2 text-xs text-ink-muted">
          Run this in the Terminal app, then reload this page:
          <code className="mt-1.5 block w-fit rounded-[10px] border border-hair bg-ground px-3 py-1.5 font-mono text-xs text-ink select-all">
            {tool.install_hint}
          </code>
        </p>
      )}
    </li>
  );
}
