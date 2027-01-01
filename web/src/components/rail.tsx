import Image from "next/image";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import icon from "@/app/icon.png";
import { ActiveNavList, NavList } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";

/** In a narrow window all links share the same lines. Next to the page each group has its own. */
const column = "contents md:flex md:flex-col md:gap-1";

export function Rail({ children }: { children: ReactNode }) {
  return (
    <aside className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-frame bg-paper dark:bg-surface px-4 py-3.5 md:sticky md:top-0 md:h-screen md:flex-col md:flex-nowrap md:items-stretch md:justify-start md:gap-0 md:overflow-y-auto md:border-r md:border-b-0 md:px-4 md:py-6">
      <div className="flex w-full items-center justify-between gap-3 md:w-auto md:px-1.5">
        <Link href="/" className="inline-flex items-center gap-2.5 no-underline">
          <Image src={icon} alt="" width={28} height={28} unoptimized className="size-7" />
          <span className="text-lg font-medium tracking-[0.009em] text-ink">stint</span>
        </Link>
        <ThemeToggle />
      </div>

      <nav aria-label="Main" className="flex w-full flex-wrap gap-1 md:mt-7 md:w-auto md:flex-1 md:flex-col md:flex-nowrap md:gap-0">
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
