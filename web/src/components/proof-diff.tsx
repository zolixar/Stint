import type { ReactNode } from "react";

import { dateRange } from "@/components/resume-sheet";
import type { BulletDiff, EntryDiff, FieldDiff, ItemDiff, Resume, ResumeDiff } from "@/lib/api/types";
import { ordinal } from "@/lib/format";
import { inlineOps, side, wordDiff, type DiffOp } from "@/lib/word-diff";

/*
 * The diff reads like a corrected proof inside a top-lit graphite card: full resume on the left,
 * version on the right, and clear status badges between them.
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

export function ProofDiff({
  diff,
  baseLabel = "Your full resume, as it was then",
  targetLabel = "This version",
}: {
  diff: ResumeDiff;
  baseLabel?: string;
  targetLabel?: string;
}) {
  const changedFields = diff.basics.filter((f) => f.status !== "unchanged");
  const profileChanges = diff.profiles.some((p) => p.status === "removed" || p.moved);
  const baseProfileUrls = (diff.base.basics.profiles ?? []).map((p) => p.url);
  const sections = (Object.keys(SECTION_TITLE) as EntryDiff["section"][])
    .map((s) => [s, diff.entries.filter((e) => e.section === s)] as const)
    .filter(([, entries]) => entries.length > 0);

  const same = (e: EntryDiff) => !isChanged(e);
  const anyChange = changedFields.length > 0 || profileChanges || !diff.entries.every(same);
  const anySame = diff.entries.some((e) => same(e) || e.bullets.some(isUntouched));

  return (
    // The checkbox works by CSS alone, so the proof needs no client script to toggle.
    <div className="group/proof card-glass p-5 sm:p-6">
      <div
        className={`sticky top-0 z-10 -mx-5 -mt-5 grid-cols-[1fr_9.5rem_1fr] items-center rounded-t-[24px] border-b border-hair bg-raised/95 px-5 py-3 font-display text-xs font-semibold text-ink-muted backdrop-blur-sm sm:-mx-6 sm:-mt-6 sm:px-6 ${
          anyChange && anySame ? "grid" : "hidden md:grid"
        }`}
      >
        <span aria-hidden className="hidden uppercase tracking-[0.08em] text-ink-faint md:block">
          {baseLabel}
        </span>
        <span className="md:px-3">
          {anyChange && anySame && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-full border border-hair bg-well px-3 py-1 text-xs font-semibold text-ink transition-colors hover:bg-well-hover">
              <input type="checkbox" className="only-changes size-3.5 accent-[var(--green)]" />
              Changes only
            </label>
          )}
        </span>
        <span aria-hidden className="hidden pl-5 uppercase tracking-[0.08em] text-ink-faint md:block">
          {targetLabel}
        </span>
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
const QUIET = "group-has-[.only-changes:checked]/proof:hidden";

const isUntouched = (b: BulletDiff) => b.status === "unchanged" && !b.moved;
const isChanged = (e: EntryDiff) =>
  e.status === "removed" ||
  e.moved ||
  !e.bullets.every(isUntouched) ||
  e.items.some((i) => i.status === "removed" || i.moved);

function Group({ title, quiet = false, children }: { title: string; quiet?: boolean; children: ReactNode }) {
  return (
    <section className={`mt-7 first:mt-4 ${quiet ? QUIET : ""}`}>
      <h2 className="eyebrow border-b border-hair-soft pb-2">{title}</h2>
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
      className={`scroll-mt-20 border-b border-hair-soft py-3 text-[0.94rem] last:border-b-0 md:grid md:grid-cols-[1fr_9.5rem_1fr] md:gap-0 ${quiet ? QUIET : ""}`}
    >
      <div
        aria-hidden={same || undefined}
        className={`hidden pr-5 leading-relaxed md:block ${same ? "text-ink-muted" : "text-ink"}`}
      >
        {spoken("Before")}
        {before}
      </div>
      <div className="mb-1.5 md:mb-0 md:border-x md:border-hair-soft md:px-3">
        {note && <p className="margin-note leading-snug">{note}</p>}
      </div>
      <div className={`hidden pl-5 leading-relaxed md:block ${same ? "text-ink-muted" : "text-ink"}`}>
        {after && spoken("After")}
        {after}
      </div>
      <div className={`leading-relaxed md:hidden ${same ? "text-ink-muted" : "text-ink"}`}>{inline}</div>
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
        note={`${name.toLowerCase()} left out`}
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
      note={`${name.toLowerCase()} edited`}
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

  const prefix = label ? <span className="font-display text-sm font-semibold text-ink-muted">{label}: </span> : null;
  const computedNote = [removed.length ? `left out ${removed.join(", ")}` : "", moved ? "reordered" : ""]
    .filter(Boolean)
    .join("; ");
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
        ? `moved from ${ordinal(entry.from_index + 1)} to ${ordinal(entry.to_index + 1)}`
        : "";
    const cutList = entry.items.filter((i) => i.status === "removed").map((i) => i.value);
    const reordered = entry.items.some((i) => i.moved);
    const note = removed
      ? "left out"
      : [moveNote, cutList.length ? `left out ${cutList.join(", ")}` : "", reordered ? "reordered" : ""]
          .filter(Boolean)
          .join("; ");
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
      <strong className="font-display font-semibold">{entry.title}</strong>
      {dates && <span className="font-mono text-xs text-ink-faint tabular">{dates}</span>}
    </span>
  );
  const note = removed
    ? "left out"
    : entry.moved && entry.to_index != null
      ? `moved from ${ordinal(entry.from_index + 1)} to ${ordinal(entry.to_index + 1)}`
      : undefined;

  const itemChanges = entry.items.some((i) => i.status === "removed" || i.moved);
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
      {itemChanges && <ItemsRow label={itemLabel} items={entry.items} baseOrder={baseItems} />}
    </div>
  );
}

function BulletRow({ bullet: b }: { bullet: BulletDiff }) {
  const anchor = `diff-${b.id}`;
  const dot = <span aria-hidden className="mr-2 text-ink-faint">•</span>;
  const moveNote =
    b.moved && b.to_index != null
      ? `moved from ${ordinal(b.from_index + 1)} to ${ordinal(b.to_index + 1)}`
      : null;

  if (b.status === "removed") {
    const struck = (
      <>
        {dot}
        <Struck>{b.before}</Struck>
      </>
    );
    return <Row id={anchor} before={struck} after={null} inline={struck} note="left out" />;
  }
  if (b.status === "edited") {
    const ops = wordDiff(b.before, b.after ?? "");
    return (
      <Row
        id={anchor}
        before={<>{dot}<Ops ops={side(ops, "before")} /></>}
        after={<>{dot}<Ops ops={side(ops, "after")} /></>}
        inline={<>{dot}<Ops ops={inlineOps(ops)} /></>}
        note={moveNote ? `edited; ${moveNote}` : "edited"}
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
