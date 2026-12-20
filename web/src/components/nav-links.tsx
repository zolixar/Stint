"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "Pipeline", match: (p: string) => p === "/" || p.startsWith("/applications") },
  {
    href: "/resumes",
    label: "Resumes",
    match: (p: string) => p.startsWith("/resumes") || p.startsWith("/versions"),
  },
  { href: "/analytics", label: "Analytics", match: (p: string) => p.startsWith("/analytics") },
  { href: "/inbox", label: "Inbox", match: (p: string) => p.startsWith("/inbox") },
  { href: "/files", label: "Files", match: (p: string) => p.startsWith("/files") },
  { href: "/phone", label: "Phone", match: (p: string) => p.startsWith("/phone") },
];

/** Plain links; `pathname` null means "unknown yet" (the prerendered shell). */
export function NavList({ pathname }: { pathname: string | null }) {
  return (
    <>
      {NAV.map((item) => {
        const active = pathname !== null && item.match(pathname);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`no-underline md:-mx-2 md:rounded-[3px] md:px-2 md:py-1.5 ${
              active ? "font-semibold text-ink md:bg-wash" : "text-graphite hover:text-ink"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}

/** Highlights the current section. Render inside <Suspense> with <NavList pathname={null} />. */
export function ActiveNavList() {
  return <NavList pathname={usePathname()} />;
}
