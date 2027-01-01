"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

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

/** Every section, once: the rail, the menu of a narrow window and its title all read this. */
const GROUPS: { name?: string; items: Item[] }[] = [
  {
    items: [
      { href: "/", label: "Applications", icon: "applications", also: ["/applications"] },
      { href: "/resumes", label: "Resumes", icon: "resumes", also: ["/versions"] },
      { href: "/analytics", label: "Analytics", icon: "analytics" },
    ],
  },
  {
    name: "Connections",
    items: [
      { href: "/inbox", label: "Email", icon: "email" },
      { href: "/files", label: "Files", icon: "files" },
      { href: "/phone", label: "Phone", icon: "phone" },
    ],
  },
  {
    items: [
      { href: "/guide", label: "How it works", icon: "guide" },
      { href: "/settings", label: "Settings", icon: "settings" },
    ],
  },
];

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

/**
 * The rail beside the page or, in a narrow window, a bar with the section you're in and a menu.
 * `pathname` null means "unknown yet": the prerendered shell. `children` sit beside the name.
 */
export function Nav({ pathname, brand, children }: { pathname: string | null; brand: ReactNode; children: ReactNode }) {
  const [openOn, setOpenOn] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = pathname !== null && openOn === pathname; // so another page never starts with it open
  const here = pathname === null ? undefined : GROUPS.flatMap((g) => g.items).find((i) => isActive(i, pathname));

  const close = () => {
    setOpenOn(null);
    button.current?.focus({ preventScroll: true }); // does nothing where there is only the rail
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) close();
  };
  const onFollow = (e: MouseEvent) => {
    if (open && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) close();
  };

  return (
    <div className="contents" onKeyDown={onKeyDown}>
      <div className="flex items-center gap-3 lg:px-1.5">
        {brand}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-muted lg:invisible">{here?.label}</span>
        {children}
        <button
          ref={button}
          type="button"
          className="capsule lg:hidden"
          aria-expanded={open}
          aria-controls="main-menu"
          onClick={() => setOpenOn(open ? null : pathname)}
        >
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-[1.85]">
            <path strokeLinecap="round" d={open ? "M6 6l12 12M18 6 6 18" : "M4 7h16M4 12h16M4 17h16"} />
          </svg>
          Menu
        </button>
      </div>
      <nav
        id="main-menu"
        aria-label="Main"
        className={`${open ? "grid sm:grid-cols-3" : "hidden"} mt-3 gap-x-6 gap-y-4 border-t border-hairline pt-3 lg:mt-7 lg:flex lg:flex-1 lg:flex-col lg:gap-6 lg:border-0 lg:pt-0`}
      >
        {GROUPS.map((group, i) => (
          <div
            key={group.items[0].href}
            role="group"
            aria-label={group.name}
            className={`flex flex-col gap-0.5 ${i === GROUPS.length - 1 ? "lg:mt-auto" : ""}`}
          >
            {group.name && (
              <p aria-hidden className="group-label mb-1 px-3">
                {group.name}
              </p>
            )}
            {group.items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={onFollow}
                aria-current={item === here ? "page" : undefined}
                className="nav-row"
              >
                <svg
                  aria-hidden
                  viewBox="0 0 24 24"
                  className="size-4 shrink-0 fill-none stroke-current stroke-[1.85]"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d={PATHS[item.icon]} />
                </svg>
                <span className="truncate">{item.label}</span>
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </div>
  );
}

/** Knows the current section. Render inside <Suspense> with <Nav pathname={null} />. */
export function ActiveNav(props: { brand: ReactNode; children: ReactNode }) {
  return <Nav {...props} pathname={usePathname()} />;
}
