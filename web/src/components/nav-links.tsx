"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Item = { href: string; label: string; also?: string[] };

const GROUPS = {
  main: [
    { href: "/", label: "Applications", also: ["/applications"] },
    { href: "/resumes", label: "Resumes", also: ["/versions"] },
    { href: "/analytics", label: "Analytics" },
  ],
  optional: [
    { href: "/inbox", label: "Email" },
    { href: "/files", label: "Files" },
    { href: "/phone", label: "Phone" },
  ],
  help: [
    { href: "/guide", label: "How it works" },
    { href: "/settings", label: "Settings" },
  ],
} satisfies Record<string, Item[]>;

function isActive({ href, also = [] }: Item, pathname: string): boolean {
  if (href === "/" && pathname === "/") return true;
  return [...(href === "/" ? [] : [href]), ...also].some((p) => pathname.startsWith(p));
}

/** Plain links; `pathname` null means "unknown yet" (the prerendered shell). */
export function NavList({ group, pathname }: { group: keyof typeof GROUPS; pathname: string | null }) {
  return (
    <>
      {GROUPS[group].map((item: Item) => {
        const active = pathname !== null && isActive(item, pathname);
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
export function ActiveNavList({ group }: { group: keyof typeof GROUPS }) {
  return <NavList group={group} pathname={usePathname()} />;
}
