"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useRef, useState, useTransition, type FormEvent } from "react";

import { createApplication, readListing } from "@/app/actions";
import { AreaField, SelectField, TextField } from "@/components/fields";
import { ActionForm, FormError, SubmitButton } from "@/components/forms";
import { STATUS_LABEL, STATUSES } from "@/lib/api/types";
import { listJoin, webAddress } from "@/lib/format";
import { fillIn, type Filled, type ListingValues } from "@/lib/listing-draft";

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
          inputMode="url"
          required
          placeholder="https://"
          autoComplete="off"
          className="field min-w-0 flex-1 basis-48"
        />
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Opening…" : "Add this job"}
        </button>
      </div>
      <p className="mt-2 text-xs">
        <Link href="/applications/new" className="link">
          Or type it in
        </Link>
      </p>
    </form>
  );
}

const EMPTY: ListingValues = { company: "", role: "", description: "" };
const NAME: Record<keyof ListingValues, string> = {
  company: "company",
  role: "role",
  description: "description",
};

/** A new application. A link to the listing fills in what is still empty; everything can be typed too. */
export function ListingForm({ link: given }: { link: string }) {
  const [link, setLink] = useState(given);
  const [values, setValues] = useState(EMPTY);
  /** What Stint put in itself. As long as you leave it alone, another page may replace it. */
  const [filled, setFilled] = useState<Filled>({});
  /** What the page says where you wrote something else. Yours stays until you choose the other. */
  const [other, setOther] = useState<Filled>({});
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [stage, setStage] = useState("Saved");
  /** Goes up when an answer that is still on its way is no longer wanted. */
  const turn = useRef(0);
  const latest = useRef({ values, filled });
  useEffect(() => {
    latest.current = { values, filled };
  });
  const description = useRef<HTMLDivElement>(null);

  const forget = () => {
    turn.current++;
    setReading(false);
    setNote(null);
    setError(null);
    setOther({});
  };

  const read = async () => {
    forget();
    const mine = turn.current;
    setReading(true);
    const res = await readListing(link).catch(() => ({ error: "Stint's engine didn't answer.", listing: undefined }));
    if (mine !== turn.current) return; // another link by now, or the form was left
    setReading(false);
    if (!res.listing) {
      setError(res.error ?? "");
      return;
    }
    const next = fillIn(latest.current.values, latest.current.filled, res.listing);
    setValues(next.values);
    setFilled(next.filled);
    setOther(next.other);
    const found = res.listing;
    const missing = [
      !found.company && "the company",
      !found.role && "the role",
      !found.description && "the description",
    ].filter((m): m is string => Boolean(m));
    const site = webAddress(link)?.hostname.replace(/^www\./, "") ?? "the page";
    setNote(
      missing.length
        ? `Read from ${site}, which doesn't say ${listJoin(missing)} clearly. Add that yourself.`
        : `Read from ${site}. Check it before you add the job.`,
    );
  };

  const readGiven = useEffectEvent(read);
  const started = useRef(false);
  useEffect(() => {
    if (!given || started.current) return;
    started.current = true;
    void readGiven();
  }, [given]);
  useEffect(() => () => void turn.current++, []);

  const set = (key: keyof ListingValues) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));
  const conflicts = (Object.keys(other) as (keyof ListingValues)[]).filter((k) => other[k] !== undefined);

  return (
    <ActionForm
      action={createApplication}
      onReset={() => {
        forget();
        setLink("");
        setValues(EMPTY);
        setFilled({});
        setStage("Saved");
      }}
      className="card mt-7 space-y-6 p-5 sm:p-6"
      aria-label="New application"
    >
      <div>
        <div className="flex flex-wrap items-end gap-2.5">
          <TextField
            label="Link to the listing"
            optional
            name="job_url"
            inputMode="url"
            placeholder="https://"
            value={link}
            onChange={(e) => {
              forget();
              setLink(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !link.trim()) return;
              e.preventDefault(); // or it would add the job before the page is read
              if (!reading) void read();
            }}
            className="min-w-0 flex-1 basis-72"
          />
          <button
            type="button"
            className="btn"
            disabled={reading || !link.trim()}
            aria-busy={reading}
            onClick={() => void read()}
          >
            {reading ? "Reading…" : "Read listing"}
          </button>
        </div>
        {error !== null ? (
          <FormError>
            {`We couldn't read this link. Paste the job description below.${error ? `\n${error}` : ""}`}
          </FormError>
        ) : (
          <p role="status" className={`mt-2 text-xs ${note ? "font-medium text-ink" : "text-ink-muted"}`}>
            {reading
              ? "Reading the page. You can go on typing: what you write stays."
              : (note ?? "Reading the page only fills in the form. Stint saves a copy of it when you add the job.")}
          </p>
        )}
        <button
          type="button"
          className="link mt-2 text-sm"
          onClick={() => description.current?.querySelector("textarea")?.focus()}
        >
          Paste description
        </button>
      </div>

      <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2">
        <TextField label="Company" name="company" required value={values.company} onChange={set("company")} />
        <TextField label="Role" name="role" required value={values.role} onChange={set("role")} />
      </div>
      <div ref={description}>
        <AreaField
          label="Job description"
          optional
          name="archived_jd_markdown"
          rows={10}
          value={values.description}
          onChange={set("description")}
          hint="The whole text. Stint matches your resume against it."
        />
      </div>

      {conflicts.length > 0 && (
        <div role="status" className="rounded-row bg-surface p-4 text-sm">
          <p className="font-semibold text-ink">The page says something else than you wrote</p>
          <ul className="mt-2 space-y-2">
            {conflicts.map((key) => (
              <li key={key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                <span className="min-w-0 flex-1 basis-52 text-ink-muted">
                  <span className="capitalize">{NAME[key]}</span>:{" "}
                  <span className="text-ink">
                    {key === "description" ? `${other[key]!.slice(0, 90).trim()}…` : other[key]}
                  </span>
                </span>
                <button
                  type="button"
                  className="capsule"
                  onClick={() => {
                    setValues((v) => ({ ...v, [key]: other[key]! }));
                    setFilled((f) => ({ ...f, [key]: other[key] }));
                    setOther((o) => ({ ...o, [key]: undefined }));
                  }}
                >
                  Use the page&apos;s {NAME[key]}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-x-5 gap-y-4 border-t border-hairline pt-5">
        <SelectField
          label="Where are you with it?"
          name="status"
          value={stage}
          onChange={(e) => setStage(e.target.value)}
          className="w-56 max-w-full"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === "Saved" ? "Not applied yet" : STATUS_LABEL[s]}
            </option>
          ))}
        </SelectField>
        {stage !== "Saved" && <AppliedOn />}
        <div className="ml-auto">
          <SubmitButton pending="Adding…" disabled={reading}>
            Add job
          </SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}

/** Today unless you say otherwise. The day of this computer, as everywhere in Stint. */
function AppliedOn() {
  const [today] = useState(() => new Date().toLocaleDateString("en-CA"));
  return (
    <TextField
      label="Date applied"
      name="applied_on"
      type="date"
      required
      defaultValue={today}
      max={today}
      className="w-44 tabular"
    />
  );
}
