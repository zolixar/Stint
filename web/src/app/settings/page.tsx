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
      <Suspense fallback={<p className="mt-8 text-graphite">Loading settings…</p>}>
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
    <div className="mt-8 space-y-14">
      <Section
        id="wording"
        title="Wording suggestions"
        text="An AI model can suggest small changes to your sentences for each job. You approve each one, and Stint blocks any that add something your resume doesn't say."
      >
        <TailoringSettings status={tailoring} />
      </Section>

      <Section id="tools" title="Tools Stint uses" text="Free programs that run on this Mac.">
        <ul className="mt-4 divide-y divide-rule border-y border-rule">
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
            Everything is in <code className="font-mono text-sm text-ink">{workspace.data_dir}</code> on this Mac.
            Copy that folder to back it up.
          </>
        }
      >
        {(workspace.sample || empty) && (
          <ActionForm action={workspace.sample ? removeSample : loadSample} aria-label="Sample data" className="mt-4">
            <p className="mb-3 max-w-prose text-graphite">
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
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-6">
      <h2 id={`${id}-heading`} className="font-serif text-xl font-semibold">
        {title}
      </h2>
      <p className="mt-1 max-w-prose text-graphite">{text}</p>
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
    <li className="py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="font-semibold">{name}</p>
        <p className={`text-sm ${tool.available ? "text-graphite" : "text-red-pencil"}`}>
          {tool.available ? "Installed" : "Missing"}
        </p>
      </div>
      <p className="text-graphite">{use}</p>
      {!tool.available && (
        <p className="mt-2 text-graphite">
          Run this in the Terminal app, then reload this page:{" "}
          <code className="mt-1 block w-fit border border-rule bg-sheet px-2.5 py-1.5 font-mono text-sm text-ink select-all">
            {tool.install_hint}
          </code>
        </p>
      )}
    </li>
  );
}
