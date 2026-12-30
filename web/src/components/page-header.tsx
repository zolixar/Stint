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
        <p className="mb-3">
          <Link
            href={back.href}
            className="inline-flex items-center gap-1.5 rounded-full border border-hair bg-raised px-3 py-1 font-display text-xs font-semibold text-ink-muted no-underline transition-colors hover:bg-well hover:text-ink"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 fill-none stroke-current stroke-[2]">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 3.5 5.5 8 10 12.5" />
            </svg>
            {back.label}
          </Link>
        </p>
      )}
      <div className="flex max-w-7xl flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="heading-page text-balance">{title}</h1>
          {children && <div className="mt-2 max-w-prose text-[0.95rem] text-ink-muted">{children}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div>}
      </div>
    </header>
  );
}
