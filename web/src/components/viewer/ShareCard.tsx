import { useMemo } from "react";
import { evalSeries, KIND_COLOR } from "@/components/viewer/chart";
import { type Analysis } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { tcLabel } from "@/components/TimeClassBadge";
import { registerFr, useLocale, useT } from "@/lib/i18n";

// panel-local FR entries (shared glossary keys reused verbatim: you,
// accuracy, blunders, mistakes, errors, white, black)
registerFr({
  "Share card": "Carte à partager",
  "hide the card": "masquer la carte",
  "draw a shareable image of this game": "dessiner une image de cette partie à partager",
  "Download PNG": "Télécharger PNG",
  "Download JPG": "Télécharger JPG",
  rated: "classée", casual: "amicale",
  "evaluation (pawns)": "évaluation (pions)",
  moves: "coups", Opening: "Ouverture",
});

type T = (en: string, vars?: Record<string, string | number>) => string;

const W = 1080, H = 607, PAD = 44;
const C = {
  ink: "#f2f4f8", muted: "#98a1b0", gold: "#e8c66f",
  line: "rgba(255,255,255,0.09)", panel: "rgba(255,255,255,0.04)",
};
const SITE: Record<string, [string, string]> = {
  chesscom: ["chess.com", "#8ab64d"],
  lichess: ["lichess", "#5c97e8"],
};
const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';

/** uppercase tracked label; returns the x just past the text */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number,
               size = 13, gap = 2.2): number {
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.fillStyle = C.muted;
  let cx = x;
  for (const ch of text) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + gap; }
  return cx - gap;
}

/** score glyph for one side (language-neutral) */
function score(result: string | null, color: "white" | "black"): string {
  if (result === "draw") return "½";
  if (result === "white" || result === "black") return result === color ? "1" : "0";
  return "–";
}

/** clip text to maxW with an ellipsis */
function clip(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
  return s + "…";
}

