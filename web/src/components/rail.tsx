import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { ActiveNavList, NavList } from "@/components/nav-links";

const column = "flex flex-wrap gap-x-4 gap-y-1 md:flex-col md:gap-1";

export function Rail({ children }: { children: ReactNode }) {
  return (
    <aside className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-rule px-5 py-3 md:sticky md:top-0 md:h-screen md:flex-col md:flex-nowrap md:items-stretch md:gap-0 md:overflow-y-auto md:border-r md:border-b-0 md:px-5 md:py-8">
      <Link href="/" className="font-serif text-2xl font-semibold tracking-tight text-ink no-underline">
        Stint
      </Link>
      <nav aria-label="Main" className="contents md:mt-8 md:flex md:flex-1 md:flex-col">
        <div className={column}>
          <Links group="main" />
        </div>
        <div className={`${column} md:mt-6`}>
          <p className="hidden text-xs text-graphite md:mb-1 md:block">Optional</p>
          <Links group="optional" />
        </div>
        <div className={`${column} md:mt-auto md:pt-6`}>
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
