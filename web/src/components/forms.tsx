"use client";

import {
  createContext,
  useActionState,
  useContext,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { useFormStatus } from "react-dom";

import type { ActionState } from "@/app/actions";
import { STATUS_LABEL, STATUSES, type ApplicationStatus } from "@/lib/api/types";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

const FormPendingContext = createContext(false);

/**
 * A form bound to a server action that returns `{ error, ok }`.
 * Submits via `startTransition` instead of React 19's native form reset so validation errors
 * never wipe unsaved user edits.
 */
export function ActionForm({
  action,
  children,
  className,
  "aria-label": ariaLabel,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const [state, formAction, actionPending] = useActionState(action, null);
  const [transitionPending, startTransition] = useTransition();
  const pending = actionPending || transitionPending;

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => {
      formAction(data);
    });
  };

  return (
    <FormPendingContext.Provider value={pending}>
      <form
        action={formAction}
        onSubmit={onSubmit}
        className={className}
        aria-label={ariaLabel}
      >
        {children}
        {state?.ok && !state.error && (
          <p role="status" className="mt-2 text-sm text-graphite">
            {state.ok}
          </p>
        )}
        {state?.error && (
          <p
            role="alert"
            className="mt-3 border-l-2 border-red-pencil bg-red-wash px-3 py-2 text-sm whitespace-pre-wrap text-red-pencil"
          >
            {state.error}
          </p>
        )}
      </form>
    </FormPendingContext.Provider>
  );
}

export function SubmitButton({
  children,
  pending: pendingLabel,
  quiet = false,
  disabled = false,
}: {
  children: ReactNode;
  pending: string;
  quiet?: boolean;
  disabled?: boolean;
}) {
  const { pending: nativePending } = useFormStatus();
  const contextPending = useContext(FormPendingContext);
  const pending = nativePending || contextPending;
  return (
    <button
      type="submit"
      className={quiet ? "btn-quiet" : "btn"}
      disabled={pending || disabled}
      aria-busy={pending}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Controlled stage selector: saves immediately, never snaps back after refresh, surfaces errors inline. */
export function StatusSelect({
  applicationId,
  value,
  action,
  label,
}: {
  applicationId: number;
  value: ApplicationStatus;
  action: (form: FormData) => Promise<ActionState>;
  label: string;
}) {
  const [optimistic, setOptimistic] = useOptimistic(value);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const onChange = (next: ApplicationStatus) => {
    setError(null);
    const data = new FormData();
    data.set("application_id", String(applicationId));
    data.set("status", next);
    startTransition(async () => {
      setOptimistic(next);
      const res = await action(data);
      if (res?.error) setError(res.error);
    });
  };

  return (
    <div>
      <div className="flex items-center gap-2">
        <label className="sr-only" htmlFor={`status-${applicationId}`}>
          {label}
        </label>
        <select
          id={`status-${applicationId}`}
          name="status"
          value={optimistic}
          disabled={pending}
          aria-busy={pending}
          onChange={(e) => onChange(e.target.value as ApplicationStatus)}
          className="rounded-[3px] border border-rule bg-sheet py-1 pr-7 pl-2 text-sm disabled:opacity-60"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-pencil">
          {error}
        </p>
      )}
    </div>
  );
}

/** Two-step confirmation for permanent deletes so a single misclick never wipes data. */
export function ConfirmDeleteForm({
  action,
  hiddenName,
  hiddenValue,
  description,
  label,
  confirmLabel,
}: {
  action: Action;
  hiddenName: string;
  hiddenValue: number;
  description: string;
  label: string;
  confirmLabel: string;
}) {
  const [armed, setArmed] = useState(false);

  return (
    <ActionForm action={action}>
      <input type="hidden" name={hiddenName} value={hiddenValue} />
      <p className="mb-3 text-sm text-graphite">{description}</p>
      {armed ? (
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending="Deleting…">{confirmLabel}</SubmitButton>
          <button type="button" className="btn-quiet" onClick={() => setArmed(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="btn-quiet" onClick={() => setArmed(true)}>
          {label}
        </button>
      )}
    </ActionForm>
  );
}

/** Controlled file-to-application linker so React 19 form reset never snaps the select back. */
export function LibraryLinkForm({
  fileId,
  fileName,
  applicationId,
  applications,
  action,
}: {
  fileId: number;
  fileName: string;
  applicationId: number | null;
  applications: { id: number; company: string }[];
  action: Action;
}) {
  const serverValue = applicationId ? String(applicationId) : "";
  const [prevServer, setPrevServer] = useState(serverValue);
  const [selected, setSelected] = useState(serverValue);
  if (prevServer !== serverValue) {
    setPrevServer(serverValue);
    setSelected(serverValue);
  }

  return (
    <ActionForm action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="file_id" value={fileId} />
      <label className="sr-only" htmlFor={`link-${fileId}`}>
        Application for {fileName}
      </label>
      <select
        id={`link-${fileId}`}
        name="job_application_id"
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
        className="field w-auto max-w-56"
      >
        <option value="">Not linked</option>
        {applications.map((a) => (
          <option key={a.id} value={a.id}>
            {a.company}
          </option>
        ))}
      </select>
      <SubmitButton quiet pending="Saving…">
        Save
      </SubmitButton>
    </ActionForm>
  );
}

/** Quick follow-up date editor with +3d, +1w and Clear presets alongside the native date input. */
export function FollowUpForm({
  applicationId,
  initialDate,
  overdueDays,
  action,
}: {
  applicationId: number;
  initialDate: string;
  overdueDays: number | null;
  action: Action;
}) {
  const [prevInitial, setPrevInitial] = useState(initialDate);
  const [dateValue, setDateValue] = useState(initialDate);
  const inputRef = useRef<HTMLInputElement>(null);

  if (prevInitial !== initialDate) {
    setPrevInitial(initialDate);
    setDateValue(initialDate);
  }

  const offsetDate = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    setDateValue(`${yyyy}-${mm}-${dd}`);
    inputRef.current?.focus();
  };

  return (
    <ActionForm action={action} className="mt-5" aria-label="Follow-up date">
      <input type="hidden" name="application_id" value={applicationId} />
      <div className="flex flex-wrap items-end gap-2.5">
        <div>
          <label className="label" htmlFor="next_follow_up_at">
            Follow up on
          </label>
          <input
            ref={inputRef}
            id="next_follow_up_at"
            name="next_follow_up_at"
            type="date"
            value={dateValue}
            onChange={(e) => setDateValue(e.target.value)}
            className="field w-auto"
          />
        </div>
        <SubmitButton quiet pending="Saving…">
          Save date
        </SubmitButton>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn-quiet" onClick={() => offsetDate(3)}>
            +3d
          </button>
          <button type="button" className="btn-quiet" onClick={() => offsetDate(7)}>
            +1w
          </button>
          {dateValue && (
            <button type="button" className="btn-quiet" onClick={() => setDateValue("")}>
              Clear
            </button>
          )}
        </div>
        {overdueDays !== null && overdueDays > 0 && (
          <p className="pb-2 text-sm text-red-pencil">
            Overdue by {overdueDays} {overdueDays === 1 ? "day" : "days"}
          </p>
        )}
      </div>
    </ActionForm>
  );
}
