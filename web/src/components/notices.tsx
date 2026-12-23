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
    <div role="status" className="w-full border-l-2 border-red-pencil pl-2.5 text-xs leading-relaxed md:mt-5">
      <p className="font-medium text-red-pencil">
        {tools ? "Stint can't make PDFs" : "Stint's engine isn't running"}
      </p>
      <p className="mt-0.5 text-graphite">
        {tools ? (
          <>
            It needs a free tool called Typst.{" "}
            <Link href="/settings#tools" className="text-blue-pencil">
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
    <ActionForm
      action={removeSample}
      aria-label="Sample data"
      className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-l-2 border-blue-pencil bg-blue-wash px-4 py-2.5"
    >
      <p>You&apos;re looking around with sample data: a made-up person&apos;s resume and applications.</p>
      <SubmitButton quiet pending="Removing…">
        Remove it and start with mine
      </SubmitButton>
    </ActionForm>
  );
}
