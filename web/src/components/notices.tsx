import Link from "next/link";
import { connection } from "next/server";

import { removeSample } from "@/app/actions";
import { ActionForm, SubmitButton } from "@/components/forms";
import { api, getWorkspace, unwrap } from "@/lib/api/client";

/** In the rail, and only when something keeps Stint from working. */
export async function Trouble() {
  await connection();
  const tools = await unwrap(api.GET("/api/system/tools")).catch(() => null);
  const typst = tools?.find((t) => t.name === "typst");
  if (typst?.available) return null;
  return (
    <div
      role="status"
      className="card-glass card-glass-danger mt-4 w-full rounded-[18px] p-3.5 text-xs leading-relaxed"
    >
      <p className="flex items-center gap-1.5 font-display font-bold text-red-pencil">
        <span aria-hidden className="inline-block size-2 rounded-full bg-danger" />
        {tools ? "Stint can't make PDFs" : "Stint's engine isn't running"}
      </p>
      <p className="mt-1 text-ink-muted">
        {tools ? (
          <>
            It needs a free tool called Typst.{" "}
            <Link href="/settings#tools" className="font-medium text-blue-pencil hover:underline">
              How to install it
            </Link>
          </>
        ) : (
          "Quit Stint and open it again."
        )}
      </p>
    </div>
  );
}

/** Above every page while the sample data is in, so nobody takes it for their own. */
export async function SampleBanner() {
  await connection();
  const workspace = await unwrap(getWorkspace()).catch(() => null);
  if (!workspace?.sample) return null;
  return (
    <div className="mb-7 max-w-7xl">
      <ActionForm
        action={removeSample}
        aria-label="Sample data"
        className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5 rounded-[20px] border border-hair bg-[var(--banner-bg)] px-4 py-3 text-sm"
      >
        <p className="flex flex-wrap items-center gap-2.5 text-ink-muted">
          <span className="pill pill-blue pill-rule">Sample</span>
          <span>You&apos;re looking around with sample data: a made-up person&apos;s resume and applications.</span>
        </p>
        <SubmitButton quiet pending="Removing…">
          Remove it and start with mine
        </SubmitButton>
      </ActionForm>
    </div>
  );
}
