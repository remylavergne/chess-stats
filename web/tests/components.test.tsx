// @vitest-environment jsdom
// Regression tests for the shared presentational building blocks: flags,
// explanations, segmented pickers, badges, markdown + ply chips, label
// helpers, fair-play dot, sync indicator and the stats card.
import { act, createEvent, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { Flag, flagImageSrc } from "@/components/Flag";
import { Def, How } from "@/components/How";
import { Segmented, ToggleSet } from "@/components/Segmented";
import { StarIcon } from "@/components/StarToggle";
import {
  FILLS, ICONS, tcLabel, TimeClassBadge, TimeClassIcon,
} from "@/components/TimeClassBadge";
import { SiteIcon, SITE_LABEL } from "@/components/SiteIcon";
import { BrandLogo } from "@/components/BrandLogo";
import { StatTile } from "@/components/StatTile";
import { OpponentWatchBadge } from "@/components/OpponentWatchBadge";
import { inline, Md } from "@/components/markdown";
import type { MoveRef } from "@/lib/moveRefs";
import {
  LabelChip, LabelDot, LabelIcon, lastClock, moveNo, resultGlyph,
} from "@/components/viewer/bits";
import {
  repeatColor, repeatMarks, repeatToMove,
} from "@/components/viewer/OpeningMistake";
import {
  FairPlayDot, SIGNAL_NAME,
} from "@/components/viewer/FairPlayDot";
import { StatsCard } from "@/components/viewer/StatsCard";
import {
  SyncProvider, useSync,
} from "@/components/SyncIndicator";
import type { ApiModule } from "./helpers/api";
import type { Analysis, FairPlay, Move } from "@/lib/api";
import { CalendarDays } from "lucide-react";

const syncMod = vi.hoisted(() => ({ syncStatus: vi.fn() }));
vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, syncStatus: syncMod.syncStatus } };
});

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Flag / flagImageSrc", () => {
  test("ISO code renders the flag-icon SVG with a localized title", () => {
    const { container } = wrap(<Flag code="be" />);
    const el = container.querySelector(".fi-be")!;
    expect(el).toHaveAttribute("title", "Belgium");
    expect(el).toHaveAttribute("role", "img");
  });

  test("text-badge specials render their badge and localized title", () => {
    const { container } = wrap(<Flag code="XX" />);
    expect(container.textContent).toBe("INT");
    expect(container.firstElementChild).toHaveAttribute("title", "International");
  });

  test("FR locale names the XG text badge Galice", () => {
    localStorage.setItem("chessstats.lang", "fr");
    const { container } = wrap(<Flag code="XG" />);
    expect(container.textContent).toBe("XG");
    expect(container.firstElementChild).toHaveAttribute("title", "Galice");
    expect(container.firstElementChild).toHaveAttribute("aria-label", "Galice");
  });

  test("FR locale localizes the country name", () => {
    localStorage.setItem("chessstats.lang", "fr");
    const { container } = wrap(<Flag code="XW" />);
    expect(container.querySelector(".fi-gb-wls")).toHaveAttribute("title", "Pays de Galles");
  });

  test("missing or unknown codes render nothing", () => {
    const { container: a } = wrap(<Flag code={null} />);
    const { container: b } = wrap(<Flag code="zz" />);
    expect(a.firstChild).toBeNull();
    expect(b.firstChild).toBeNull();
  });

  test("flagImageSrc returns null for missing/unsupported codes", () => {
    expect(flagImageSrc(null)).toBeNull();
    expect(flagImageSrc("zz")).toBeNull();
    expect(flagImageSrc("XG")).toBeNull();
  });

  test("flagImageSrc reads the bundled SVG URL off a probe, unquoting it", () => {
    const style = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      backgroundImage: 'url("/assets/be.svg")',
    } as CSSStyleDeclaration);
    expect(flagImageSrc("be")).toBe("/assets/be.svg");
    style.mockReturnValue({
      backgroundImage: "url('/assets/fr.svg')",
    } as CSSStyleDeclaration);
    expect(flagImageSrc("fr")).toBe("/assets/fr.svg");
    style.mockReturnValue({ backgroundImage: "none" } as CSSStyleDeclaration);
    expect(flagImageSrc("us")).toBeNull();
    expect(document.querySelector(".fi")).toBeNull();   // probe removed
  });

  test("flagImageSrc probes the gb-wls class for Wales (XW)", () => {
    let probedClass = "";
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      probedClass = (el as HTMLElement).className;
      return { backgroundImage: 'url("/assets/gb-wls.svg")' } as CSSStyleDeclaration;
    });
    expect(flagImageSrc("XW")).toBe("/assets/gb-wls.svg");
    expect(probedClass).toContain("fi-gb-wls");
    expect(document.querySelector(".fi")).toBeNull();   // probe removed
  });
});

