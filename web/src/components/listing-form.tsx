"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useRef, useState, useTransition, type FormEvent } from "react";

import { createApplication, readListing } from "@/app/actions";
import { AreaField, SelectField, TextField } from "@/components/fields";
import { ActionForm, FormError, SubmitButton } from "@/components/forms";
import { STATUS_LABEL, STATUSES } from "@/lib/api/types";
import { listJoin, safeHttpUrl } from "@/lib/format";

/** On the first-run guide: a link is all it takes to start. */
export function LinkStart() {
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const link = String(new FormData(e.currentTarget).get("link") ?? "");
    start(() => router.push(`/applications/new?${new URLSearchParams({ link })}`));
  };
  return (
    <form onSubmit={onSubmit} className="mt-3">
      <label className="label" htmlFor={id}>
        Link to the listing
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          name="link"
          type="url"
          required
          placeholder="https://"
          autoComplete="off"
          className="field min-w-0 flex-1 basis-48"
        />
        <button type="submit" className="btn min-h-[2.4rem]" disabled={pending}>
          {pending ? "Opening…" : "Add this job"}
        </button>
      </div>
      <p className="mt-2 text-sm">
        <Link href="/applications/new" className="text-blue-pencil">
          Or type it in
        </Link>
      </p>
    </form>
  );
}

type Values = { company: string; role: string; description: string };
const EMPTY: Values = { company: "", role: "", description: "" };

/** A new application. A link to the listing fills in the rest; everything can be typed too. */
export function ListingForm({ link: given }: { link: string }) {
  const [link, setLink] = useState(given);
  const [values, setValues] = useState(EMPTY);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, start] = useTransition();

  const read = () =>
    start(async () => {
      setError(null);
      setNote(null);
      const res = await readListing(link);
      if (!res.listing) {
        setError(res.error ?? "Stint couldn't read this page. Paste the description instead.");
        return;
      }
      const found = res.listing;
      // Never empty a field you've already filled in.
      setValues((v) => ({
        company: found.company ?? v.company,
        role: found.role ?? v.role,
        description: found.description ?? v.description,
      }));
      const missing = [
        !found.company && "the company",
        !found.role && "the role",
        !found.description && "the description",
      ].filter((m): m is string => Boolean(m));
      const site = safeHttpUrl(link)?.hostname.replace(/^www\./, "") ?? "the page";
      setNote(
        missing.length
          ? `Read from ${site}, which doesn't say ${listJoin(missing)} clearly. Add that yourself.`
          : `Filled in from ${site}. Check it before you add the job.`,
      );
    });

  // Arriving from the guide with a link: read it without asking for another click.
  const readGiven = useEffectEvent(read);
  const started = useRef(false);
  useEffect(() => {
    if (!given || started.current) return;
    started.current = true;
    readGiven();
  }, [given]);

  const set = (key: keyof Values) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  return (
    <ActionForm
      action={createApplication}
      onReset={() => {
        setLink("");
        setValues(EMPTY);
        setNote(null);
        setError(null);
      }}
      className="mt-8 space-y-6"
      aria-label="New application"
    >
      <div>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label="Link to the listing"
            name="job_url"
            type="url"
            placeholder="https://"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              // Enter here means "read this link", not "add the job".
              if (e.key !== "Enter" || !link.trim()) return;
              e.preventDefault();
              read();
            }}
            className="min-w-0 flex-1 basis-72"
          />
          <button
            type="button"
            className="btn-quiet min-h-[2.4rem]"
            disabled={reading || !link.trim()}
            aria-busy={reading}
            onClick={read}
          >
            {reading ? "Reading the page…" : "Fill in the rest"}
          </button>
        </div>
        {error ? (
          <FormError>{error}</FormError>
        ) : (
          <p role="status" className={`mt-1.5 text-sm ${note ? "text-blue-pencil" : "text-graphite"}`}>
            {note ?? "Stint opens the page to read it, and keeps a copy in case it's taken down."}
          </p>
        )}
      </div>

      <div className="grid gap-x-5 gap-y-6 sm:grid-cols-2">
        <TextField label="Company" name="company" required value={values.company} onChange={set("company")} />
        <TextField label="Role" name="role" required value={values.role} onChange={set("role")} />
      </div>
      <AreaField
        label="Job description"
        name="archived_jd_markdown"
        rows={12}
        value={values.description}
        onChange={set("description")}
        hint="The whole text. Stint matches your resume against it."
      />
      <SelectField label="Where are you with it?" name="status" defaultValue="Saved" className="max-w-56">
        {STATUSES.map((s) => (
          <option key={s} value={s}>
            {s === "Saved" ? "Not applied yet" : STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <SubmitButton pending="Adding…" disabled={reading}>
        Add job
      </SubmitButton>
    </ActionForm>
  );
}
