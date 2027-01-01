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
            className="capsule max-w-full pl-2"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-none stroke-current stroke-[2]">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 3.5 5.5 8 10 12.5" />
            </svg>
            <span className="truncate">{back.label}</span>
          </Link>
        </p>
      )}
      <div className="flex max-w-7xl flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="title-page break-words">{title}</h1>
          {children && <div className="mt-2 max-w-prose text-base text-ink-muted">{children}</div>}
        </div>
        {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2.5">{actions}</div>}
      </div>
    </header>
  );
}