/** the whole card: dark panel, players, stats strip, eval graph */
export function drawCard(cv: HTMLCanvasElement, a: Analysis, t: T, locale: string): void {
  const S = 2;                       // 2× resolution for crisp text
  cv.width = W * S; cv.height = H * S;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  ctx.scale(S, S);
  ctx.textBaseline = "alphabetic";

  // background: subtle diagonal gradient + hairline frame
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#1b1f28"); bg.addColorStop(1, "#10131a");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(232,198,111,0.35)"; ctx.lineWidth = 1;
  ctx.strokeRect(10.5, 10.5, W - 21, H - 21);

  // ---- header: site + rated/date/time ----
  const site = SITE[a.source] ?? [a.source, C.gold];
  ctx.font = `700 15px ${FONT}`;
  ctx.fillStyle = site[1];
  let hx = PAD;
  for (const ch of site[0]) { ctx.fillText(ch, hx, 66); hx += ctx.measureText(ch).width + 1.4; }
  const rated = a.rated == null ? "" : a.rated ? t("rated") : t("casual");
  const date = a.start_utc ? new Date(a.start_utc)
    .toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : "";
  ctx.font = `500 15px ${FONT}`;
  let rx = W - PAD;
  const rightBits = [
    `${a.time_class}${a.time_control ? " " + tcLabel(a.time_control) : ""}`,
    [date, rated].filter(Boolean).join(" · "),
  ];
  for (let i = rightBits.length - 1; i >= 0; i--) {
    const bw = ctx.measureText(rightBits[i]).width;
    rx -= bw; ctx.fillStyle = C.muted; ctx.fillText(rightBits[i], rx, 66);
    rx -= 14;
  }

  // ---- player rows ----
  const rows: { color: "white" | "black"; y: number }[] =
    [{ color: "white", y: 116 }, { color: "black", y: 170 }];
  for (const r of rows) {
    const p = a.players[r.color];
    ctx.fillStyle = r.color === "white" ? "#f4f5f7" : "#23262d";
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.beginPath(); ctx.arc(PAD + 9, r.y - 6, 9, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.font = `600 24px ${FONT}`;
    ctx.fillStyle = C.ink;
    const you = a.owner_color === r.color;
    const name = clip(ctx, p?.name ?? t(r.color), you ? 470 : 520);
    ctx.fillText(name, PAD + 30, r.y);
    if (you) {
      const nameW = ctx.measureText(name).width;
      ctx.font = `500 15px ${FONT}`;
      ctx.fillStyle = C.gold;
      ctx.fillText(`(${t("you")})`, PAD + 40 + nameW, r.y - 1);
    }
    ctx.font = `500 19px ${FONT}`;
    ctx.fillStyle = C.muted;
    const rating = p?.rating != null ? String(p.rating) : "—";
    ctx.fillText(rating, W - PAD - 96 - ctx.measureText(rating).width, r.y);
    // score glyph in the outcome's colour
    const sc = score(a.result, r.color);
    ctx.font = `700 30px ${FONT}`;
    ctx.fillStyle = sc === "1" ? C.gold : sc === "0" ? "#6b7280" : C.muted;
    ctx.fillText(sc, W - PAD - 46, r.y + 2);
  }

  // ---- stats strip ----
  ctx.strokeStyle = C.line; ctx.beginPath();
  ctx.moveTo(PAD, 202.5); ctx.lineTo(W - PAD, 202.5); ctx.stroke();
  const w = a.label_counts.white ?? {}, b = a.label_counts.black ?? {};
  const acc = a.accuracy ?? a.site_accuracy;
  const stats: { k: string; v: string; sub?: [string, string] }[] = [];
  if (a.opening?.name)
    stats.push({ k: t("Opening").toUpperCase(), v: `${a.opening.eco ? a.opening.eco + " · " : ""}${a.opening.name}` });
  stats.push({ k: t("moves").toUpperCase(), v: String(a.moves_ply ?? Math.ceil(a.moves.length / 2)) });
  if (acc) stats.push({ k: t("accuracy").toUpperCase(), v: `${acc.white} · ${acc.black}`, sub: ["#f4f5f7", "#23262d"] });
  const bl = [(w.blunder ?? 0), (b.blunder ?? 0)];
  const mi = [(w.mistake ?? 0) + (w.inaccuracy ?? 0), (b.mistake ?? 0) + (b.inaccuracy ?? 0)];
  if (bl[0] + bl[1] > 0) stats.push({ k: t("blunders").toUpperCase(), v: `${bl[0]} · ${bl[1]}`, sub: ["#c0392b", "#c0392b"] });
  if (mi[0] + mi[1] > 0) stats.push({ k: t("mistakes").toUpperCase(), v: `${mi[0]} · ${mi[1]}`, sub: ["#e8722c", "#e8722c"] });
  const colW = (W - PAD * 2) / stats.length;
  stats.forEach((s, i) => {
    const x = PAD + i * colW;
    label(ctx, s.k, x, 232, 12, 1.9);
    ctx.font = `600 19px ${FONT}`;
    ctx.fillStyle = C.ink;
    if (s.sub) {
      const [l, r2] = s.v.split(" · ");
      ctx.fillStyle = s.sub[0]; ctx.fillText(l, x, 260);
      ctx.fillStyle = s.sub[1]; ctx.fillText(r2, x + 46, 260);
    } else {
      ctx.fillText(clip(ctx, s.v, colW - 18), x, 260);
    }
  });

  // ---- eval graph panel ----
  const gx0 = PAD, gx1 = W - PAD, gy0 = 296, gy1 = 548;
  ctx.fillStyle = C.panel;
  ctx.beginPath(); ctx.roundRect(gx0, gy0, gx1 - gx0, gy1 - gy0, 10); ctx.fill();
  label(ctx, t("evaluation (pawns)"), gx0 + 14, gy0 + 26, 12, 1.9);
  const series = evalSeries(a.moves);
  if (series.length > 1) {
    const pw = gx1 - gx0 - 28, px0 = gx0 + 14, pyMid = (gy0 + gy1) / 2 + 8;
    const half = (gy1 - gy0) / 2 - 34, maxPly = series[series.length - 1].ply || 1;
    const X = (ply: number) => px0 + (ply / maxPly) * pw;
    const clamp15 = (c: number) => Math.max(-15, Math.min(15, c));
    const Y = (c: number) => pyMid - (clamp15(c) / 15) * half;
    // zero line
    ctx.strokeStyle = C.line; ctx.beginPath();
    ctx.moveTo(px0, pyMid); ctx.lineTo(px0 + pw, pyMid); ctx.stroke();
    // white area above, black below (lichess-style)
    const area = (side: "up" | "down", fill: string) => {
      ctx.beginPath(); ctx.moveTo(X(series[0].ply), pyMid);
      for (const p of series) ctx.lineTo(X(p.ply), p[side] === 0 ? pyMid : Y(p[side]));
      ctx.lineTo(X(series[series.length - 1].ply), pyMid);
      ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
    };
    area("up", "rgba(240,243,248,0.92)");
    area("down", "#20242e");
    ctx.strokeStyle = "rgba(240,243,248,0.35)"; ctx.lineWidth = 1.5;
    ctx.beginPath();
    series.forEach((p, i) => i ? ctx.lineTo(X(p.ply), Y(p.cp)) : ctx.moveTo(X(p.ply), Y(p.cp)));
    ctx.stroke();
    // moment markers
    for (const m of a.moments) {
      const p = series.find((s) => s.ply === m.ply);
      if (!p) continue;
      ctx.beginPath(); ctx.arc(X(p.ply), Y(p.cp), 4.5, 0, Math.PI * 2);
      ctx.fillStyle = KIND_COLOR[m.kind]; ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.45)"; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  // ---- footer wordmark ----
  label(ctx, "CHESS-STATS", PAD, 583, 12, 2.4);
  ctx.font = `500 12px ${FONT}`;
  ctx.fillStyle = C.muted;
  ctx.fillText(`game #${a.game_id}`, W - PAD - ctx.measureText(`game #${a.game_id}`).width, 583);
}

/** preview + downloads (PNG crisp, JPG lighter for messaging apps) */
export function ShareCardPreview({ a }: { a: Analysis }) {
  const t = useT();
  const locale = useLocale();
  const { png, jpg } = useMemo(() => {
    const cv = document.createElement("canvas");
    drawCard(cv, a, t, locale);
    return { png: cv.toDataURL("image/png"), jpg: cv.toDataURL("image/jpeg", 0.92) };
  }, [a, t, locale]);
  const name = `chess-stats-game-${a.game_id}`;
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-4">
        <img src={png} alt={t("Share card")} className="w-full rounded-lg border" />
        <div className="flex gap-2">
          <a href={png} download={`${name}.png`}>
            <Button size="sm">{t("Download PNG")}</Button>
          </a>
          <a href={jpg} download={`${name}.jpg`}>
            <Button size="sm" variant="outline">{t("Download JPG")}</Button>
          </a>
        </div>
      </CardContent>
    </Card>
  );
}