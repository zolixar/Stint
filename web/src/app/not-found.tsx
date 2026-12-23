import Link from "next/link";

import { PageHeader } from "@/components/page-header";

export default function NotFound() {
  return (
    <div className="max-w-prose">
      <PageHeader title="Nothing here">
        This application, resume or version doesn&apos;t exist, or was deleted.
      </PageHeader>
      <Link href="/" className="btn mt-6 no-underline">
        Go to your applications
      </Link>
    </div>
  );
}
