import type { Metadata } from "next";
import { Suspense } from "react";

import { updateMaster } from "@/app/actions";
import { PageHeader } from "@/components/page-header";
import { ResumeEditor } from "@/components/resume-editor";
import { getMaster } from "@/lib/api/client";
import { orNotFound, routeId } from "@/lib/page";
import { toDraft } from "@/lib/resume-draft";

export const metadata: Metadata = { title: "Edit resume" };

export default function EditResumePage({ params }: PageProps<"/resumes/[id]/edit">) {
  return (
    <Suspense fallback={<p className="text-sm text-ink-muted">Loading resume…</p>}>
      <Edit params={params} />
    </Suspense>
  );
}

async function Edit({ params }: { params: Promise<{ id: string }> }) {
  const id = await routeId(params);
  const resume = await orNotFound(getMaster(id));
  return (
    <>
      <PageHeader back={{ href: `/resumes/${id}`, label: resume.name }} title="Edit resume">
        Versions you already made stay as they are.
      </PageHeader>
      <ResumeEditor
        key={resume.updated_at}
        action={updateMaster}
        masterId={id}
        name={resume.name}
        initial={toDraft(resume.structured_json)}
      />
    </>
  );
}
