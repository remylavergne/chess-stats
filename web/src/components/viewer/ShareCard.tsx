import { createElement, useEffect, useMemo, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Hourglass } from "@icon-park/react";
import { LABELS, type Label } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FILLS, ICONS, tcLabel } from "@/components/TimeClassBadge";
import { flagImageSrc } from "@/components/Flag";
import { KIND_COLOR, evalSeries, phaseBands } from "@/components/viewer/chart";
import { type Analysis } from "@/lib/api";
import { registerFr, useLocale, useT } from "@/lib/i18n";

// panel-local FR entries (shared glossary keys reused verbatim: you,
// accuracy, opening/middlegame/endgame, blunder/mistake/brilliant,
// "missed win", "white ↑ · black ↓ …")
registerFr({
  "Share card": "Carte à partager",
  "hide the card": "masquer la carte",
  "draw a shareable image of this game": "dessiner une image de cette partie à partager",
  "Download PNG": "Télécharger PNG",
  "Download JPG": "Télécharger JPG",
  rated: "classée", casual: "amicale",
  "evaluation (pawns)": "évaluation (pions)",
  moves: "coups", Opening: "Ouverture",
  "lichess formula": "formule lichess",
  best: "meilleur", excellent: "excellent", good: "bon", inaccuracy: "imprécision",
});

type T = (en: string, vars?: Record<string, string | number>) => string;

const W = 1080, H = 724, PAD = 40;
const C = {
  ink: "#1d222b", sub: "#525b68", gold: "#8a6a18",
  grid: "rgba(20,24,32,0.12)", panel: "#e7e9ee", frame: "rgba(20,24,32,0.16)",
  zero: "rgba(20,24,32,0.45)",
};
// label colors, darkened where LABELS.bg is too light for a white card
const COL: Record<Label, string> = {
  brilliant: LABELS.brilliant.bg, best: LABELS.best.bg, excellent: LABELS.excellent.bg,
  good: LABELS.good.bg, inaccuracy: "#96760a", mistake: "#c85a17",
  blunder: LABELS.blunder.bg, dubious: LABELS.dubious.bg,
};
const SITE: Record<string, [string, string]> = {
  chesscom: ["chess.com", "#6f9a35"],
  lichess: ["lichess", "#3f78c8"],
};
const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';

/** uppercase tracked label, left-aligned; returns the x just past the text */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number,
               size = 12, gap = 1.9): number {
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.fillStyle = C.sub;
  let cx = x;
  for (const ch of text) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + gap; }
  return cx - gap;
}

/** uppercase tracked label centered on cx */
function labelC(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number,
                size = 10.5, gap = 1.4): void {
  const w = text.split("").reduce((s, ch) => {
    ctx.font = `600 ${size}px ${FONT}`;
    return s + ctx.measureText(ch).width + gap;
  }, 0) - gap;
  label(ctx, text, cx - w / 2, y, size, gap);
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

/** Fritsch–Carlson tangents — matches recharts' `type="monotone"` curves */
function tangents(ys: number[]): number[] {
  const n = ys.length;
  if (n < 2) return new Array(Math.max(n, 1)).fill(0);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push(ys[i + 1] - ys[i]);
  const m = new Array(n);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; }
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) continue;
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const s = Math.hypot(a, b);
    if (s > 3) { m[i] = (3 * d[i] * a) / s; m[i + 1] = (3 * d[i] * b) / s; }
  }
  return m;
}

/** the two-tone time-class icon as a standalone SVG (same markup the app
 * renders), for canvas drawing; null for pseudo time classes */
function timeIconSvg(timeClass: string): string | null {
  const Icon = ICONS[timeClass] ?? (timeClass === "all" ? null : Hourglass);
  if (!Icon) return null;
  const fill = FILLS[timeClass] ?? ["#64748b", "#cbd5e1"];
  // icon-park's server markup wraps the svg in a <span> and omits xmlns;
  // an <img> data URL needs a bare, namespaced <svg> root
  const html = renderToStaticMarkup(
    createElement(Icon, { theme: "two-tone", size: 48, fill }));
  const svg = html.match(/<svg[\s\S]*<\/svg>/)?.[0];
  return svg ? svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ') : null;
}

