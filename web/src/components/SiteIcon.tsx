// site logo (chess.com green pawn / lichess knight), used by the account
// switcher, the login picker and the games stats strip
export type Site = "chesscom" | "lichess";

export const SITE_LABEL: Record<Site, string> = {
  chesscom: "chess.com",
  lichess: "lichess",
};

// source values come off the API as plain strings (game.source)
export function SiteIcon({ site, className = "" }:
  { site: string; className?: string }) {
  const label = SITE_LABEL[site as Site] ?? site;
  return (
    <img src={`/${site}.png`} alt={label} title={label}
         className={`size-4 shrink-0 ${site === "lichess" ? "rounded-sm dark:bg-white" : ""} ${className}`} />
  );
}
