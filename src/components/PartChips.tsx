import { Star } from "lucide-react";

export interface PartChipsProps {
  label: string;
  starred?: boolean;
  ids: string[];
  /** Display name for an id, or undefined when the part is unknown (skipped). */
  nameOf: (id: string) => string | undefined;
  onAdd: (id: string) => void;
}

/** A labelled row of parts to add to the label queue with one click. */
export function PartChips({ label, starred, ids, nameOf, onAdd }: PartChipsProps) {
  const items = ids.flatMap((id) => {
    const name = nameOf(id);
    return name ? [{ id, name }] : [];
  });
  if (items.length === 0) return null;
  return (
    <section aria-label={label} className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-700">
        {starred && <Star className="h-3.5 w-3.5 fill-current text-amber-500" aria-hidden />}
        {label}
      </h3>
      <ul className="flex flex-wrap gap-2">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onAdd(item.id)}
              aria-label={`Add ${item.name} ${item.id} to labels`}
              className="inline-flex max-w-full items-center gap-2 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-left text-[13px] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-primary/40 hover:shadow"
            >
              <span className="truncate font-medium text-zinc-900">{item.name}</span>{" "}
              <span className="font-mono text-[12px] text-zinc-500">{item.id}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
