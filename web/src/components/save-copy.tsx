"use client";

import type { Resume } from "@/lib/api/types";

/** Everything in the resume as a file, to keep as a backup or open in another Stint. */
export function SaveCopy({ name, resume }: { name: string; resume: Resume }) {
  const save = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(resume, null, 2)], { type: "application/json;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "resume"}.json`;
    link.click();
    // The Mac app's web view reads the file a moment after the click.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <button type="button" className="btn-quiet" onClick={save}>
      Save as .json
    </button>
  );
}
