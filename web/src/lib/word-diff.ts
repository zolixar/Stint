/**
 * Word-level diff for proofreading a single edited sentence.
 *
 * Tokens are words or single punctuation marks, each with its trailing whitespace, so
 * joining every token of one side reproduces it exactly. Inner punctuation stays inside a
 * word ("1.2M", "Node.js", "on-call", "C++"); a trailing comma or period is its own token,
 * so "services." -> "services," marks only the punctuation. LCS; sentences are short.
 */

/** For "same" ops, `before` holds the before-side text when its whitespace differs. */
export type DiffOp = { kind: "same" | "del" | "ins"; text: string; before?: string };

const TOKEN = /[\p{L}\p{N}]+(?:[.'’\-/+#%][\p{L}\p{N}]+)*[+#%]*\s*|[^\s\p{L}\p{N}]\s*|\s+/gu;

export function tokenize(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

const core = (token: string) => token.trimEnd();

export function wordDiff(before: string, after: string): DiffOp[] {
  const a = tokenize(before);
  const b = tokenize(after);
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = LCS length of a[i:] and b[j:]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        core(a[i]) === core(b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  const push = (kind: DiffOp["kind"], text: string, beforeText = text) => {
    const last = ops[ops.length - 1];
    if (last && last.kind === kind) {
      if (kind === "same") last.before = (last.before ?? last.text) + beforeText;
      last.text += text;
    } else {
      ops.push(kind === "same" ? { kind, text, before: beforeText } : { kind, text });
    }
  };

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (core(a[i]) === core(b[j])) {
      push("same", b[j], a[i]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push("del", a[i++]);
    } else {
      push("ins", b[j++]);
    }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("ins", b[j++]);
  return ops;
}

/** The text of one side of the diff: "before" drops insertions, "after" drops deletions. */
export function side(ops: DiffOp[], which: "before" | "after"): DiffOp[] {
  const drop = which === "before" ? "ins" : "del";
  return ops
    .filter((op) => op.kind !== drop)
    .map((op) => (which === "before" && op.kind === "same" ? { ...op, text: op.before ?? op.text } : op));
}

/**
 * Ops formatted for single-line inline display: if a "same" op lost trailing space in `after`
 * right before a deleted word ("foo bar" -> "foo"), restore the separating space so the struck
 * word never collides visually with the preceding unchanged word.
 */
export function inlineOps(ops: DiffOp[]): DiffOp[] {
  return ops.map((op, i) => {
    const next = ops[i + 1];
    if (
      op.kind === "same" &&
      next?.kind === "del" &&
      op.before &&
      !/\s$/.test(op.text) &&
      /\s$/.test(op.before) &&
      !/^\s/.test(next.text)
    ) {
      return { ...op, text: `${op.text} ` };
    }
    return op;
  });
}
