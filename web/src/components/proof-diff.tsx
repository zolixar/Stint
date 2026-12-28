import type { ReactNode } from "react";

import { dateRange } from "@/components/resume-sheet";
import type { BulletDiff, EntryDiff, FieldDiff, ItemDiff, Resume, ResumeDiff } from "@/lib/api/types";
import { ordinal } from "@/lib/format";
import { inlineOps, side, wordDiff, type DiffOp } from "@/lib/word-diff";

/*
 * The diff reads like a corrected proof: the full resume on the left as the reference copy, the
 * version on the right, and proofreader's marks between them. Red pencil strikes what was
 * cut, blue pencil marks what was inserted, and the margin says what moved where.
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
    // The checkbox works by style alone, so the proof needs no script to be read.
    <div className="group/proof font-serif">
      <div className="sticky top-0 z-10 grid-cols-[1fr_8.5rem_1fr] items-end border-b border-ink bg-paper pt-2 pb-2 font-sans text-sm text-graphite md:grid">
        <span aria-hidden className="hidden md:block">
          {baseLabel}
        </span>
        <span className="md:px-3">
          {anyChange && anySame && (
            <label className="flex w-fit cursor-pointer items-center gap-2">
              <input type="checkbox" className="only-changes size-3.5 accent-ink" />
              Changes only
            </label>
          )}
        </span>
        <span aria-hidden className="hidden pl-5 md:block">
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
    <section className={`mt-8 ${quiet ? QUIET : ""}`}>
      <h2 className="border-b border-rule pb-1 text-lg font-semibold">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

/** One aligned line of the proof: master | margin note | version, or a single inline copy on narrow screens. */
function Row({
  before,
  after,
  inline,
  note,
  tone = "change",
  quiet = false,
}: {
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
      className={`border-b border-wash py-2.5 md:grid md:grid-cols-[1fr_8.5rem_1fr] md:gap-0 ${quiet ? QUIET : ""}`}
    >
      <div
        aria-hidden={same || undefined}
        className={`hidden pr-5 leading-relaxed md:block ${same ? "text-graphite" : ""}`}
      >
        {spoken("Before")}
        {before}
      </div>
      <div className="px-1 md:border-x md:border-wash md:px-3">
        {note && <p className="margin-note leading-snug">{note}</p>}
      </div>
      <div className={`hidden pl-5 leading-relaxed md:block ${same ? "text-graphite" : ""}`}>
        {after && spoken("After")}
        {after}
      </div>
      <div className={`leading-relaxed md:hidden ${same ? "text-graphite" : ""}`}>{inline}</div>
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
  if (field.status === "removed") {
    const struck = <Struck>{field.before}</Struck>;
    return <Row before={struck} after={null} inline={struck} note={`${name.toLowerCase()} left out`} />;
  }
  const ops = wordDiff(field.before ?? "", field.after ?? "");
  return (
    <Row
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

  const prefix = label ? <span className="font-sans text-sm text-graphite">{label}: </span> : null;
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
        // One list has to show both: the new order, with what was cut struck out in place.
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

  // Skills groups are compact one-line keyword lists: render group + keywords on one proof row.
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
      <strong className="font-semibold">{entry.title}</strong>
      {dates && <span className="text-graphite">{dates}</span>}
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
    <div className="mt-3">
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
  const dot = <span aria-hidden className="mr-2 text-graphite">•</span>;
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
    return <Row before={struck} after={null} inline={struck} note="left out" />;
  }
  if (b.status === "edited") {
    const ops = wordDiff(b.before, b.after ?? "");
    return (
      <Row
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
  return <Row before={text} after={text} inline={text} note={moveNote} tone={moveNote ? "change" : "same"} quiet={!moveNote} />;
}

/** One sentence with its changes marked inline: struck deletions, underlined insertions. */
export function InlineDiff({ before, after }: { before: string; after: string }) {
  return <Ops ops={inlineOps(wordDiff(before, after))} />;
}
