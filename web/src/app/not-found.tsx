import Link from "next/link";

import { PageHeader } from "@/components/page-header";

export default function NotFound() {
  return (
    <div className="card-glass max-w-xl p-7">
      <PageHeader title="Nothing here">
        This application, resume or version doesn&apos;t exist, or was deleted.
      </PageHeader>
      <Link href="/" className="btn btn-primary mt-6">
        Go to your applications
      </Link>
    </div>
  );
}
