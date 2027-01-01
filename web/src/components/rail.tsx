import Image from "next/image";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import icon from "@/app/icon.png";
import { ActiveNav, Nav } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";

/** `children` is what keeps Stint from working. It stays in sight when the menu is closed. */
export function Rail({ children }: { children: ReactNode }) {
  const brand = (
    <Link href="/" className="hit inline-flex items-center gap-2.5 no-underline" aria-label="Stint, all applications">
      <Image src={icon} alt="" width={28} height={28} unoptimized className="size-7" />
      <span className="text-lg font-medium tracking-[0.009em] text-ink">stint</span>
    </Link>
  );
  return (
    <aside className="flex flex-col border-b border-frame bg-paper px-4 py-3 lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-3 lg:py-6 dark:bg-surface">
      {/* The section depends on the URL, so it streams in after the shell. */}
      <Suspense
        fallback={
          <Nav pathname={null} brand={brand}>
            <ThemeToggle />
          </Nav>
        }
      >
        <ActiveNav brand={brand}>
          <ThemeToggle />
        </ActiveNav>
      </Suspense>
      {children}
    </aside>
  );
}
