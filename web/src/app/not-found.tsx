"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { PageHeader } from "@/components/page-header";

/** Sends you to the list that what you looked for would be in. */
export default function NotFound() {
  const inResumes = /^\/(resumes|versions)\b/.test(usePathname());
  return (
    <div className="card max-w-xl p-7">
      <PageHeader title="Nothing here">
        {inResumes ? "This resume or version" : "This page or application"} doesn&apos;t exist, or was deleted.
      </PageHeader>
      <Link href={inResumes ? "/resumes" : "/"} className="btn btn-primary mt-6">
        {inResumes ? "Go to your resumes" : "Go to your applications"}
      </Link>
    </div>
  );
}
