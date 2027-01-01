import type { ReactNode, Ref } from "react";

import { dateRange } from "@/components/resume-sheet";
import type { BulletDiff, EntryDiff, FieldDiff, ItemDiff, Resume, ResumeDiff } from "@/lib/api/types";
import { ordinal } from "@/lib/format";
import { inlineOps, side, wordDiff, type DiffOp } from "@/lib/word-diff";

/*
 * The diff reads like a corrected proof on a sheet of paper: full resume on the left,
 * version on the right, and between them what happened to each line.
 */

const SECTION_TITLE: Record<EntryDiff["section"], string> = {
  experience: "Experience",
  projects: "Projects",
  education: "Education",
  volunteering: "Volunteering",
  skills: "Skills",
};

const FIELD_TITLE: Record<string, string> = {
  label: "Headline",
  phone: "Phone",
  location: "Location",
  url: "Website",
  summary: "Summary",
};

const isMoved = (e: EntryDiff) => e.moved && e.to_index != null;
const itemsChanged = (e: EntryDiff) => e.items.some((i) => i.status === "removed" || i.moved);

/** How many lines of the proof are marked: what the buttons above it step through. */
export function countChanges(diff: ResumeDiff): number {
  const inEntry = (e: EntryDiff) => {
    const head = e.status === "removed" || isMoved(e);
    if (e.section === "skills") return head || itemsChanged(e) ? 1 : 0;
    return Number(head) + e.bullets.filter((b) => !isUntouched(b)).length + Number(itemsChanged(e));
  };
  return (
    diff.basics.filter((f) => f.status !== "unchanged").length +
    Number(diff.profiles.some((p) => p.status === "removed" || p.moved)) +
    diff.entries.reduce((n, e) => n + inEntry(e), 0)
  );
}

/** Nothing is ever taken from the full resume, which "left out" alone could be read as. */
const LEFT_OUT = "Left out here · kept in full resume";

