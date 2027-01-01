import Link from "next/link";
import { connection } from "next/server";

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
      className={`card mt-4 w-full p-3.5 text-label ${tools ? "" : "engine-trouble"}`}
    >
      <p className="font-semibold text-alert">
        {tools ? "Stint can't make PDFs" : "Stint's engine isn't running"}
      </p>
      <p className="mt-1 text-ink-muted">
        {tools ? (
          <>
            It needs a free tool called Typst.{" "}
            <Link href="/settings#tools" className="link">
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
    <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-ink-muted">
      Sample data is loaded
      <Link href="/settings#data" className="link hit">
        Manage sample data
      </Link>
    </p>
  );
}
