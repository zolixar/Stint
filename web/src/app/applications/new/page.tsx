import type { Metadata } from "next";
import { Suspense } from "react";

import { ListingForm } from "@/components/listing-form";
import { PageHeader } from "@/components/page-header";
import { safeHttpUrl } from "@/lib/format";

export const metadata: Metadata = { title: "Add a job" };

export default function NewApplicationPage({ searchParams }: PageProps<"/applications/new">) {
  return (
    <div className="max-w-2xl">
      <PageHeader back={{ href: "/", label: "Applications" }} title="Add a job" />
      <Suspense>
        <Form searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Form({ searchParams }: { searchParams: PageProps<"/applications/new">["searchParams"] }) {
  const { link } = await searchParams;
  const given = typeof link === "string" ? (safeHttpUrl(link)?.toString() ?? "") : "";
  return <ListingForm key={given} link={given} />;
}
