import { type ReactNode } from "react";
import { Down } from "@icon-park/react";
import { usePersistentState } from "@/lib/store";
import { useT } from "@/lib/i18n";

/** Collapsible "how to read this" note under a card or chart.
 * Open/closed is remembered per `storeKey` so an explained card stays
 * explained across reloads. Settings → Explanations hides every block at
 * once (`chessstats.how.shown`, device-level). Copy here must state *how
 * the number was produced* (formula, source, window) — never just restate
 * the label. */
export function How({ storeKey, title = "how to read this", children }: {
  storeKey: string; title?: string; children: ReactNode;
}) {
  const t = useT();
  // Settings → Explanations toggles every block at once; default shown.
  const [shown] = usePersistentState("chessstats.how.shown", true);
  const [open, setOpen] = usePersistentState(storeKey, false);
  if (!shown) return null;
  return (
    <details open={open}
             onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
             className="text-xs text-muted-foreground leading-relaxed">
      <summary className="flex cursor-pointer select-none list-none items-center gap-1
                         font-medium hover:text-foreground">
        <Down theme="outline" size="12" fill="currentColor"
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        {t(title)}
      </summary>
      <div className="mt-1.5 flex flex-col gap-1.5 border-t pt-1.5 pl-4">
        {children}
      </div>
    </details>
  );
}

/** definition row inside a How block: term — what it means / where it comes from */
export function Def({ term, children }: { term: string; children: ReactNode }) {
  const t = useT();
  return (
    <p>
      <span className="font-medium text-foreground">{t(term)}</span>{" "}
      {children}
    </p>
  );
}
