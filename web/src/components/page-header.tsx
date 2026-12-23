import Link from "next/link";
import type { ReactNode } from "react";

/** The top of every page: where you came from, what this is, and what you can do here. */
export function PageHeader({
  back,
  title,
  children,
  actions,
}: {
  back?: { href: string; label: string };
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header>
      {back && (
        <p className="mb-2 text-sm">
          <Link href={back.href} className="text-graphite">
            {back.label}
          </Link>
        </p>
      )}
      <div className="flex max-w-7xl flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-balance">{title}</h1>
          {children && <div className="mt-1.5 max-w-prose text-graphite">{children}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
