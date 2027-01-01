"use client";

import { usePathname, useRouter } from "next/navigation";
import { useId, useTransition } from "react";

/** Which of your resumes the version is made from. Choosing another one starts over with it. */
export function SourcePicker({ current, resumes }: { current: number; resumes: { id: number; name: string }[] }) {
  const id = useId();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, start] = useTransition();
  return (
    <div className="mt-5 flex flex-wrap items-center gap-2.5">
      <label htmlFor={id} className="text-label font-medium text-ink-muted">
        Made from
      </label>
      <select
        id={id}
        value={current}
        disabled={pending}
        aria-busy={pending}
        onChange={(e) => {
          const next = e.target.value;
          start(() => router.replace(`${pathname}?master=${next}`, { scroll: false }));
        }}
        className="capsule max-w-full"
      >
        {resumes.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </div>
  );
}
