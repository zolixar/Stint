import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-prose">
      <h1 className="font-serif text-2xl font-semibold">Nothing here</h1>
      <p className="mt-3 text-graphite">
        That application, resume or version doesn&apos;t exist, or was deleted.
      </p>
      <Link href="/" className="btn mt-6 no-underline">
        Back to the pipeline
      </Link>
    </div>
  );
}
