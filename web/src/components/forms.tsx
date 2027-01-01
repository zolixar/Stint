"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";

import type { ActionState } from "@/app/actions";
import { STATUS_LABEL, STATUSES, type ApplicationStatus } from "@/lib/api/types";

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

type FormProps = {
  action: Action;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  /** Also start afresh whatever state you keep outside the form. */
  onReset?: () => void;
  /** Do your own checks instead of the browser's. Return false to hold the form back. */
  check?: () => boolean;
  /** The form has a `SaveBar`, which shows how it went where you can see it. */
  statusInBar?: boolean;
};

/** Whether a form is being sent, the value of the button that sent it, and how it went. */
const Sending = createContext<{ pending: boolean; by: string | null; state: ActionState }>({
  pending: false,
  by: null,
  state: null,
});

/**
 * A form bound to a server action that returns `{ error, ok }`.
 *
 * Next keeps the last few pages alive, hidden. A form that went through starts afresh the next
 * time its page is shown, instead of offering the old answers and "Saved." again. One you left
 * halfway keeps what you typed.
 */
export function ActionForm({ onReset, ...props }: FormProps) {
  const [visit, setVisit] = useState(0);
  const settled = useRef(false);
  const leave = useEffectEvent(() => {
    if (!settled.current) return;
    settled.current = false;
    setVisit((n) => n + 1);
    onReset?.();
  });
  useLayoutEffect(() => () => leave(), []);
  return <FormBody key={visit} {...props} onSettled={(done) => void (settled.current = done)} />;
}

function FormBody({
  action,
  children,
  className,
  "aria-label": ariaLabel,
  check,
  statusInBar = false,
  onSettled,
}: Omit<FormProps, "onReset"> & { onSettled: (done: boolean) => void }) {
  const run: Action = async (prev, form) => {
    onSettled(true); // first, because an action that opens another page never returns here
    const state = await action(prev, form);
    if (state?.error) onSettled(false);
    return state;
  };
  const [state, formAction, actionPending] = useActionState(run, null);
  const [transitionPending, startTransition] = useTransition();
  const [by, setBy] = useState<string | null>(null);
  const pending = actionPending || transitionPending;

  // Sent through a transition, not React's own form handling, which would empty the fields even
  // when the action reports a mistake in them.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (check && !check()) return;
    const button = (e.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(e.currentTarget, button);
    setBy(button instanceof HTMLButtonElement ? button.value : null);
    startTransition(() => {
      formAction(data);
    });
  };

  return (
    <Sending.Provider value={{ pending, by, state }}>
      <form
        action={formAction}
        onSubmit={onSubmit}
        onChange={() => onSettled(false)}
        noValidate={Boolean(check)}
        aria-label={ariaLabel}
      >
        {/* The layout is for what's in the form. How it went goes below that, on its own line. */}
        <div className={className}>{children}</div>
        {!statusInBar && <FormStatus />}
      </form>
    </Sending.Provider>
  );
}

/** What the action of the form around it returned. */
function FormStatus() {
  const { state } = useContext(Sending);
  return (
    <>
      {state?.ok && (
        <p role="status" className="mt-2.5 text-sm font-semibold text-ink">
          {state.ok}
        </p>
      )}
      {state?.error && <FormError>{state.error}</FormError>}
    </>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="mt-3 rounded-row bg-surface px-4 py-3 text-sm whitespace-pre-wrap text-alert"
    >
      {children}
    </p>
  );
}

/**
 * One filled button per view, the rest `quiet`. `danger` is for what can't be undone: filled as the
 * last step of a confirmation, and only the word in red when it is `quiet` too.
 * With a `name` and `value` it is one of several ways to send the same form.
 */
export function SubmitButton({
  children,
  pending: pendingLabel,
  quiet = false,
  danger = false,
  disabled = false,
  name,
  value,
}: {
  children: ReactNode;
  pending: string;
  quiet?: boolean;
  danger?: boolean;
  disabled?: boolean;
  name?: string;
  value?: string;
}) {
  const { pending, by } = useContext(Sending);
  const mine = pending && (value ?? "") === (by ?? "");
  return (
    <button
      type="submit"
      name={name}
      value={value}
      className={`btn ${quiet ? (danger ? "text-alert" : "") : danger ? "btn-danger" : "btn-primary"}`}
      disabled={pending || disabled}
      aria-busy={mine}
    >
      {mine ? pendingLabel : children}
    </button>
  );
}

/**
 * A bar of glass that stays in reach over a long form, and says how saving it went.
 */
export function SaveBar({ width, children }: { width: string; children: ReactNode }) {
  return (
    <div className={`sticky bottom-4 z-20 mt-10 ${width}`}>
      <div className="glass-panel px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">{children}</div>
        <div className="max-h-[38vh] overflow-y-auto">
          <FormStatus />
        </div>
      </div>
    </div>
  );
}

