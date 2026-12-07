import { registerFr, useT } from "@/lib/i18n";

// shared FR keys for the opponent account-watch states
registerFr({
  closed: "fermé",
  renamed: "renommé",
  gone: "disparu",
  open: "ouvert",
  unknown: "inconnu",
  "opponent account watch: this handle is closed on {site}":
    "veille des comptes adverses : ce pseudo est fermé sur {site}",
  "opponent account watch: this handle now belongs to a different account on {site} — the original was renamed or the name recycled":
    "veille des comptes adverses : ce pseudo désigne un autre compte sur {site} — le compte d’origine a été renommé ou le pseudo recyclé",
  "opponent account watch: this handle no longer exists on {site} (deleted or renamed)":
    "veille des comptes adverses : ce pseudo n’existe plus sur {site} (supprimé ou renommé)",
});

/** Small pill next to an opponent name when the account watch saw the
 * handle close, turn into another account (renamed), or disappear.
 * "open" / unseen handles render nothing — badging 500 healthy accounts
 * would be noise. */
export function OpponentWatchBadge({ status, site }: {
  status?: string | null; site: string;
}) {
  const t = useT();
  if (status !== "closed" && status !== "renamed" && status !== "gone") return null;
  const siteName = site === "chesscom" ? "chess.com" : "lichess";
  const color = status === "closed" ? "var(--error)" : "var(--warning)";
  return (
    <span
      title={status === "closed"
        ? t("opponent account watch: this handle is closed on {site}", { site: siteName })
        : status === "renamed"
        ? t("opponent account watch: this handle now belongs to a different account on {site} — the original was renamed or the name recycled", { site: siteName })
        : t("opponent account watch: this handle no longer exists on {site} (deleted or renamed)", { site: siteName })}
      className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
      style={{
        background: `color-mix(in oklab, ${color} 16%, transparent)`,
        color,
      }}>
      {t(status)}
    </span>
  );
}
