"use client";

import { useId, type ComponentProps, type ReactNode } from "react";

/*
 * A labelled input with its hint or error. Ids come from `useId`, because Next keeps recent
 * pages in the document, hidden, and a fixed id would point a label at the wrong page's input.
 */

type Common = { label: string; hint?: ReactNode; error?: string; optional?: boolean; className?: string };

function Shell({
  id,
  label,
  hint,
  error,
  optional,
  className,
  children,
}: Common & { id: string; children: ReactNode }) {
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>
        {label}
        {optional && <span className="ml-1.5 font-normal text-ink-faint">optional</span>}
      </label>
      {children}
      {(error || hint) && (
        <p id={`${id}-note`} className={`mt-1.5 text-xs ${error ? "font-medium text-red-pencil" : "text-ink-muted"}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

const described = (id: string, { error, hint }: Common) => ({
  "aria-describedby": error || hint ? `${id}-note` : undefined,
  "aria-invalid": error ? true : undefined,
});

export function TextField({
  label,
  hint,
  error,
  optional,
  className,
  ...input
}: Common & Omit<ComponentProps<"input">, "id" | "className">) {
  const id = useId();
  const common = { label, hint, error, optional, className };
  return (
    <Shell id={id} {...common}>
      <input id={id} className="field" autoComplete="off" {...described(id, common)} {...input} />
    </Shell>
  );
}

export function AreaField({
  label,
  hint,
  error,
  optional,
  className,
  ...area
}: Common & Omit<ComponentProps<"textarea">, "id" | "className">) {
  const id = useId();
  const common = { label, hint, error, optional, className };
  return (
    <Shell id={id} {...common}>
      <textarea id={id} className="field block leading-relaxed" {...described(id, common)} {...area} />
    </Shell>
  );
}

export function SelectField({
  label,
  hint,
  error,
  optional,
  className,
  children,
  ...select
}: Common & Omit<ComponentProps<"select">, "id" | "className">) {
  const id = useId();
  const common = { label, hint, error, optional, className };
  return (
    <Shell id={id} {...common}>
      <select id={id} className="field" {...described(id, common)} {...select}>
        {children}
      </select>
    </Shell>
  );
}
