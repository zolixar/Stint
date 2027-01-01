"use client";

import type { Resume } from "@/lib/api/types";

/** This one resume as a file, for adding it to Stint again, here or on another Mac. */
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
    <button type="button" className="btn" onClick={save}>
      Export JSON
    </button>
  );
}