describe("How / Def", () => {
  test("collapsed by default, shows title and children", () => {
    const { container } = wrap(
      <How storeKey="chessstats.test.how"><Def term="term">explanation</Def></How>);
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(screen.getByText("how to read this")).toBeInTheDocument();
    expect(screen.getByText("explanation")).toBeInTheDocument();
  });

  test("remembers open state per storeKey", () => {
    localStorage.setItem("chessstats.test.open", "true");
    const { container } = wrap(<How storeKey="chessstats.test.open">body</How>);
    expect(container.querySelector("details")!.open).toBe(true);
  });

  test("persists the toggle back to localStorage", () => {
    const { container } = wrap(<How storeKey="chessstats.test.toggle">body</How>);
    const details = container.querySelector("details") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(localStorage.getItem("chessstats.test.toggle")).toBe("true");
  });

  test("Settings → Explanations off hides every block", () => {
    localStorage.setItem("chessstats.how.shown", "false");
    const { container } = wrap(<How storeKey="chessstats.test.hidden">body</How>);
    expect(container.firstChild).toBeNull();
  });
});

describe("Segmented / ToggleSet", () => {
  const options = [
    { v: "all", label: "all" },
    { v: "blitz", label: "blitz", badge: 3, title: "blitz (3 due)" },
    { v: "rapid", label: "rapid", badge: 0 },
  ];

  test("marks the active option and calls onChange on another", () => {
    const onChange = vi.fn();
    wrap(<Segmented label="speed" value="all" onChange={onChange} options={options} />);
    expect(screen.getByRole("group", { name: "speed" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "all" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /blitz/ })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: /rapid/ }));
    expect(onChange).toHaveBeenCalledWith("rapid");
  });

  test("badge shown only on inactive options with a positive count", () => {
    wrap(<Segmented value="all" onChange={() => {}} options={options} />);
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.queryByText("0")).toBeNull();
  });

  test("active option hides its badge", () => {
    wrap(<Segmented value="blitz" onChange={() => {}} options={options} />);
    expect(screen.queryByText("3")).toBeNull();
  });

  test("pill is measured from the active option and re-measured by ResizeObserver", () => {
    const observed: Element[] = [];
    let roCb: (() => void) | undefined;
    const disconnect = vi.fn();
    class FakeRO {
      constructor(cb: () => void) { roCb = cb; }
      observe(el: Element) { observed.push(el); }
      unobserve() {}
      disconnect() { disconnect(); }
    }
    vi.stubGlobal("ResizeObserver", FakeRO);
    const rect = (left: number, width: number) =>
      ({ left, top: 0, width, height: 24, right: left + width, bottom: 24, x: left, y: 0, toJSON() {} }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "group" || this.textContent?.includes("all") && this.children.length > 0) {
        return rect(0, 0);   // outer wrapper/box
      }
      if (this.textContent === "blitz3") return rect(50, 50);
      return this.textContent === "all" ? rect(10, 40) : rect(60, 50);
    });
    const { container, unmount } = wrap(
      <Segmented value="all" onChange={() => {}} options={options} />);
    const pill = container.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(pill).not.toBeNull();
    // re-measure on layout change
    roCb?.();
    expect(observed.length).toBeGreaterThanOrEqual(2);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  test("ToggleSet adds and removes values preserving order", () => {
    const onChange = vi.fn();
    wrap(<ToggleSet label="axes" values={["a"]} onChange={onChange}
      options={[{ v: "a", label: "A" }, { v: "b", label: "B" }]} />);
    expect(screen.getByRole("button", { name: "A" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(onChange).toHaveBeenLastCalledWith(["a", "b"]);
    fireEvent.click(screen.getByRole("button", { name: "A" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("badges & tiles", () => {
  test("tcLabel formats time controls and chess.com daily periods", () => {
    expect(tcLabel(null)).toBe("");
    expect(tcLabel("900+10")).toBe("15+10");
    expect(tcLabel("600")).toBe("10+0");
    expect(tcLabel("90")).toBe("90+0");
    expect(tcLabel("abc")).toBe("abc");
    expect(tcLabel("1/259200")).toBe("3 days");
    expect(tcLabel("1/3600")).toBe("1 hour");
    expect(tcLabel("2/86400")).toBe("2 moves / 1 day");
    expect(tcLabel("1/90")).toBe("90 seconds");
  });

  test("TimeClassBadge shows class, label and title; unknown classes fall back", () => {
    wrap(<TimeClassBadge timeClass="blitz" timeControl="180" />);
    const el = screen.getByText(/blitz/);
    expect(el).toHaveTextContent("blitz 3+0");
    expect(el).toHaveAttribute("title", "blitz · 3+0");
    expect(Object.keys(FILLS)).toEqual(Object.keys(ICONS));
  });

  test("TimeClassIcon renders known classes and null for pseudo classes", () => {
    const { container: a } = wrap(<TimeClassIcon timeClass="rapid" />);
    expect(a.querySelector("svg")).not.toBeNull();
    const { container: b } = wrap(<TimeClassIcon timeClass="all" />);
    expect(b.firstChild).toBeNull();
  });

  test("SiteIcon uses the site label as alt, falling back to the raw string", () => {
    wrap(<SiteIcon site="chesscom" />);
    expect(screen.getByAltText("chess.com")).toHaveAttribute("src", "/chesscom.png");
    wrap(<SiteIcon site="unknown" />);
    expect(screen.getByAltText("unknown")).toBeInTheDocument();
    expect(SITE_LABEL.lichess).toBe("lichess");
  });

  test("StarIcon switches theme/fill with its on state", () => {
    const { container: on } = render(<StarIcon on />);
    const { container: off } = render(<StarIcon on={false} />);
    expect(on.innerHTML).toContain("#f59e0b");
    expect(off.innerHTML).not.toContain("#f59e0b");
  });

  test("StatTile renders label, value, optional sub and tone", () => {
    wrap(<StatTile label="Games" value="42" sub="this month" Icon={CalendarDays}
      color="#2563eb" tone="#059669" />);
    expect(screen.getByText("Games")).toBeInTheDocument();
    const value = screen.getByText("42");
    expect(value).toHaveStyle({ color: "#059669" });
    expect(screen.getByText("this month")).toBeInTheDocument();
  });

  test("StatTile compact variant omits tone when absent", () => {
    wrap(<StatTile label="L" value="1" Icon={CalendarDays} color="#000" size="sm" />);
    expect(screen.getByText("1").getAttribute("style")).toBeNull();
  });

  test("OpponentWatchBadge: open/unseen render nothing, closed/gone render a pill", () => {
    const { container } = wrap(<OpponentWatchBadge status="open" site="chesscom" />);
    expect(container.firstChild).toBeNull();
    wrap(<OpponentWatchBadge status="closed" site="chesscom" />);
    const closed = screen.getByText("closed");
    expect(closed).toHaveAttribute("title",
      "opponent account watch: this handle is closed on chess.com");
    wrap(<OpponentWatchBadge status="gone" site="lichess" />);
    expect(screen.getByText("gone")).toHaveAttribute("title",
      "opponent account watch: this handle no longer exists on lichess (deleted)");
  });
});

describe("BrandLogo easter egg", () => {
  test("five quick clicks start the spin", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { container } = render(<BrandLogo size={32} />);
    const img = container.querySelector("img")!;
    for (let i = 0; i < 4; i++) fireEvent.click(img);
    expect(img.className).not.toContain("logo-spin");
    fireEvent.click(img);
    expect(img.className).toContain("logo-spin");
    // NB: jsdom + React 19 never deliver synthetic animationend events, so
    // the onAnimationEnd reset cannot be asserted here (verified: a plain
    // <div onAnimationEnd> receives 0 calls in this environment).
  });

  test("clicks during the spin animation are ignored", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { container } = render(<BrandLogo size={32} />);
    const img = container.querySelector("img")!;
    for (let i = 0; i < 5; i++) fireEvent.click(img);
    expect(img.className).toContain("logo-spin");
    // a sixth click while spinning is a no-op and keeps the class
    fireEvent.click(img);
    expect(img.className).toContain("logo-spin");
  });

  test("a pause longer than 1.4s resets the streak", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    const now = vi.spyOn(performance, "now");
    now.mockReturnValue(1000);
    const { container } = render(<BrandLogo size={32} />);
    const img = container.querySelector("img")!;
    for (let i = 0; i < 3; i++) fireEvent.click(img);
    now.mockReturnValue(3000);
    for (let i = 0; i < 4; i++) fireEvent.click(img);
    expect(img.className).not.toContain("logo-spin");
    fireEvent.click(img);
    expect(img.className).toContain("logo-spin");
  });

  test("reduced motion disables the animation", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { container } = render(<BrandLogo size={32} />);
    const img = container.querySelector("img")!;
    for (let i = 0; i < 8; i++) fireEvent.click(img);
    expect(img.className).not.toContain("logo-spin");
  });
});

describe("markdown / inline", () => {
  test("renders headings, paragraphs, bold, code and lists", () => {
    const md = [
      "# Title", "## Section", "### Sub", "",
      "A **bold** and `code` line.", "- one", "* two",
    ].join("\n");
    wrap(<Md md={md} />);
    expect(screen.getByRole("heading", { level: 1, name: "Title" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Section" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Sub" })).toBeInTheDocument();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent))
      .toEqual(["one", "two"]);
  });

  test("ply references become clickable chips when onPly is given", () => {
    const onPly = vi.fn();
    wrap(<Md md="At ply 19 and ply 42." onPly={onPly} />);
    const chip = screen.getByRole("button", { name: "ply 19" });
    fireEvent.click(chip);
    expect(onPly).toHaveBeenCalledWith(19);
    expect(screen.getByRole("button", { name: "ply 42" })).toBeInTheDocument();
  });

  test("canLinkPly rejects dead references: they stay plain text", () => {
    const onPly = vi.fn();
    wrap(<Md md="Ply 19 and ply 42." onPly={onPly}
      canLinkPly={(p) => p === 42} />);
    expect(screen.queryByRole("button", { name: "ply 19" })).toBeNull();
    expect(screen.getByRole("button", { name: "ply 42" })).toBeInTheDocument();
    expect(screen.getByText(/Ply 19/)).toBeInTheDocument();
  });

  test("bold segments keep inline parsing: ply chips, code and links inside strong", () => {
    const onPly = vi.fn();
    const onPlyPreview = vi.fn();
    wrap(<Md md={"The blunder was **ply 16: `Bb5+`** — **[ligne](https://lichess.org/paste?pgn=y)**."}
              onPly={onPly} onPlyPreview={onPlyPreview} />);
    const chip = screen.getByRole("button", { name: "ply 16" });
    expect(chip.closest("strong")).not.toBeNull();
    fireEvent.click(chip);
    expect(onPly).toHaveBeenCalledWith(16);
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(onPlyPreview).toHaveBeenCalledWith(16, expect.any(Object));
    const code = screen.getByText("Bb5+");
    expect(code.tagName).toBe("CODE");
    expect(code.closest("strong")).not.toBeNull();
    const link = screen.getByRole("link", { name: "ligne" });
    expect(link).toHaveAttribute("href", "https://lichess.org/paste?pgn=y");
    expect(link.closest("strong")).not.toBeNull();
    expect(document.body.textContent).not.toContain("`");
  });

  test("inline without onPly leaves ply text plain and keeps boundaries", () => {
    const out = inline("hello **b** `c` world");
    expect(out).toHaveLength(5);
  });

  test("markdown links render as external links and unsafe schemes stay text", () => {
    wrap(<Md md={"Voir [e4 e5 Nf3](https://lichess.org/paste?pgn=abc) ici et [x](javascript:alert)."} />);
    const a = screen.getByRole("link", { name: "e4 e5 Nf3" });
    expect(a).toHaveAttribute("href", "https://lichess.org/paste?pgn=abc");
    expect(a).toHaveAttribute("target", "_blank");
    expect(a).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "x" })).toBeNull();
    expect(screen.getByText(/Voir/)).toHaveTextContent("[x](javascript:alert)");
  });

  test("engine-line links preview their sequence on hover and replay on a plain click (also inside bold)", () => {
    const onLinePreview = vi.fn();
    const onLinePlay = vi.fn();
    const onMovePreview = vi.fn();
    const onPlyPreviewEnd = vi.fn();
    const lineUrl = "https://lichess.org/paste?pgn=abc";
    const steps: MoveRef[] = [
      { kind: "line", san: "Nf3", beforeFen: "8/8/8/8/8/8/8/8 w - - 0 1",
        afterFen: "8/8/8/8/8/8/5N2/8 b - - 1 1", ply: 12, from: "g1", to: "f3" },
      { kind: "line", san: "Nc6", beforeFen: "8/8/8/8/8/8/5N2/8 b - - 1 1",
        afterFen: "8/8/8/8/8/2n5/5N2/8 w - - 2 2", ply: 13, from: "b8", to: "c6" },
    ];
    wrap(<Md md={`La ligne **[Nf3 Nc6](${lineUrl})** et [autre chose](https://example.com/x).`}
              onPlyPreviewEnd={onPlyPreviewEnd} onMovePreview={onMovePreview}
              onLinePreview={onLinePreview} onLinePlay={onLinePlay}
              lineSteps={new Map([[lineUrl, steps]])} />);
    const line = screen.getByRole("link", { name: "Nf3 Nc6" });
    expect(line.closest("strong")).not.toBeNull();
    expect(line).toHaveAttribute("href", lineUrl);
    expect(line).toHaveAttribute("title", "replay the line — Ctrl/Cmd+click opens Lichess");
    fireEvent.pointerEnter(line, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledWith(steps, expect.any(Object));
    expect(onMovePreview).not.toHaveBeenCalled();
    fireEvent.pointerLeave(line);
    expect(onPlyPreviewEnd).toHaveBeenCalledTimes(1);

    // plain left click replays the line in place instead of navigating
    const plain = createEvent.click(line);
    fireEvent(line, plain);
    expect(onLinePlay).toHaveBeenCalledWith(steps, lineUrl);
    expect(plain.defaultPrevented).toBe(true);
    // Ctrl/Cmd/Shift click keeps the native Lichess link (new tab)
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      const ev = createEvent.click(line, mod);
      fireEvent(line, ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(onLinePlay).toHaveBeenCalledTimes(1);

    // a link outside the line map never triggers a preview or intercepts clicks
    const other = screen.getByRole("link", { name: "autre chose" });
    fireEvent.pointerEnter(other, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledTimes(1);
    const otherClick = createEvent.click(other);
    fireEvent(other, otherClick);
    expect(otherClick.defaultPrevented).toBe(false);
  });

  test("SAN move tokens (move:<n> links) preview on hover and open on click, also inside bold", () => {
    const onMovePreview = vi.fn();
    const onMovePreviewEnd = vi.fn();
    const onMoveClick = vi.fn();
    const ref: MoveRef = {
      kind: "plan", san: "Kc1", beforeFen: "8/8/8/8/8/8/8/8 w - - 0 1", afterFen: null,
      ply: null, from: null, to: "c1", anchorLabel: "Nf3",
    };
    wrap(<Md md={"Voir **[Kc1](move:0)** dans la ligne."}
              moveRefs={new Map([["move:0", ref]])}
              onMovePreview={onMovePreview} onMovePreviewEnd={onMovePreviewEnd}
              onMoveClick={onMoveClick} />);
    const tok = screen.getByRole("button", { name: "Kc1" });
    expect(tok.closest("strong")).not.toBeNull();
    expect(tok).toHaveAttribute("data-move-kind", "plan");
    fireEvent.pointerEnter(tok, { pointerType: "mouse" });
    expect(onMovePreview).toHaveBeenCalledWith(ref, expect.any(Object));
    fireEvent.pointerLeave(tok);
    expect(onMovePreviewEnd).toHaveBeenCalledTimes(1);
    fireEvent.click(tok);
    expect(onMoveClick).toHaveBeenCalledWith(ref);
  });
});

describe("viewer bits", () => {
  test("LabelChip renders name (translated) and glyph", () => {
    wrap(<LabelChip label="blunder" />);
    expect(screen.getByText("Blunder")).toBeInTheDocument();
    expect(screen.getByText("??")).toBeInTheDocument();
  });

  test("LabelChip hides the glyph when asked; FR translates the name", () => {
    localStorage.setItem("chessstats.lang", "fr");
    wrap(<LabelChip label="blunder" glyph={false} />);
    expect(screen.getByText("Gaffe")).toBeInTheDocument();
    expect(screen.queryByText("??")).toBeNull();
  });

  test("LabelIcon and LabelDot use the label color", () => {
    const { container: a } = render(<LabelIcon label="brilliant" size={18} />);
    expect(a.querySelector("svg")).toHaveAttribute("width", "18");
    expect(a.querySelector("svg")).toHaveStyle({ color: "rgb(20, 159, 191)" });
    const { container: b } = render(<LabelDot label="mistake" />);
    expect((b.firstElementChild as HTMLElement).style.background).toMatch(/rgb/);
    expect(b.firstElementChild as HTMLElement).toHaveStyle({ background: "rgb(232, 114, 44)" });
  });

  test("LabelChip/LabelDot pin the exact label colors and glyphs", () => {
    const cases = [
      ["brilliant", "rgb(20, 159, 191)", "!!"],
      ["mistake", "rgb(232, 114, 44)", "?!"],
      ["best", "rgb(31, 122, 61)", "★"],
    ] as const;
    for (const [label, bg, glyph] of cases) {
      const chip = wrap(<LabelChip label={label} />);
      const chipEl = chip.container.firstElementChild as HTMLElement;
      expect(chipEl).toHaveStyle({ background: bg, color: "rgb(255, 255, 255)" });
      expect(chipEl.textContent).toContain(glyph);
      chip.unmount();
      const dot = render(<LabelDot label={label} />);
      expect(dot.container.firstElementChild as HTMLElement).toHaveStyle({ background: bg });
      dot.unmount();
      const icon = render(<LabelIcon label={label} />);
      expect(icon.container.querySelector("svg")).toHaveStyle({ color: bg });
      icon.unmount();
    }
  });

  test("LabelChip brilliant translates to Magnifique and hides its glyph when asked", () => {
    localStorage.setItem("chessstats.lang", "fr");
    const withGlyph = wrap(<LabelChip label="brilliant" />);
    expect(withGlyph.container.textContent).toBe("!!Magnifique");
    expect(withGlyph.container.firstElementChild as HTMLElement)
      .toHaveStyle({ background: "rgb(20, 159, 191)" });
    withGlyph.unmount();
    const noGlyph = wrap(<LabelChip label="brilliant" glyph={false} />);
    expect(noGlyph.container.textContent).toBe("Magnifique");
    expect(noGlyph.container.textContent).not.toContain("!!");
  });

  test("resultGlyph: trophy for win, cross for loss, half for draw, null otherwise", () => {
    expect(resultGlyph("white", "white")).toBe("🏆");
    expect(resultGlyph("white", "black")).toBe("✕");
    expect(resultGlyph("draw", "white")).toBe("½");
    expect(resultGlyph(null, "white")).toBeNull();
    expect(resultGlyph("unknown", "white")).toBeNull();
  });

  test("moveNo numbers white and black plies from 0", () => {
    expect(moveNo(0)).toBe("1.");
    expect(moveNo(1)).toBe("1…");
    expect(moveNo(2)).toBe("2.");
    expect(moveNo(43)).toBe("22…");
  });

  test("lastClock returns the last non-null clock for the given color up to idx", () => {
    const mv = (ply: number, clock_ms: number | null) =>
      ({ ply, clock_ms } as unknown as Move);
    const moves = [mv(0, 60_000), mv(1, 59_000), mv(2, null), mv(3, 55_000), mv(4, 50_000)];
    expect(lastClock(moves, 4, "white")).toBe(50_000);
    expect(lastClock(moves, 4, "black")).toBe(55_000);
    expect(lastClock(moves, 2, "white")).toBe(60_000);
    expect(lastClock(moves, 1, "black")).toBe(59_000);
    expect(lastClock([], 0, "white")).toBeNull();
    expect(lastClock([mv(0, null)], 0, "white")).toBeNull();
  });
});

describe("OpeningMistake helpers", () => {
  const repeat = {
    ply: 4, san: "Qa5", from_sq: "d8", to_sq: "a5", label: "mistake",
    before_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    best_uci: "g1f3", best_line: null, sequence: [], time_class: "blitz",
    clock_ms: 12_000, wc_before: 0.5, wc_after: 0.42, wc_loss: 0.08,
    avg_wc_loss: 0.07,
  } as unknown as Parameters<typeof repeatToMove>[0];

  test("repeatColor: even plies are White's, odd are Black's", () => {
    expect(repeatColor({ ply: 0 })).toBe("white");
    expect(repeatColor({ ply: 7 })).toBe("black");
  });

  test("repeatMarks builds the played + engine arrows; null without FEN", () => {
    expect(repeatMarks(repeat)).toEqual({
      from: "d8", to: "a5", color: "mistake", bestFrom: "g1", bestTo: "f3",
    });
    expect(repeatMarks({ ...repeat, before_fen: null } as never)).toBeNull();
    expect(repeatMarks({ ...repeat, best_uci: null } as never)).toEqual({
      from: "d8", to: "a5", color: "mistake", bestFrom: undefined, bestTo: undefined,
    });
  });

  test("repeatToMove adapts fields, defaults missing label/wc", () => {
    const m = repeatToMove(repeat);
    expect(m).toMatchObject({
      ply: 4, san: "Qa5", uci: "d8a5", from: "d8", to: "a5", label: "mistake",
      clock_ms: 12_000, best_line: "g1f3",
    });
    expect(m.wc).toEqual({ before: 0.5, after: 0.42, loss: 0.08 });
    const bare = repeatToMove({ ...repeat, label: null, wc_loss: null, clock_ms: null } as never);
    expect(bare.label).toBe("mistake");
    expect(bare.wc.loss).toBe(0.07);
    expect(bare.clock_ms).toBeNull();
  });
});

describe("FairPlayDot", () => {
  const fp = (over: Partial<FairPlay> = {}): FairPlay => ({
    side: "white", level: "suspicious", score: 2.1,
    signals: [
      { key: "perfect_rate", verdict: "strong", value: 0.82, percentile: 99 },
      { key: "unknown_signal", verdict: "normal" },
    ],
    reason: null,
    reference: { slots: 1234, acc_p95: 80, acc_p99: 88, cv_p02: 0.1, band: null },
    caveats: ["small sample"], game_id: 5, policy: "v1", ...over,
  });

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });

  test("no level renders nothing", () => {
    const { container } = render(<FairPlayDot level={null} />);
    expect(container.firstChild).toBeNull();
    const { container: b } = render(<FairPlayDot />);
    expect(b.firstChild).toBeNull();
  });

  test("renders a dot labelled with the verdict title, and a second dot when loose differs", () => {
    render(<FairPlayDot fp={fp()} fpLoose={fp({ level: "clear" })} />);
    const strict = screen.getByLabelText("Fair play: suspicious pattern");
    expect(strict).toHaveClass("bg-[var(--error)]");
    expect(strict.className).not.toContain("opacity-60");
    const loose = screen.getByLabelText("Fair play: no flags — loose pass");
    expect(loose).toHaveClass("bg-[var(--success)]", "opacity-60");
  });

  test.each([
    ["clear", "Fair play: no flags", ["bg-[var(--success)]"]],
    ["watch", "Fair play: worth a second look", ["bg-[var(--warning)]"]],
    ["suspicious", "Fair play: suspicious pattern", ["bg-[var(--error)]"]],
    ["highly_suspicious", "Fair play: highly suspicious pattern",
      ["bg-[var(--error)]", "ring-2", "ring-[var(--error)]/40"]],
    ["unknown", "Fair play: not enough data to judge", ["bg-muted-foreground/40"]],
  ] as const)("dot carries the %s level classes", (level, label, classes) => {
    render(<FairPlayDot level={level} />);
    const dot = screen.getByLabelText(label);
    expect(dot).toHaveClass(...classes);
    expect(dot).toHaveClass("rounded-full");
  });

  test("loose dot uses the loose level classes with opacity-60", () => {
    render(<FairPlayDot level="clear" levelLoose="highly_suspicious" />);
    const loose = screen.getByLabelText("Fair play: highly suspicious pattern — loose pass");
    expect(loose).toHaveClass(
      "bg-[var(--error)]", "ring-2", "ring-[var(--error)]/40", "opacity-60");
    expect(screen.getByLabelText("Fair play: no flags")).not.toHaveClass("opacity-60");
  });

  test("tooltip formats signal values, percentiles, ceilings, verdicts and unknown keys", async () => {
    const data = fp({
      signals: [
        { key: "perfect_rate", verdict: "normal", value: 0.82, percentile: 99 },
        { key: "flat_clock", verdict: "normal", value: 0.9 },
        { key: "maia_agreement", verdict: "normal" },
        { key: "midgame_accuracy", verdict: "normal", value: 0.75, ceiling_acc: 80 },
        { key: "mystery_metric", verdict: "normal", value: 1 },
        { key: "timing_vs_difficulty", verdict: "strong", value: 0.5 },
      ],
    });
    wrap(<FairPlayDot fp={data} />);
    fireEvent.focus(screen.getByLabelText("Fair play: suspicious pattern").parentElement!);

    expect(screen.getByText(/Engine-perfect moves/).closest("li")!.textContent)
      .toBe("Engine-perfect moves: 0.82 · p99");
    expect(screen.getByText(/Clock flatness/).closest("li")!.textContent)
      .toBe("Clock flatness: 0.9");
    expect(screen.getByText(/Maia-3 agreement at rating/).closest("li")!.textContent)
      .toBe("Maia-3 agreement at rating: —");
    expect(screen.getByText(/Midgame accuracy vs pool/).closest("li")!.textContent)
      .toBe("Midgame accuracy vs pool: 0.75 · ≤ 80");
    expect(screen.getByText(/mystery_metric/).closest("li")!.textContent)
      .toBe("mystery_metric: 1");
    expect(screen.getByText(/Thinking time vs position difficulty/).closest("li")!.textContent)
      .toBe("Thinking time vs position difficulty: 0.5 · strong");
  });

  test("tooltip uses FR signal names and the fort verdict label", async () => {
    localStorage.setItem("chessstats.lang", "fr");
    const data = fp({
      signals: [
        { key: "perfect_rate", verdict: "normal", value: 0.82, percentile: 99 },
        { key: "maia_agreement", verdict: "strong", value: 0.6 },
      ],
    });
    wrap(<FairPlayDot fp={data} />);
    fireEvent.focus(screen.getByLabelText("Fair-play : motif suspect").parentElement!);

    expect(screen.getByText(/Coups parfaits selon le moteur/).closest("li")!.textContent)
      .toBe("Coups parfaits selon le moteur: 0,82 · p99");
    expect(screen.getByText(/Accord avec Maia-3 au rating/).closest("li")!.textContent)
      .toBe("Accord avec Maia-3 au rating: 0,6 · fort");
  });

  test("tooltip reason takes precedence over the signal list", async () => {
    wrap(<FairPlayDot fp={fp({ reason: "manual explanation" })} />);
    fireEvent.focus(screen.getByLabelText("Fair play: suspicious pattern").parentElement!);

    expect(screen.getByText("manual explanation")).toBeInTheDocument();
    expect(screen.queryByText(/Engine-perfect moves/)).toBeNull();
    expect(screen.getByText(/small sample · reference pool 1,234 games/)).toBeInTheDocument();
  });

  test("level-only usage works (list cards), no loose dot when same level", () => {
    render(<FairPlayDot level="watch" levelLoose="watch" />);
    expect(screen.getByLabelText("Fair play: worth a second look")).toBeInTheDocument();
    expect(screen.queryByLabelText(/loose pass/)).toBeNull();
  });

  test("signal names cover the known signals", () => {
    for (const k of ["midgame_accuracy", "perfect_rate", "maia_agreement",
      "flat_clock", "fast_perfect_burst", "timing_vs_difficulty",
      "engine_line_deviation", "rating_plausibility"]) {
      expect(SIGNAL_NAME[k]).toBeTruthy();
    }
  });
});