/** preload images for canvas drawing; missing/failed → null (skip) */
function loadImages(srcs: (string | null)[]): Promise<(HTMLImageElement | null)[]> {
  return Promise.all(srcs.map((src) => {
    if (!src) return Promise.resolve(null);
    return new Promise<HTMLImageElement | null>((resolve) => {   // executor form: tsconfig lib < ES2024
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }));
}

/** site logo + time-class icon + the two player flags, preloaded via
 * loadImages before drawCard */
export type CardImages = {
  site: HTMLImageElement | null; icon: HTMLImageElement | null;
  flags?: { white: HTMLImageElement | null; black: HTMLImageElement | null };
};

export function drawCard(cv: HTMLCanvasElement, a: Analysis, t: T, locale: string,
                         imgs: CardImages): void {
  const S = 2;                       // 2× resolution for crisp text
  cv.width = W * S; cv.height = H * S;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  ctx.scale(S, S);
  ctx.textBaseline = "alphabetic";

  // background: light paper gradient + hairline frame
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#fdfdfe"); bg.addColorStop(1, "#f1f2f5");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = C.frame; ctx.lineWidth = 1;
  ctx.strokeRect(10.5, 10.5, W - 21, H - 21);

  // ---- header: site + rated/date/time ----
  const site = SITE[a.source] ?? [a.source, C.gold];
  ctx.font = `700 15px ${FONT}`;
  ctx.fillStyle = site[1];
  let hx = PAD;
  for (const ch of site[0]) { ctx.fillText(ch, hx, 58); hx += ctx.measureText(ch).width + 1.4; }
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
    rx -= bw; ctx.fillStyle = C.sub; ctx.fillText(rightBits[i], rx, 58);
    if (i === 0 && imgs.icon) {          // time-class icon just before it
      ctx.drawImage(imgs.icon, rx - 22, 44, 18, 18);
      rx -= 22;
    }
    rx -= 14;
  }

  // ---- player rows ----
  const rows: { color: "white" | "black"; y: number }[] =
    [{ color: "white", y: 104 }, { color: "black", y: 156 }];
  for (const r of rows) {
    const p = a.players[r.color];
    ctx.fillStyle = r.color === "white" ? "#ffffff" : "#23262d";
    ctx.strokeStyle = "rgba(20,24,32,0.4)";
    ctx.beginPath(); ctx.arc(PAD + 9, r.y - 6, 9, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    if (imgs.site) ctx.drawImage(imgs.site, PAD + 26, r.y - 17, 22, 22);
    const flag = imgs.flags?.[r.color] ?? null;
    if (flag) ctx.drawImage(flag, PAD + 51, r.y - 19, 27, 20);
    const nameX = PAD + (flag ? 84 : 56);
    ctx.font = `650 26px ${FONT}`;
    ctx.fillStyle = C.ink;
    const you = a.owner_color === r.color;
    const name = clip(ctx, p?.name ?? t(r.color), you ? 416 : 466);
    ctx.fillText(name, nameX, r.y);
    if (you) {
      const nameW = ctx.measureText(name).width;
      ctx.font = `500 15px ${FONT}`;
      ctx.fillStyle = C.gold;
      ctx.fillText(`(${t("you")})`, nameX + 10 + nameW, r.y - 1);
    }
    ctx.font = `500 19px ${FONT}`;
    ctx.fillStyle = C.sub;
    const rating = p?.rating != null ? String(p.rating) : "—";
    ctx.fillText(rating, W - PAD - 96 - ctx.measureText(rating).width, r.y);
    const sc = score(a.result, r.color);
    ctx.font = `700 32px ${FONT}`;
    ctx.fillStyle = sc === "1" ? C.gold : sc === "0" ? "#9aa1ab" : C.sub;
    ctx.fillText(sc, W - PAD - 46, r.y + 2);
  }

  // ---- stats ----
  ctx.strokeStyle = C.grid; ctx.beginPath();
  ctx.moveTo(PAD, 184.5); ctx.lineTo(W - PAD, 184.5); ctx.stroke();
  const w = a.label_counts.white ?? {}, b = a.label_counts.black ?? {};
  const acc = a.accuracy ?? a.site_accuracy;
  const lacc = a.lichess_accuracy;

  // band 1: opening (full width, wrapped) + moves + accuracies
  label(ctx, t("Opening").toUpperCase(), PAD, 212, 11, 1.7);
  ctx.font = `600 17px ${FONT}`; ctx.fillStyle = C.ink;
  const eco = a.opening?.eco ? a.opening.eco + " · " : "";
  const oName = a.opening?.name ?? "";
  const full = `${eco}${oName}`;
  if (oName) {
    if (ctx.measureText(full).width <= 380) ctx.fillText(full, PAD, 238);
    else {
      let cum = "";
      for (const word of oName.split(" ")) {
        const cand = cum ? cum + " " + word : word;
        if (ctx.measureText(eco + cand).width > 380) break;
        cum = cand;
      }
      ctx.fillText(eco + cum, PAD, 238);
      const rest = oName.slice(cum.length).trim();
      if (rest) ctx.fillText(clip(ctx, rest, 380), PAD, 260);
    }
  } else ctx.fillText("—", PAD, 238);
  const col1 = [
    { k: t("moves").toUpperCase(), v: String(a.moves_ply ?? Math.ceil(a.moves.length / 2)), c: [C.ink] },
    { k: t("accuracy").toUpperCase(), v: acc ? [String(acc.white), String(acc.black)] : ["—"], c: ["#6b7280", "#1d222b"] },
    { k: t("lichess formula").toUpperCase(),
      v: lacc ? [String(lacc.white ?? "—"), String(lacc.black ?? "—")] : ["—"], c: ["#6b7280", "#1d222b"] },
  ];
  col1.forEach((s, i) => {
    const x = PAD + 400 + i * 150;
    label(ctx, s.k, x, 212, 11, 1.7);
    ctx.font = `600 17px ${FONT}`;
    // strings are single values ("10" moves); arrays are white/black pairs
    const vals = Array.isArray(s.v) ? s.v : [s.v];
    if (vals.length === 2) {
      ctx.fillStyle = s.c[0]; ctx.fillText(vals[0], x, 238);
      ctx.fillStyle = s.c[1]; ctx.fillText(vals[1], x + 48, 238);
      ctx.fillStyle = C.sub; ctx.font = `400 14px ${FONT}`;
      ctx.fillText("·", x + 40, 238);
    } else { ctx.fillStyle = s.c[0]; ctx.fillText(vals[0], x, 238); }
  });

  // band 2: label counts, white · black, in the label's color
  const kinds: Label[] = ["best", "excellent", "good", "inaccuracy", "mistake", "blunder"];
  const cw = (W - PAD * 2) / kinds.length;
  kinds.forEach((k, i) => {
    const x = PAD + i * cw;
    labelC(ctx, t(k).toUpperCase(), x + cw / 2, 296, 10.5, 1.3);
    ctx.font = `650 18px ${FONT}`; ctx.fillStyle = COL[k];
    const vs = `${w[k] ?? 0} · ${b[k] ?? 0}`;
    ctx.fillText(vs, x + cw / 2 - ctx.measureText(vs).width / 2, 322);
  });

  // band 3: phase grades for each side
  const phaseKeys = ["opening", "middlegame", "endgame"] as const;
  const pw2 = (W - PAD * 2) / 3;
  phaseKeys.forEach((ph, i) => {
    const x = PAD + i * pw2;
    labelC(ctx, t(ph).toUpperCase(), x + pw2 / 2, 360, 10.5, 1.3);
    const gw = a.phases.white?.[ph], gb = a.phases.black?.[ph];
    ctx.font = `550 14px ${FONT}`;
    const seg = (g?: { grade: Label }) => g ? t(g.grade) : "—";
    const s1 = `${t("white")}: ${seg(gw)}`, s2 = `${t("black")}: ${seg(gb)}`;
    const w1 = ctx.measureText(s1).width, w2 = ctx.measureText(s2).width;
    const gap = 14, x0 = x + pw2 / 2 - (w1 + gap + w2) / 2;
    ctx.fillStyle = gw ? COL[gw.grade] : C.sub; ctx.fillText(s1, x0, 384);
    ctx.fillStyle = gb ? COL[gb.grade] : C.sub; ctx.fillText(s2, x0 + w1 + gap, 384);
  });

  // ---- eval graph: same rendering as the React chart (phase bands,
  // monotone lichess-style fill, per-move quality ticks, moment dots) ----
  const gx0 = PAD, gx1 = W - PAD, gy0 = 408, gy1 = 644;
  ctx.fillStyle = "#dcdee2";                          // --chart-surface
  ctx.beginPath(); ctx.roundRect(gx0, gy0, gx1 - gx0, gy1 - gy0, 10); ctx.fill();
  label(ctx, t("evaluation (pawns)"), gx0 + 14, gy0 + 24, 11, 1.7);
  ctx.font = `400 11px ${FONT}`; ctx.fillStyle = C.sub;
  const hint = t("white ↑ · black ↓ · shaded bands: opening / middlegame / endgame");
  ctx.fillText(hint, gx1 - 14 - ctx.measureText(hint).width, gy0 + 24);

  const series = evalSeries(a.moves);
  if (series.length > 1) {
    const px0 = gx0 + 44, px1 = gx1 - 16, pyMid = (gy0 + 30 + gy1 - 26) / 2;
    const half = (gy1 - gy0 - 70) / 2;               // ±1500 cp at full height
    const maxPly = series[series.length - 1].ply || 1;
    const X = (ply: number) => px0 + (ply / maxPly) * (px1 - px0);
    const clamp15 = (c: number) => Math.max(-1500, Math.min(1500, c));
    const Y = (c: number) => pyMid - (clamp15(c) / 1500) * half;
    const xs = series.map((p) => X(p.ply));
    // dashed grid at ±6 and 0
    ctx.save();
    ctx.strokeStyle = "rgba(0,0,0,0.15)"; ctx.setLineDash([3, 3]);
    for (const cp of [-600, 0, 600]) {
      ctx.beginPath(); ctx.moveTo(px0, Y(cp)); ctx.lineTo(px1, Y(cp)); ctx.stroke();
    }
    ctx.restore();
    // y ticks + x move numbers
    ctx.font = `400 10px ${FONT}`; ctx.fillStyle = C.sub;
    for (const cp of [-600, 0, 600]) {
      const lab = cp === 0 ? "0" : `${cp > 0 ? "+" : ""}${cp / 100}`;
      ctx.fillText(lab, gx0 + 12, Y(cp) + 3);
    }
    ctx.textAlign = "center";
    for (let m = Math.max(1, Math.round(series[0].ply / 2)); m <= Math.ceil(maxPly / 2);
         m += Math.max(1, Math.round(maxPly / 2 / 12))) {
      ctx.fillText(String(m), X(m * 2 - 1), gy1 - 12);
    }
    ctx.textAlign = "left";
    // phase bands
    for (const band of phaseBands(series)) {
      ctx.fillStyle = `rgba(20,24,32,${band.phase === "opening" ? 0.04 : band.phase === "endgame" ? 0.07 : 0.015})`;
      const xa = X(band.x1), xb = X(Math.max(band.x2, band.x1 + 1));
      ctx.fillRect(xa, gy0 + 34, xb - xa, gy1 - gy0 - 68);
    }
    // zero line
    ctx.strokeStyle = C.zero; ctx.beginPath();
    ctx.moveTo(px0, pyMid); ctx.lineTo(px1, pyMid); ctx.stroke();
    // lichess-style monotone areas (white above, black below) + eval line
    const cpYs = series.map((p) => Y(p.cp));
    const mLine = tangents(cpYs);
    const area = (vals: number[], fill: string) => {
      const ys = vals.map(Y);
      const m = tangents(ys);
      ctx.beginPath(); ctx.moveTo(xs[0], ys[0]);
      for (let i = 0; i < xs.length - 1; i++) {
        const dx = (xs[i + 1] - xs[i]) / 3;
        ctx.bezierCurveTo(xs[i] + dx, ys[i] + m[i] * dx, xs[i + 1] - dx, ys[i + 1] - m[i + 1] * dx, xs[i + 1], ys[i + 1]);
      }
      ctx.lineTo(xs[xs.length - 1], pyMid); ctx.lineTo(xs[0], pyMid);
      ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
    };
    area(series.map((p) => p.up), "#fafafa");
    area(series.map((p) => p.down), "#1f1f1f");
    ctx.beginPath(); ctx.moveTo(xs[0], cpYs[0]);
    for (let i = 0; i < xs.length - 1; i++) {
      const dx = (xs[i + 1] - xs[i]) / 3;
      ctx.bezierCurveTo(xs[i] + dx, cpYs[i] + mLine[i] * dx, xs[i + 1] - dx, cpYs[i + 1] - mLine[i + 1] * dx, xs[i + 1], cpYs[i + 1]);
    }
    ctx.strokeStyle = "#262626"; ctx.lineWidth = 1.5; ctx.stroke();
    // per-move quality ticks on the zero line (as in the app chart)
    for (let i = 0; i < series.length; i++) {
      ctx.beginPath(); ctx.arc(xs[i], pyMid, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = COL[series[i].label]; ctx.fill();
    }
    // moment markers on the zero line
    for (const mk of a.moments) {
      const i = series.findIndex((s) => s.ply === mk.ply);
      if (i < 0) continue;
      ctx.beginPath(); ctx.arc(xs[i], pyMid, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = KIND_COLOR[mk.kind]; ctx.fill();
      ctx.strokeStyle = "#fdfdfe"; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  // ---- footer: wordmark + moment legend + game id ----
  label(ctx, "CHESS-STATS", PAD, 682, 12, 2.4);
  let lx = PAD + 132;
  for (const kind of ["blunder", "mistake", "missed_win", "brilliant"] as const) {
    ctx.beginPath(); ctx.arc(lx, 678, 4, 0, Math.PI * 2);
    ctx.fillStyle = KIND_COLOR[kind]; ctx.fill();
    ctx.font = `400 12px ${FONT}`; ctx.fillStyle = C.sub;
    const nm = t(KIND_NAME_KEY[kind]);
    ctx.fillText(nm, lx + 8, 682);
    lx += 8 + ctx.measureText(nm).width + 18;
  }
  ctx.font = `500 12px ${FONT}`; ctx.fillStyle = C.sub;
  const gameNo = a.my_game_no ?? a.game_id;
  ctx.fillText(`game #${gameNo}`, W - PAD - ctx.measureText(`game #${gameNo}`).width, 682);
}

const KIND_NAME_KEY = { blunder: "blunder", mistake: "mistake",
                        missed_win: "missed win", brilliant: "brilliant" } as const;

/** preview + downloads (PNG crisp, JPG lighter for messaging apps) */
export function ShareCardPreview({ a }: { a: Analysis }) {
  const t = useT();
  const locale = useLocale();
  const [imgs, setImgs] = useState<CardImages | null>(null);
  useEffect(() => {                       // site logo + time icon + player flags
    let live = true;
    const svg = timeIconSvg(a.time_class);
    loadImages([
      `/${a.source}.png`,
      svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null,
      flagImageSrc(a.players?.white?.country),
      flagImageSrc(a.players?.black?.country),
    ]).then(([site, icon, fw, fb]) => live && setImgs({
      site, icon, flags: { white: fw, black: fb },
    }));
    return () => { live = false; };
  }, [a.source, a.time_class, a.players?.white?.country, a.players?.black?.country]);
  const { png, jpg } = useMemo(() => {
    if (!imgs) return { png: "", jpg: "" };
    const cv = document.createElement("canvas");
    drawCard(cv, a, t, locale, imgs);
    return { png: cv.toDataURL("image/png"), jpg: cv.toDataURL("image/jpeg", 0.92) };
  }, [a, t, locale, imgs]);
  const name = `chess-stats-game-${a.my_game_no ?? a.game_id}`;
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
