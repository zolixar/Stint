import type { Metadata } from "next";
import { Suspense } from "react";

import { NewResume } from "@/components/new-resume";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Add your resume" };

const back = { href: "/resumes", label: "Resumes" };

export default function NewResumePage({ searchParams }: PageProps<"/resumes/new">) {
  return (
    <Suspense fallback={<PageHeader back={back} title="Add your resume" />}>
      <Start searchParams={searchParams} />
    </Suspense>
  );
}

async function Start({ searchParams }: { searchParams: PageProps<"/resumes/new">["searchParams"] }) {
  const blank = (await searchParams).start === "blank";
  return <NewResume key={String(blank)} blank={blank} back={back} />;
}
