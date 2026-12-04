// site logo (chess.com green pawn / lichess knight), used by the account
// switcher, the login picker and the games stats strip
export type Site = "chesscom" | "lichess";

export const SITE_LABEL: Record<Site, string> = {
  chesscom: "chess.com",
  lichess: "lichess",
};

export function SiteIcon({ site, className = "" }:
  { site: Site; className?: string }) {
  return (
    <img src={`/${site}.png`} alt={SITE_LABEL[site]} title={SITE_LABEL[site]}
         className={`size-4 shrink-0 ${site === "lichess" ? "rounded-sm dark:bg-white" : ""} ${className}`} />
  );
}
