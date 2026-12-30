import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { ActiveNavList, NavList } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";

const column = "flex flex-wrap gap-1 md:flex-col md:gap-1";

export function Rail({ children }: { children: ReactNode }) {
  return (
    <aside className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-hair-soft bg-ground px-4 py-3.5 md:sticky md:top-0 md:h-screen md:flex-col md:flex-nowrap md:items-stretch md:justify-start md:gap-0 md:overflow-y-auto md:border-r md:border-b-0 md:px-4 md:py-6">
      <div className="flex items-center justify-between gap-3 md:px-1.5">
        <Link href="/" className="group inline-flex items-center gap-2.5 no-underline">
          <span
            aria-hidden
            className="grid size-7 place-items-center rounded-[9px] bg-raised shadow-[inset_0_0_0_1px_var(--hair)] transition-transform duration-200 group-hover:scale-[1.04]"
          >
            <svg viewBox="0 0 20 20" className="size-4 fill-none stroke-[var(--green)] stroke-[2.1]">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 6.5h7.5M4.5 10.5h11M4.5 14.5h6" />
              <circle cx="15" cy="14.5" r="1.5" className="fill-[var(--green)] stroke-none" />
            </svg>
          </span>
          <span className="text-lg font-[660] tracking-[-0.015em] text-ink">stint</span>
        </Link>
        <ThemeToggle />
      </div>

      <nav aria-label="Main" className="contents md:mt-7 md:flex md:flex-1 md:flex-col">
        <div className={column}>
          <p className="group-label hidden px-2.5 md:mb-1.5 md:block">Workspace</p>
          <Links group="main" />
        </div>
        <div className={`${column} md:mt-6`}>
          <p className="group-label hidden px-2.5 md:mb-1.5 md:block">Optional</p>
          <Links group="optional" />
        </div>
        <div className={`${column} md:mt-auto md:pt-6`}>
          <p className="group-label hidden px-2.5 md:mb-1.5 md:block">System</p>
          <Links group="help" />
        </div>
      </nav>
      {children}
    </aside>
  );
}

/** The highlight depends on the URL, so it streams in after the shell. */
function Links({ group }: { group: "main" | "optional" | "help" }) {
  return (
    <Suspense fallback={<NavList group={group} pathname={null} />}>
      <ActiveNavList group={group} />
    </Suspense>
  );
}