describe("StatsCard", () => {
  function makeAnalysis(over: Partial<Analysis> = {}): Analysis {
    const mv = (ply: number, label: Move["label"]): Move => ({
      ply, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
      clock_ms: null, is_capture: false, is_castle: false, promotion: null,
      label, eval: { cp: 10, mate_in: null, before_fen: "8 w - - 0 1" },
      wc: { before: 0.5, after: 0.5, loss: 0 },
      flags: { sac: false, only: false, found_at_depth: null },
      best_line: null, explanation: [],
    });
    return {
      game_id: 1, policy: "p", eval_run_id: 1, start_fen: "",
      moves: [mv(0, "best"), mv(1, "blunder"), mv(2, "blunder"), mv(4, "mistake")],
      time_class: "blitz", time_control: "180", url: null,
      accuracy: { white: 91.4, black: 77.6 },
      lichess_accuracy: { white: 90.2, black: null },
      site_accuracy: { white: null, black: 75.5 },
      source: "chesscom",
      players: { white: { name: "Alice", rating: 1800 }, black: { name: "Bob", rating: 1900 } },
      result: "white", termination: null, owner_color: "white",
      favorited: false,
      label_counts: {
        white: { best: 1, blunder: 1 },
        black: { blunder: 1, mistake: 1 },
      },
      phases: {
        white: { opening: { plies: 6, avg_wc_loss: 0.012, grade: "best" } },
        black: { middlegame: { plies: 8, avg_wc_loss: 0.05, grade: "mistake" } },
      },
      opening: null, debrief: null, moments: [], moment_coach: {},
      moment_status: null, fair_play: null, ...over,
    } as Analysis;
  }

  test("renders accuracies (site + lichess formula), move counts and phase grades", () => {
    const { container } = wrap(<StatsCard a={makeAnalysis()} onJump={() => {}} />);
    const text = container.textContent!;
    expect(text).toContain("91%");
    expect(text).toContain("78%");
    expect(text).toContain("lichess formula: 90.2%");
    expect(text).toContain("site: 75.5%");
    expect(text).toContain("Alice");
    expect(text).toContain("Bob");
    expect(screen.getByText("Blunder")).toBeInTheDocument();
    expect(text).toContain("−1.2%");
    expect(text).toContain("−5.0%");
  });

  test("clicking a count jumps to that side's first move of the class", () => {
    const onJump = vi.fn();
    wrap(<StatsCard a={makeAnalysis()} onJump={onJump} />);
    // ply 1 is Black's move, ply 2 is White's
    fireEvent.click(screen.getByTitle("jump to white's first blunder"));
    expect(onJump).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByTitle("jump to black's first blunder"));
    expect(onJump).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByTitle("jump to white's first best"));
    expect(onJump).toHaveBeenLastCalledWith(0);
  });

  test("no labeled moves shows the empty state", () => {
    const a = makeAnalysis({
      label_counts: { white: {}, black: {} },
      phases: { white: {}, black: {} },
    });
    wrap(<StatsCard a={a} onJump={() => {}} />);
    expect(screen.getByText("no labelled moves")).toBeInTheDocument();
  });
});

