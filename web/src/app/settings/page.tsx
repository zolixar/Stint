import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { loadSample, removeSample } from "@/app/actions";
import { AccentSetting } from "@/components/accent-setting";
import { Chip } from "@/components/chip";
import { ActionForm, ConfirmDeleteForm, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { TailoringSettings } from "@/components/tailoring-settings";
import { api, getWorkspace, unwrap } from "@/lib/api/client";
import type { ToolStatus, Workspace } from "@/lib/api/types";
import { plural } from "@/lib/format";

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
  const sample = workspace.sample_data;
  const needed = tools.filter((t) => t.name === "typst" && !t.available);
  const empty = workspace.resumes === 0 && workspace.applications === 0;

  return (
    <div className="mt-6 space-y-6">
      <nav aria-label="On this page" className="flex flex-wrap gap-1.5">
        {[
          ["#wording", "Wording"],
          ["#accent", "Appearance"],
          ["#tools", "PDF tools"],
          ["#data", "Data"],
        ].map(([href, label]) => (
          <a key={href} href={href} className="capsule">
            {label}
          </a>
        ))}
      </nav>

      {needed.length > 0 && (
        <section aria-label="Missing tools" className="card p-5">
          <p className="font-semibold text-alert">Stint can&apos;t make PDFs yet</p>
          <ul className="mt-2 divide-y divide-hairline">
            {needed.map((t) => (
              <Tool key={t.name} tool={t} />
            ))}
          </ul>
        </section>
      )}

      <Section
        id="wording"
        title="Wording suggestions"
        text="An AI model can suggest small changes to your sentences for each job. You approve each one, and Stint blocks any that add something your resume doesn't say."
      >
        <TailoringSettings status={tailoring} />
      </Section>

      <Section
        id="accent"
        title="Appearance"
        text="Changes as soon as you choose one. For the main button, switches, ticks and the page you're on. Stages, changes and errors keep their own colors."
      >
        <AccentSetting />
      </Section>

      <Section id="tools" title="Tools Stint uses" text="Free programs that run on this Mac.">
        <ul className="mt-4 divide-y divide-hairline">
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
            Everything is in <code className="code select-all">{workspace.data_dir}</code> on this Mac.
          </>
        }
      >
        <h3 className="mt-5 text-sm font-semibold text-ink">Back it all up</h3>
        <p className="mt-1 max-w-prose text-sm text-ink-muted">
          In the Terminal app, go to Stint&apos;s <code className="code">backend</code> folder and run this. The file
          holds your private documents, so keep it somewhere safe. It leaves out saved keys and logs.
        </p>
        <pre className="code-block mt-3 text-xs select-all" tabIndex={0} aria-label="Backup command">
          {BACKUP}
        </pre>
        <p className="mt-2 max-w-prose text-xs text-ink-muted">
          Exporting a resume as JSON, on its own page, keeps only that one resume.
        </p>

        {(sample || empty) && (
          <div className="mt-6 border-t border-hairline pt-5">
            <h3 className="text-sm font-semibold text-ink">Sample data</h3>
            {sample ? (
              <div className="mt-1">
                <ConfirmDeleteForm
                  action={removeSample}
                  description="A made-up person's resume and applications, for looking around."
                  consequence={<SampleConsequence sample={sample} />}
                  label="Remove sample data…"
                  confirmLabel="Remove sample data"
                  pending="Removing…"
                />
              </div>
            ) : (
              <ActionForm action={loadSample} aria-label="Sample data" className="mt-1">
                <p className="mb-3 max-w-prose text-sm text-ink-muted">
                  Stint is empty. You can fill it with a made-up person&apos;s resume and seven jobs to look around, and
                  remove them later.
                </p>
                <SubmitButton quiet pending="Filling Stint…">
                  Try sample data
                </SubmitButton>
              </ActionForm>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}

const BACKUP = ".venv/bin/python -m app.cli backup ~/Stint-backup-$(date +%Y%m%d-%H%M%S).tar.gz";

function SampleConsequence({ sample: s }: { sample: NonNullable<Workspace["sample_data"]> }) {
  return (
    <>
      <p>
        This removes the {plural(s.applications, "sample job")}, the sample resume and{" "}
        {s.versions === 0 ? "every version" : `all ${plural(s.versions, "version")}`} made from it
        {s.versions_for_own_jobs > 0 && (
          <strong className="font-semibold">
            , including {s.versions_for_own_jobs === 1 ? "one" : s.versions_for_own_jobs} made for your own jobs
          </strong>
        )}
        . Your other jobs and resumes stay.
      </p>
      {s.own_versions_unlinked > 0 && (
        <p>
          {plural(s.own_versions_unlinked, "version")} of your own resume{" "}
          {s.own_versions_unlinked === 1 ? "was" : "were"} made for a sample job. You keep{" "}
          {s.own_versions_unlinked === 1 ? "it" : "them"}, without the link to that job.
        </p>
      )}
      <p>This can&apos;t be undone.</p>
    </>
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
    <section id={id} aria-labelledby={`${id}-heading`} className="card scroll-mt-6 p-5 sm:p-6">
      <h2 id={`${id}-heading`} className="title-card">
        {title}
      </h2>
      <p className="mt-1.5 max-w-prose text-sm text-ink-muted">{text}</p>
      {children}
    </section>
  );
}

const TOOLS: Record<string, { name: string; use: string; needed?: true }> = {
  typst: { name: "Typst", use: "Makes the PDFs. Stint needs it.", needed: true },
  pdftotext: { name: "pdftotext", use: "A third reader for the ATS check, which works without it too." },
};

function Tool({ tool }: { tool: ToolStatus }) {
  const { name, use, needed } = TOOLS[tool.name];
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="font-semibold text-ink">{name}</p>
        <Chip mark={tool.available ? "done" : undefined} wrong={!tool.available && needed}>
          {tool.available ? "Installed" : needed ? "Missing" : "Optional, not installed"}
        </Chip>
      </div>
      <p className="mt-1 text-sm text-ink-muted">{use}</p>
      {!tool.available && (
        <p className="mt-2 text-xs text-ink-muted">
          Run this in the Terminal app, then reload this page:
          <code className="code mt-1.5 block w-fit rounded-tile px-3 py-1.5 select-all">
            {tool.install_hint}
          </code>
        </p>
      )}
    </li>
  );
}