/** The stage of an application, saved as soon as you choose it. */
export function StatusSelect({
  applicationId,
  value,
  action,
  label,
  heading,
  onSaved,
}: {
  applicationId: number;
  value: ApplicationStatus;
  action: (form: FormData) => Promise<ActionState>;
  label: string;
  /** Text to show beside it where nothing else says what it is. */
  heading?: string;
  onSaved?: (status: ApplicationStatus) => void;
}) {
  const id = useId();
  const select = useRef<HTMLSelectElement>(null);
  const [optimistic, setOptimistic] = useOptimistic(value);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // It is off while saving, which takes the keyboard's place away. On again, it gets it back.
  const saving = useRef(false);
  useEffect(() => {
    if (saving.current && !pending) select.current?.focus();
    saving.current = pending;
  }, [pending]);

  const onChange = (next: ApplicationStatus) => {
    setError(null);
    const data = new FormData();
    data.set("application_id", String(applicationId));
    data.set("status", next);
    startTransition(async () => {
      setOptimistic(next);
      const res = await action(data);
      startTransition(() => {
        if (res?.error) setError(res.error);
        else onSaved?.(next);
      });
    });
  };

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        {heading && (
          <label className="text-label font-medium text-ink-muted" htmlFor={id}>
            {heading}
          </label>
        )}
        <select
          ref={select}
          id={id}
          name="status"
          aria-label={heading ? undefined : label}
          value={optimistic}
          disabled={pending}
          aria-busy={pending}
          onChange={(e) => onChange(e.target.value as ApplicationStatus)}
          className="capsule max-w-full"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p role="alert" className="field-error">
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
  consequence,
  label,
  confirmLabel,
  pending = "Deleting…",
}: {
  action: Action;
  hiddenName?: string;
  hiddenValue?: number;
  description?: string;
  /** What exactly goes, said right before it does. */
  consequence?: ReactNode;
  label: ReactNode;
  confirmLabel: string;
  pending?: string;
}) {
  const [armed, setArmed] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  return (
    <ActionForm action={action}>
      {hiddenName && <input type="hidden" name={hiddenName} value={hiddenValue} />}
      {description && <p className="mb-3 max-w-prose text-sm text-ink-muted">{description}</p>}
      {armed ? (
        <div role="group" aria-label={confirmLabel}>
          {consequence && <div className="mb-3 max-w-prose space-y-2 text-sm text-ink">{consequence}</div>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn"
              autoFocus
              onClick={() => {
                setArmed(false);
                setTimeout(() => opener.current?.focus()); // once it is back on the page
              }}
            >
              Cancel
            </button>
            <SubmitButton danger pending={pending}>
              {confirmLabel}
            </SubmitButton>
          </div>
        </div>
      ) : (
        <button ref={opener} type="button" className="btn" onClick={() => setArmed(true)}>
          {label}
        </button>
      )}
    </ActionForm>
  );
}

/** Pick which application something belongs to. Remounts when the saved value changes. */
export function ApplicationSelect({
  label,
  value,
  applications,
  required = false,
}: {
  label: string;
  value: number | null;
  applications: { id: number; company: string; role: string; sample: boolean }[];
  /** One has to be chosen, instead of leaving it unlinked. */
  required?: boolean;
}) {
  const id = useId();
  return (
    <>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <select
        key={value}
        id={id}
        name="job_application_id"
        required={required}
        defaultValue={value ?? ""}
        className="field w-auto max-w-full"
      >
        <option value="" disabled={required}>
          {required ? "Choose an application…" : "Not linked"}
        </option>
        {applications.map((a) => (
          <option key={a.id} value={a.id}>
            {a.company}, {a.role}
            {a.sample && " (sample)"}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * When to follow up: a day from now, a day you pick, or not at all. The days save right away. The
 * date is a form of its own, because Enter presses the first button of a form.
 */
export function FollowUpForm({
  applicationId,
  date,
  action,
  due = false,
  primary = false,
}: {
  applicationId: number;
  date: string;
  action: Action;
  /** The day has come, so the first question is whether you did it. */
  due?: boolean;
  /** This is the one thing to do on the page. */
  primary?: boolean;
}) {
  const id = useId();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <ActionForm action={action} aria-label="Follow-up reminder" className="flex flex-wrap gap-2">
        <input type="hidden" name="application_id" value={applicationId} />
        {due && (
          <SubmitButton quiet={!primary} pending="Saving…" name="remind_in" value="0">
            Done
          </SubmitButton>
        )}
        <SubmitButton quiet pending="Saving…" name="remind_in" value="3">
          In 3 days
        </SubmitButton>
        <SubmitButton quiet={!primary || due} pending="Saving…" name="remind_in" value="7">
          In a week
        </SubmitButton>
        <button
          type="button"
          className="btn"
          aria-expanded={picking}
          aria-controls={`${id}-date`}
          onClick={() => setPicking(!picking)}
        >
          Pick a date
        </button>
        {date && !due && (
          <SubmitButton quiet pending="Saving…" name="remind_in" value="0">
            Clear reminder
          </SubmitButton>
        )}
      </ActionForm>
      <div id={`${id}-date`} hidden={!picking}>
        <ActionForm action={action} aria-label="Follow-up on a day you pick" className="mt-3">
          <input type="hidden" name="application_id" value={applicationId} />
          <label className="label" htmlFor={id}>
            Follow up on
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              key={date}
              id={id}
              name="next_follow_up_at"
              type="date"
              defaultValue={date}
              required
              className="field w-auto tabular"
            />
            <SubmitButton quiet pending="Saving…">
              Save date
            </SubmitButton>
          </div>
        </ActionForm>
      </div>
    </>
  );
}
