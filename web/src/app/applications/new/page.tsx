import type { Metadata } from "next";
import Link from "next/link";

import { createApplication } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { STATUS_LABEL, STATUSES } from "@/lib/api/types";

export const metadata: Metadata = { title: "Add application" };

export default function NewApplicationPage() {
  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-sm">
        <Link href="/" className="text-graphite">
          Pipeline
        </Link>
      </p>
      <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight">Add application</h1>

      <ActionForm action={createApplication} className="mt-8 space-y-5" aria-label="New application">
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="company">
              Company
            </label>
            <input id="company" name="company" required className="field" autoComplete="off" />
          </div>
          <div>
            <label className="label" htmlFor="role">
              Role
            </label>
            <input id="role" name="role" required className="field" autoComplete="off" />
          </div>
        </div>
        <div className="grid gap-5 sm:grid-cols-[12rem_1fr]">
          <div>
            <label className="label" htmlFor="status">
              Stage
            </label>
            <select id="status" name="status" defaultValue="Saved" className="field">
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="job_url">
              Listing URL
            </label>
            <input id="job_url" name="job_url" type="url" className="field" placeholder="https://" />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="archived_jd_markdown">
            Job description
          </label>
          <textarea
            id="archived_jd_markdown"
            name="archived_jd_markdown"
            rows={14}
            className="field font-mono text-sm leading-relaxed"
            aria-describedby="jd-help"
          />
          <p id="jd-help" className="mt-1.5 text-sm text-graphite">
            Paste the whole posting. Stint keeps this copy, so you can still prepare for interviews
            if the listing comes down, and the ATS test checks your resume against its keywords.
          </p>
        </div>
        <SubmitButton pending="Adding…">Add application</SubmitButton>
      </ActionForm>
    </div>
  );
}
