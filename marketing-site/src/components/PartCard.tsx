import type { ReactNode } from "react";
import { Plus, Star } from "lucide-react";
import { cn } from "@/lib/utils";

export interface PartCardProps {
  id: string;
  name: string;
  /** Labels already queued for this part. */
  qty: number;
  hasDrawing: boolean;
  member: boolean;
  admin: boolean;
  starred: boolean;
  /** The rendered artwork thumbnail, supplied by the catalog. */
  thumb: ReactNode;
  onAdd: (id: string) => void;
  onEdit: (id: string) => void;
  onToggleStar: (id: string) => void;
  /** Shown beneath text-only cards; sends the member's own image for review. */
  onUploadOwn?: (id: string) => void;
}

/** A catalog card: artwork, name, number and queue count. Shared by the catalog and Favorites. */
export function PartCard({ id, name, qty, hasDrawing, member, admin, starred, thumb, onAdd, onEdit, onToggleStar, onUploadOwn }: PartCardProps) {
  return (
    <div className="@container relative min-w-0">
      {admin && (
        <button
          type="button"
          aria-label={`Admin edit ${id}`}
          onClick={() => onEdit(id)}
          className="absolute left-2 top-2 z-10 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs text-primary shadow-sm"
        >
          Edit
        </button>
      )}
      {member && (
        <button
          type="button"
          aria-label={`${starred ? "Unfavorite" : "Favorite"} ${name} (${id})`}
          aria-pressed={starred}
          onClick={() => onToggleStar(id)}
          className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-500 shadow-sm transition hover:text-amber-500"
        >
          <Star className={cn("h-4 w-4", starred && "fill-current text-amber-500")} aria-hidden />
        </button>
      )}
      <button
        type="button"
        onClick={() => onAdd(id)}
        className={cn(
          "group relative flex h-full w-full min-w-0 flex-col overflow-hidden rounded-2xl border bg-white text-left shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition [content-visibility:auto] [contain-intrinsic-size:220px] hover:-translate-y-0.5 hover:shadow-lg active:translate-y-0",
          qty ? "border-primary/50 ring-2 ring-primary/15" : "border-zinc-200/80 hover:border-zinc-300",
        )}
        aria-label={`Add ${name} ${id}${qty ? ` ${qty} queued` : ""}${hasDrawing ? "" : " (No Artwork Text-Only Label Available)"} to labels`}
      >
        <div aria-hidden="true" className="aspect-[100/74] w-full bg-gradient-to-b from-zinc-50 to-white p-2">
          {thumb}
        </div>
        <div className="flex items-end justify-between gap-2 border-t border-zinc-100 px-3 pb-2.5 pt-2">
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold leading-tight text-zinc-900">{name}</div>
            {" "}
            <div className="mt-0.5 font-mono text-[12px] text-zinc-500">{id}</div>
          </div>
          {" "}
          <span
            aria-hidden="true"
            className={cn(
              "flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-1.5 text-[12px] font-semibold transition",
              qty
                ? "bg-primary text-primary-foreground"
                : "bg-zinc-100 text-zinc-600 group-hover:bg-primary group-hover:text-primary-foreground",
            )}
          >
            {qty ? qty : <Plus className="h-4 w-4" />}
          </span>
        </div>
      </button>
      {!hasDrawing && onUploadOwn && (
        <button
          type="button"
          onClick={() => onUploadOwn(id)}
          style={{ top: "calc(37cqw + 20px)" }}
          className="absolute left-1/2 z-10 -translate-x-1/2 whitespace-nowrap bg-transparent p-0 text-[10px] font-normal leading-none text-zinc-500 underline decoration-zinc-300 underline-offset-2 transition hover:text-primary hover:decoration-primary focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="text-[10px] leading-none">Upload Your Own</span>
        </button>
      )}
    </div>
  );
}
