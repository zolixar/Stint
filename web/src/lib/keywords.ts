/** Finds a job's keywords in text the way `term_pattern` in the backend's ats.py does. */

/** Common English words, or two letters, when their case is ignored. */
const CASE_SENSITIVE_TERMS = new Set(
  "rest rag go c r s3 ai ci ml qa ui ux os db io vm ip id pr pm bi vr ar xr".split(" "),
);

export function needsExactCase(term: string): boolean {
  return CASE_SENSITIVE_TERMS.has(term.toLowerCase()) || (term.length <= 2 && /^[a-z]+$/i.test(term));
}

/** `term` as a whole word, in any case unless it would be mistaken for another word. */
export function keywordPattern(term: string, flags = ""): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "Go-to-market" and "Go-live" aren't the language.
  const prose = term === "Go" ? "(?!-(?:to|live|getter)\\b)" : "";
  return new RegExp(`(?<![\\w+#.])${escaped}(?![\\w+#])${prose}`, needsExactCase(term) ? flags : `${flags}i`);
}
