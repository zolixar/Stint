import { connection } from "next/server";

import { api, unwrap } from "@/lib/api/client";
import type { ToolStatus } from "@/lib/api/types";

const NAMES: Record<string, string> = {
  typst: "Typst",
  pdftotext: "pdftotext",
  ollama: "Ollama",
};

/** Which local binaries the backend can use. Missing ones reveal copyable install commands. */
export async function ToolStatusList() {
  await connection();
  let tools: ToolStatus[];
  try {
    tools = await unwrap(api.GET("/api/system/tools"));
  } catch {
    return (
      <div className="text-xs leading-relaxed">
        <p className="font-medium text-red-pencil">Backend offline</p>
        <p className="mt-1 text-graphite">
          Start it from <code className="font-mono">backend/</code> with{" "}
          <code className="font-mono">.venv/bin/uvicorn app.main:app --no-access-log</code>
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-graphite">On this machine</p>
      <ul className="space-y-1 text-xs">
        {tools.map((t) => (
          <li key={t.name}>
            {t.available ? (
              <span title={t.version ?? t.path ?? ""}>
                <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-ink align-middle" />
                <span className="text-ink">{NAMES[t.name] ?? t.name}</span>
              </span>
            ) : (
              <details>
                <summary className="cursor-pointer list-none text-graphite hover:text-ink">
                  <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full border border-graphite align-middle" />
                  {NAMES[t.name] ?? t.name} not installed
                </summary>
                <p className="mt-1 pl-3 font-mono text-[11px] break-all text-graphite select-all">
                  {t.install_hint}
                </p>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
