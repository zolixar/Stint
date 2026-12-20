import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { ActiveNavList, NavList } from "@/components/nav-links";

export function Rail({ children }: { children: ReactNode }) {
  return (
    <aside className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-rule px-5 py-3 md:sticky md:top-0 md:h-screen md:flex-col md:flex-nowrap md:items-stretch md:justify-start md:border-r md:border-b-0 md:px-5 md:py-8">
      <Link href="/" className="font-serif text-2xl font-semibold tracking-tight text-ink no-underline">
        Stint
      </Link>
      <nav aria-label="Main" className="flex flex-wrap gap-x-4 gap-y-1 md:mt-8 md:flex-col md:gap-1">
        {/* The active-link highlight depends on the URL, so it streams in after the shell. */}
        <Suspense fallback={<NavList pathname={null} />}>
          <ActiveNavList />
        </Suspense>
      </nav>
      <div className="w-full border-t border-rule pt-2 md:mt-auto md:w-auto md:border-t-0 md:pt-0">
        {children}
      </div>
    </aside>
  );
}
