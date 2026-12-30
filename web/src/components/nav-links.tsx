"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type IconKey =
  | "applications"
  | "resumes"
  | "analytics"
  | "email"
  | "files"
  | "phone"
  | "guide"
  | "settings";

type Item = { href: string; label: string; icon: IconKey; also?: string[] };

const GROUPS = {
  main: [
    { href: "/", label: "Applications", icon: "applications", also: ["/applications"] },
    { href: "/resumes", label: "Resumes", icon: "resumes", also: ["/versions"] },
    { href: "/analytics", label: "Analytics", icon: "analytics" },
  ],
  optional: [
    { href: "/inbox", label: "Email", icon: "email" },
    { href: "/files", label: "Files", icon: "files" },
    { href: "/phone", label: "Phone", icon: "phone" },
  ],
  help: [
    { href: "/guide", label: "How it works", icon: "guide" },
    { href: "/settings", label: "Settings", icon: "settings" },
  ],
} satisfies Record<string, Item[]>;

const PATHS: Record<IconKey, string> = {
  applications: "M4 6.5h16M4 12h16M4 17.5h10",
  resumes: "M7 3.5h7l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z",
  analytics: "M5 19V11m5 8V6m5 13v-5m5 5V9",
  email: "M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5Zm0 1.5 8 5 8-5",
  files: "M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l1.8 2H19A1.5 1.5 0 0 1 20.5 9v8A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17V7Z",
  phone: "M8 3.5h8A1.5 1.5 0 0 1 17.5 5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5Zm3 14h2",
  guide: "M12 16.5v-4m0-4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  settings: "M12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5ZM4.5 12h2m11 0h2M12 4.5v2m0 11v2m-5.3-12.8 1.4 1.4m7.8 7.8 1.4 1.4m0-10.6-1.4 1.4m-7.8 7.8-1.4 1.4",
};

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
            className={`group flex items-center gap-2.5 rounded-[12px] px-2.5 py-2 font-display text-sm no-underline transition-colors duration-150 ${
              active
                ? "bg-raised font-semibold text-ink shadow-[inset_0_0_0_1px_var(--hair)]"
                : "font-medium text-ink-muted hover:bg-well/60 hover:text-ink"
            }`}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              className={`size-4 shrink-0 fill-none stroke-current stroke-[1.85] transition-colors ${
                active ? "text-brand" : "text-ink-faint group-hover:text-ink-muted"
              }`}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d={PATHS[item.icon]} />
            </svg>
            <span className="truncate">{item.label}</span>
            {active && <span aria-hidden className="ml-auto hidden size-1.5 rounded-full bg-brand md:block" />}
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