export function ProofDiff({
  diff,
  baseLabel = "Your full resume, as it was then",
  targetLabel = "This version",
  tools,
  onlyChanges = false,
  ref,
}: {
  diff: ResumeDiff;
  baseLabel?: string;
  targetLabel?: string;
  /** Stays in reach above the page while it scrolls. */
  tools?: ReactNode;
  onlyChanges?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const changedFields = diff.basics.filter((f) => f.status !== "unchanged");
  const profileChanges = diff.profiles.some((p) => p.status === "removed" || p.moved);
  const baseProfileUrls = (diff.base.basics.profiles ?? []).map((p) => p.url);
  const sections = (Object.keys(SECTION_TITLE) as EntryDiff["section"][])
    .map((s) => [s, diff.entries.filter((e) => e.section === s)] as const)
    .filter(([, entries]) => entries.length > 0);
  const same = (e: EntryDiff) => !isChanged(e);

  return (
    // Two columns as soon as both have room for a sentence, whatever the window around them does.
    <div
      ref={ref}
      data-only-changes={onlyChanges || undefined}
      className="group/proof card @container p-4 sm:p-6"
    >
      <div
        className={`sticky top-0 z-10 -mx-4 -mt-4 glass-page rounded-t-media px-4 py-3 text-label font-medium text-ink-muted sm:-mx-6 sm:-mt-6 sm:px-6 ${
          tools ? "" : "hidden @3xl:block"
        }`}
      >
        {tools}
        <div aria-hidden className={`hidden grid-cols-[1fr_9.5rem_1fr] @3xl:grid ${tools ? "mt-2.5" : ""}`}>
          <span>{baseLabel}</span>
          <span />
          <span className="pl-5">{targetLabel}</span>
        </div>
      </div>

      {(changedFields.length > 0 || profileChanges) && (
        <Group title="Top of the page">
          {changedFields.map((f) => (
            <FieldRow key={f.field} field={f} />
          ))}
          {profileChanges && (
            <ItemsRow label="Links" items={diff.profiles} baseOrder={baseProfileUrls} />
          )}
        </Group>
      )}

      {sections.map(([section, entries]) => (
        <Group key={section} title={SECTION_TITLE[section]} quiet={entries.every(same)}>
          {entries.map((entry) => (
            <div key={entry.id} className={same(entry) ? QUIET : undefined}>
              <EntryRows entry={entry} base={diff.base} />
            </div>
          ))}
        </Group>
      ))}
    </div>
  );
}

/** Put away while "Changes only" is ticked. */
const QUIET = "group-data-only-changes/proof:hidden";

const isUntouched = (b: BulletDiff) => b.status === "unchanged" && !b.moved;
const isChanged = (e: EntryDiff) =>
  e.status === "removed" ||
  e.moved ||
  !e.bullets.every(isUntouched) ||
  e.items.some((i) => i.status === "removed" || i.moved);

function Group({ title, quiet = false, children }: { title: string; quiet?: boolean; children: ReactNode }) {
  return (
    <section className={`mt-7 first:mt-4 ${quiet ? QUIET : ""}`}>
      <h2 className="group-label border-b border-hairline pb-2">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

/** One aligned line of the proof: master | margin note | version, or a single inline copy on narrow screens. */
function Row({
  id,
  before,
  after,
  inline,
  note,
  tone = "change",
  quiet = false,
}: {
  id?: string;
  before: ReactNode;
  after: ReactNode;
  inline: ReactNode;
  note?: ReactNode;
  tone?: "change" | "same";
  quiet?: boolean;
}) {
  const same = tone === "same";
  // Heard one after the other, two columns need names, and the same line twice only confuses.
  const spoken = (name: string) => !same && <span className="sr-only">{name}: </span>;
  return (
    <div
      id={id}
      data-diff-change={same ? undefined : "true"}
      className={`proof-row scroll-mt-28 border-b border-hairline py-3 text-base last:border-b-0 @3xl:grid @3xl:grid-cols-[1fr_9.5rem_1fr] @3xl:gap-0 ${quiet ? QUIET : ""}`}
    >
      <div
        aria-hidden={same || undefined}
        className={`hidden pr-5 leading-relaxed @3xl:block ${same ? "text-ink-muted" : "text-ink"}`}
      >
        {spoken("Before")}
        {before}
      </div>
      <div className="mb-1.5 @3xl:mb-0 @3xl:border-x @3xl:border-hairline @3xl:px-3">
        {note && <p className="margin-note leading-snug">{note}</p>}
      </div>
      <div className={`hidden pl-5 leading-relaxed @3xl:block ${same ? "text-ink-muted" : "text-ink"}`}>
        {after && spoken("After")}
        {after}
      </div>
      <div className={`leading-relaxed @3xl:hidden ${same ? "text-ink-muted" : "text-ink"}`}>{inline}</div>
    </div>
  );
}

function Ops({ ops }: { ops: DiffOp[] }) {
  return (
    <>
      {ops.map((op, i) =>
        op.kind === "same" ? (
          <span key={i}>{op.text}</span>
        ) : op.kind === "del" ? (
          <del key={i} className="mark-del">
            {op.text}
          </del>
        ) : (
          <ins key={i} className="mark-ins">
            {op.text}
          </ins>
        ),
      )}
    </>
  );
}

function Struck({ children }: { children: ReactNode }) {
  return <del className="mark-del">{children}</del>;
}

function FieldRow({ field }: { field: FieldDiff }) {
  const name = FIELD_TITLE[field.field] ?? field.field;
  const anchor = `diff-${field.field}`;
  if (field.status === "removed") {
    const struck = <Struck>{field.before}</Struck>;
    return (
      <Row
        id={anchor}
        before={struck}
        after={null}
        inline={struck}
        note={`${name} left out`}
      />
    );
  }
  const ops = wordDiff(field.before ?? "", field.after ?? "");
  return (
    <Row
      id={anchor}
      before={<Ops ops={side(ops, "before")} />}
      after={<Ops ops={side(ops, "after")} />}
      inline={<Ops ops={inlineOps(ops)} />}
      note={`${name} reworded`}
    />
  );
}

function ItemsRow({
  label,
  items,
  baseOrder,
  tone = "change",
  noteOverride,
}: {
  label?: string;
  items: ItemDiff[];
  baseOrder?: string[];
  tone?: "change" | "same";
  noteOverride?: string;
}) {
  const removed = items.filter((i) => i.status === "removed").map((i) => i.value);
  const removedSet = new Set(removed);
  const moved = items.some((i) => i.moved);

  // Render Master column in original master order so reorders visibly contrast left vs right.
  const beforeItems: ItemDiff[] =
    baseOrder && baseOrder.length > 0
      ? baseOrder.map((value) => ({
          value,
          status: removedSet.has(value) ? "removed" : "kept",
          moved: false,
        }))
      : items;
  const afterItems = items.filter((i) => i.status === "kept");

  const renderList = (list: ItemDiff[]) =>
    list.map((i, n) => (
      <span key={`${n}-${i.value}`}>
        {n > 0 && ", "}
        {i.status === "removed" ? <Struck>{i.value}</Struck> : i.value}
      </span>
    ));

  const prefix = label ? <span className="text-sm font-semibold text-ink-muted">{label}: </span> : null;
  const computedNote = [removed.length ? `Left out here: ${removed.join(", ")}` : "", moved ? "Reordered" : ""]
    .filter(Boolean)
    .join(" · ");
  const note = noteOverride ?? (computedNote || undefined);

  return (
    <Row
      before={
        <>
          {prefix}
          {renderList(beforeItems)}
        </>
      }
      after={
        afterItems.length > 0 ? (
          <>
            {prefix}
            {renderList(afterItems)}
          </>
        ) : null
      }
      inline={
        <>
          {prefix}
          {renderList(items)}
        </>
      }
      note={note}
      tone={note ? tone : "same"}
    />
  );
}

type BaseEntry = {
  id: string;
  start_date?: string | null;
  end_date?: string | null;
  keywords?: string[];
  courses?: string[];
};

function findBaseEntry(entry: EntryDiff, base: Resume): BaseEntry | undefined {
  const source = (base[entry.section] ?? []) as BaseEntry[];
  return source.find((e) => e.id === entry.id);
}

function EntryRows({ entry, base }: { entry: EntryDiff; base: Resume }) {
  const removed = entry.status === "removed";
  const baseEntry = findBaseEntry(entry, base);
  const dates = baseEntry ? dateRange(baseEntry.start_date, baseEntry.end_date) : "";
  const baseItems =
    entry.section === "education" ? (baseEntry?.courses ?? []) : (baseEntry?.keywords ?? []);

  if (entry.section === "skills") {
    const moveNote =
      entry.moved && entry.to_index != null
        ? `Moved from ${ordinal(entry.from_index + 1)} to ${ordinal(entry.to_index + 1)}`
        : "";
    const cutList = entry.items.filter((i) => i.status === "removed").map((i) => i.value);
    const reordered = entry.items.some((i) => i.moved);
    const note = removed
      ? LEFT_OUT
      : [moveNote, cutList.length ? `Left out here: ${cutList.join(", ")}` : "", reordered ? "Reordered" : ""]
          .filter(Boolean)
          .join(" · ");
    const displayItems: ItemDiff[] =
      entry.items.length > 0
        ? entry.items
        : baseItems.map((v) => ({ value: v, status: removed ? "removed" : "kept", moved: false }));

    return (
      <div className="mt-1">
        <ItemsRow
          label={entry.title}
          items={displayItems}
          baseOrder={baseItems}
          noteOverride={note || undefined}
          tone={note ? "change" : "same"}
        />
      </div>
    );
  }

  const head = (
    <span className="flex flex-wrap justify-between gap-x-3">
      <strong className="font-semibold">{entry.title}</strong>
      {dates && <span className="text-xs text-ink-muted tabular">{dates}</span>}
    </span>
  );
  const note = removed
    ? LEFT_OUT
    : entry.moved && entry.to_index != null
      ? `Moved from ${ordinal(entry.from_index + 1)} to ${ordinal(entry.to_index + 1)}`
      : undefined;

  const itemLabel = entry.section === "education" ? "Courses" : "Tech";

  return (
    <div className="mt-2">
      <Row
        before={removed ? <Struck>{head}</Struck> : head}
        after={removed ? null : head}
        inline={removed ? <Struck>{head}</Struck> : head}
        note={note}
        tone={note ? "change" : "same"}
      />
      {entry.bullets.map((b) => (
        <BulletRow key={b.id} bullet={b} />
      ))}
      {itemsChanged(entry) && <ItemsRow label={itemLabel} items={entry.items} baseOrder={baseItems} />}
    </div>
  );
}

function BulletRow({ bullet: b }: { bullet: BulletDiff }) {
  const anchor = `diff-${b.id}`;
  const dot = <span aria-hidden className="mr-2 text-ink-muted">•</span>;
  const moveNote =
    b.moved && b.to_index != null
      ? `Moved from ${ordinal(b.from_index + 1)} to ${ordinal(b.to_index + 1)}`
      : null;

  if (b.status === "removed") {
    const struck = (
      <>
        {dot}
        <Struck>{b.before}</Struck>
      </>
    );
    return <Row id={anchor} before={struck} after={null} inline={struck} note={LEFT_OUT} />;
  }
  if (b.status === "edited") {
    const ops = wordDiff(b.before, b.after ?? "");
    return (
      <Row
        id={anchor}
        before={<>{dot}<Ops ops={side(ops, "before")} /></>}
        after={<>{dot}<Ops ops={side(ops, "after")} /></>}
        inline={<>{dot}<Ops ops={inlineOps(ops)} /></>}
        note={moveNote ? `Wording changed · ${moveNote}` : "Wording changed"}
      />
    );
  }
  const text = (
    <>
      {dot}
      {b.after}
    </>
  );
  return (
    <Row
      id={moveNote ? anchor : undefined}
      before={text}
      after={text}
      inline={text}
      note={moveNote}
      tone={moveNote ? "change" : "same"}
      quiet={!moveNote}
    />
  );
}

/** One sentence with its changes marked inline: struck deletions, underlined insertions. */
export function InlineDiff({ before, after }: { before: string; after: string }) {
  return <Ops ops={inlineOps(wordDiff(before, after))} />;
}