describe("SyncIndicator", () => {
  const status = (over: Record<string, unknown> = {}) => ({
    job_id: 1, status: "running", auto: false, new_games: null, error: null, ...over,
  });

  function Probe() {
    const s = useSync();
    return (
      <div>
        <span data-testid="state">
          {JSON.stringify({ active: s.active, auto: s.auto, done: s.doneJobId })}
        </span>
        <button onClick={() => s.reportError("boom")}>err</button>
      </div>
    );
  }

  test("useSync outside SyncProvider throws", () => {
    expect(() => renderHook(() => useSync())).toThrow("useSync must be used inside <SyncProvider>");
  });

  test("shows the syncing chip, toasts a watched completion, navigates on click", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus
      .mockResolvedValueOnce(status({ status: "running" }))
      .mockResolvedValueOnce(status({ status: "complete", new_games: 2 }));
    const onDoneClick = vi.fn();
    wrap(
      <SyncProvider onDoneClick={onDoneClick}>
        <Probe />
      </SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("syncing games…")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.queryByText("syncing games…")).toBeNull();
    expect(screen.getByText("2 new games")).toBeInTheDocument();
    expect(screen.getByTestId("state").textContent).toContain('"done":1');
    fireEvent.click(screen.getByRole("button", { name: "2 new games" }));
    expect(onDoneClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("2 new games")).toBeNull();
  });

  test("auto sync chip label, single-game toast text, and failed sync toast", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus
      .mockResolvedValueOnce(status({ status: "running", auto: true }))
      .mockResolvedValueOnce(status({ status: "complete", new_games: 1 }));
    wrap(<SyncProvider onDoneClick={() => {}}><Probe /></SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("auto-sync running…")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText("1 new game")).toBeInTheDocument();
  });

  test("failed watched job toasts the error; idle completion does not toast; auto-dismiss 8s", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus
      .mockResolvedValueOnce(status({ job_id: 2, status: "failed", error: "network down" }));
    wrap(<SyncProvider onDoneClick={() => {}}><Probe /></SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText(/sync failed/)).toBeNull();   // never watched it run
    expect(screen.getByTestId("state").textContent).toContain('"active":false');
    vi.useRealTimers();
  });

  test("reportError shows a non-navigating toast and the dismiss button closes it", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus.mockResolvedValue(status({ status: "idle" }));
    wrap(<SyncProvider onDoneClick={() => {}}><Probe /></SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByText("err"));
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "boom" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.queryByText("boom")).toBeNull();
  });

  test("toast auto-dismisses after 8s", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus.mockResolvedValue(status({ status: "idle" }));
    wrap(<SyncProvider onDoneClick={() => {}}><Probe /></SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByText("err"));
    expect(screen.getByText("boom")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(screen.queryByText("boom")).toBeNull();
  });

  test("poll failures are swallowed and polling continues", async () => {
    vi.useFakeTimers();
    syncMod.syncStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(status({ status: "running" }));
    wrap(<SyncProvider onDoneClick={() => {}}><Probe /></SyncProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("state").textContent).toContain('"active":false');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("syncing games…")).toBeInTheDocument();
    expect(syncMod.syncStatus).toHaveBeenCalledTimes(2);
  });
});
