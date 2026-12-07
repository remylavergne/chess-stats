import { useEffect, useState } from "react";
import { api, type OpponentClosedReport, type OpponentWatchStatus } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { OpponentWatchBadge } from "@/components/OpponentWatchBadge";
import { registerFr, useLocale, useT } from "@/lib/i18n";

// page-local FR entries (watch-state glossary keys live in OpponentWatchBadge)
registerFr({
  opponents: "adversaires",
  opp: "adv.",
  "Opponents — account watch": "Adversaires — veille des comptes",
  "The watch checks the account of every opponent you have played and records when it turns bad: closed (banned or hand-closed), renamed (the handle now points to a different account), or gone (deleted). This page lists the accounts that went bad and every game you played against them. Configure the sweep — on/off, interval, run now — in Settings.":
    "La veille vérifie le compte de chaque adversaire rencontré et enregistre le moment où il tourne au mauvais statut : fermé (banni ou fermé à la main), renommé (le pseudo désigne un autre compte) ou disparu (supprimé). Cette page liste les comptes devenus mauvais et toutes les parties jouées contre eux. Réglez la vérification — activation, intervalle, lancement manuel — dans Réglages.",
  "Closed / renamed / gone accounts — {n} game(s) you played against them":
    "Comptes fermés / renommés / disparus — {n} partie(s) jouée(s) contre eux",
  "{when}": "{when}",
  "{win}–{loss}–{draw}": "{win}–{loss}–{draw}",
  win: "victoire", loss: "défaite", draw: "nulle", casual: "amicale",
  "now {name}": "désormais {name}",
  "no closed, renamed or gone opponent account — the watch is clean":
    "aucun compte adverse fermé, renommé ou disparu — la veille est propre",
  "nothing checked yet — turn the watch on (or run it once) in Settings":
    "rien de vérifié pour l’instant — activez la veille (ou lancez-la une fois) dans Réglages",
});

/** The closed-account report on its own tab: every opponent whose account
 * turned bad, when the watch noticed, your score, and each game against
 * them (in-app open + link to the original game). */
export function OpponentsPage({ onOpen }: { onOpen: (id: number) => void }) {
  const t = useT();
  const locale = useLocale();
  const [st, setSt] = useState<OpponentWatchStatus | null>(null);
  const [report, setReport] = useState<OpponentClosedReport | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.opponentsWatch().then(setSt).catch(() => {});
    api.opponentsClosedReport().then(setReport)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, []);

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Opponents — account watch")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("The watch checks the account of every opponent you have played and records when it turns bad: closed (banned or hand-closed), renamed (the handle now points to a different account), or gone (deleted). This page lists the accounts that went bad and every game you played against them. Configure the sweep — on/off, interval, run now — in Settings.")}
        </p>
      </div>

      {st && st.n > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("{n} opponent account(s) on record", { n: st.n.toLocaleString(locale) })}
          {": "}
          <span style={{ color: "var(--success)" }}>{t("open")} {st.open.toLocaleString(locale)}</span>{" · "}
          <span style={{ color: "var(--error)" }}>{t("closed")} {st.closed.toLocaleString(locale)}</span>{" · "}
          <span style={{ color: "var(--warning)" }}>{t("renamed")} {st.renamed.toLocaleString(locale)}</span>{" · "}
          <span style={{ color: "var(--warning)" }}>{t("gone")} {st.gone.toLocaleString(locale)}</span>{" · "}
          {t("unknown")} {st.unknown.toLocaleString(locale)}
          {st.last_sweep_utc && (
            <>{" — "}{t("last check {when}", { when: new Date(st.last_sweep_utc).toLocaleString(locale) })}</>
          )}
        </p>
      )}

      {err && <p className="text-sm text-destructive">{err}</p>}

      {report && report.accounts.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {st && st.n === 0
            ? t("nothing checked yet — turn the watch on (or run it once) in Settings")
            : t("no closed, renamed or gone opponent account — the watch is clean")}
        </p>
      )}

      {report && report.accounts.length > 0 && (
        <h2 className="text-sm font-medium">
          {t("Closed / renamed / gone accounts — {n} game(s) you played against them",
             { n: report.n_games.toLocaleString(locale) })}
        </h2>
      )}

      {report?.accounts.map((a) => (
        <Card key={`${a.source}:${a.username}`}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base flex-wrap">
              {a.username}
              <OpponentWatchBadge status={a.status} site={a.source} />
              {a.status === "renamed" && a.status_detail && (
                <span className="text-xs font-normal text-muted-foreground">
                  {t("now {name}", { name: a.status_detail })}
                </span>
              )}
              {a.last_status_utc && (
                <span className="text-xs font-normal text-muted-foreground">
                  {t("{when}", { when: new Date(a.last_status_utc).toLocaleString(locale) })}
                </span>
              )}
              <span className="text-xs font-normal text-muted-foreground">
                {t("{win}–{loss}–{draw}", { win: a.win, loss: a.loss, draw: a.draw })}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5">
            {a.games.map((g) => (
              <div key={g.game_id} className="flex items-center gap-2 text-sm">
                <button className="underline underline-offset-2 text-left"
                        onClick={() => onOpen(g.game_id)}>
                  {g.start_utc ? new Date(g.start_utc).toLocaleDateString(locale) : `#${g.game_id}`}
                </button>
                <span className="text-xs text-muted-foreground">
                  {g.time_class}{g.rated ? "" : " · " + t("casual")} · {t(g.result)}
                </span>
                {g.url && (
                  <a href={g.url} target="_blank" rel="noreferrer"
                     className="text-xs text-muted-foreground underline decoration-dotted underline-offset-2">
                    {a.source === "chesscom" ? "chess.com" : "lichess"} ↗
                  </a>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
