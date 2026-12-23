import type { ReactNode } from "react";

type Block = { kind: "heading" | "text"; text: string } | { kind: "list"; items: string[] };

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    const item = /^(?:[-*+•–]|\d+[.)])\s+(.+)$/.exec(line);
    if (!line) open = null;
    else if (heading) {
      blocks.push({ kind: "heading", text: heading[1] });
      open = null;
    } else if (item) {
      if (open?.kind !== "list") blocks.push((open = { kind: "list", items: [] }));
      open.items.push(item[1]);
    } else if (open?.kind === "text") open.text += `\n${line}`;
    // A line right after an item belongs to it when it was indented, as wrapped text is.
    else if (open?.kind === "list" && /^\s/.test(raw)) open.items.push(`${open.items.pop()} ${line}`);
    else blocks.push((open = { kind: "text", text: line }));
  }
  return blocks;
}

const INLINE = /\\([\\`*_{}[\]()#+\-.!|>~])|\*\*(?=\S)(.+?)(?<=\S)\*\*|__(?=\S)(.+?)(?<=\S)__|\[([^\]]+)\]\([^)]*\)/g;

/** Bold text, links as their words, and the marks that were escaped. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(at, m.index));
    const bold = m[2] ?? m[3];
    out.push(bold ? <strong key={m.index}>{inline(bold)}</strong> : (m[1] ?? m[4]));
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

/**
 * A job description. Read from a page it is Markdown, typed or pasted it is plain text; either
 * way it comes out as headings, lists and paragraphs, and only ever as text.
 */
export function JobText({ text }: { text: string }) {
  return (
    <div className="max-w-prose space-y-3 text-[0.95rem] leading-relaxed">
      {blocksOf(text).map((block, i) =>
        block.kind === "list" ? (
          <ul key={i} className="list-disc space-y-1 pl-5 marker:text-graphite">
            {block.items.map((item, n) => (
              <li key={n}>{inline(item)}</li>
            ))}
          </ul>
        ) : block.kind === "heading" ? (
          <h3 key={i} className="pt-2 font-semibold">
            {inline(block.text)}
          </h3>
        ) : (
          <p key={i} className="whitespace-pre-line">
            {inline(block.text)}
          </p>
        ),
      )}
    </div>
  );
}
