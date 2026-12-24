// @vitest-environment jsdom
// Locks JourneyPage: loading/error/empty states, the hero time counters,
// record/streak/journey/activity stat tiles, favourite openings, countries
// met, and the flavor "by the numbers" bento.
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { CountriesSummary, Journey } from "@/lib/api";

const h = vi.hoisted(() => ({
  journey: vi.fn(),
  countries: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      journey: h.journey,
      countries: h.countries,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { JourneyPage } from "@/pages/JourneyPage";

const FIRST_UTC = Date.UTC(2026, 0, 15, 12);
const LAST_UTC = Date.UTC(2026, 2, 20, 12);

function journey(over: Partial<Journey> = {}): Journey {
  return {
    games: 120,
    daily_games: 1,
    time: {
      total_ms: 10_800_000,        // 3.0 hours
      games_timed: 5,
      excluded_long: 2,
      max_span_hours: 5,
    },
    record: { wins: 3, draws: 1, losses: 1, unknown: 0, win_rate: 60 },
    streaks: { best_win: 4, worst_loss: 2 },
    journey: { first_utc: FIRST_UTC, last_utc: LAST_UTC, months: 2 },
    peak_rating: 1650,
    openings: [
      { eco: "B20", name: "Sicilian Defence", games: 20 },
      { eco: "C50", name: "Italian Game", games: 12 },
    ],
    active: { weekday: "Monday", hour_utc: 14 },
    flavor: { moves: 3000, captures: 400, checks: 250, castles: 100, promotions: 20 },
    ...over,
  };
}

function countries(over: Partial<CountriesSummary> = {}): CountriesSummary {
  return {
    countries: [
      { code: "FR", games: 20, opponents: 10, wins: 8, losses: 7, draws: 5 },
      { code: "US", games: 10, opponents: 5, wins: 6, losses: 4, draws: 0 },
    ],
    total_countries: 2,
    known_games: 30,
    unknown_games: 3,
    unknown_opponents: 2,
    ...over,
  };
}

function renderPage() {
  return render(
    <LangProvider>
      <JourneyPage user="alice" />
    </LangProvider>,
  );
}

const tile = (label: string) =>
  screen.getByText(label).closest("div")!.textContent ?? "";

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.journey.mockResolvedValue(journey());
  h.countries.mockResolvedValue(countries());
  // reduced motion: the hero count-up shows the final value immediately
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
});

describe("JourneyPage", () => {
  test("shows the loading card while both requests are pending", () => {
    h.journey.mockReturnValue(new Promise(() => {}));
    h.countries.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("loading…")).toBeInTheDocument();
    expect(h.journey).toHaveBeenCalledWith("alice");
    expect(h.countries).toHaveBeenCalledWith("alice");
  });

  test("journey rejection surfaces the error message (country failures are ignored)", async () => {
    h.journey.mockRejectedValue(new Error("journey down"));
    h.countries.mockRejectedValue(new Error("countries down"));
    renderPage();
    expect(await screen.findByText("Error: journey down")).toBeInTheDocument();
    expect(screen.queryByText("loading…")).not.toBeInTheDocument();
    expect(screen.queryByText(/countries down/)).not.toBeInTheDocument();
  });

  test("renders an empty journey without crashing or showing empty sections", async () => {
    h.journey.mockResolvedValue(journey({
      games: 0,
      daily_games: 0,
      time: { total_ms: 0, games_timed: 0, excluded_long: 0, max_span_hours: 0 },
      record: { wins: 0, draws: 0, losses: 0, unknown: 0, win_rate: null },
      streaks: { best_win: 0, worst_loss: 0 },
      journey: { first_utc: null, last_utc: null, months: null },
      peak_rating: null,
      openings: [],
      active: { weekday: null, hour_utc: null },
      flavor: { moves: 0, captures: 0, checks: 0, castles: 0, promotions: 0 },
    }));
    h.countries.mockResolvedValue(countries({
      countries: [], total_countries: 0, known_games: 0,
      unknown_games: 0, unknown_opponents: 0,
    }));
    const { container } = render(
      <LangProvider>
        <JourneyPage user="alice" />
      </LangProvider>,
    );
    expect(await screen.findByText("My journey")).toBeInTheDocument();
    expect(container.textContent).toContain("0 games ·");
    expect(container.textContent).toContain("0.0h");
    expect(tile("peak rating")).toContain("—");
    expect(tile("most active")).toContain("—");
    expect(screen.queryByText(/countries met/)).not.toBeInTheDocument();
  });

  test("renders the time hero, stat tiles, openings, countries and flavor stats", async () => {
    const { container } = renderPage();
    expect(await screen.findByText("My journey")).toBeInTheDocument();

    // header + hero
    expect(container.textContent).toContain("120 games ·");
    expect(container.textContent).toContain("→");
    expect(container.textContent).toContain("3.0h");
    expect(container.textContent).toContain("≈ 0.1 days");
    expect(container.textContent).toContain("5 games");
    expect(container.textContent).toContain("2 games spanning days are excluded");
    expect(container.textContent).toContain("1 daily games are excluded");

    // stat tiles
    expect(tile("wins")).toContain("3");
    expect(tile("wins")).toContain("60% win rate");
    expect(tile("losses")).toContain("1");
    expect(tile("draws")).toContain("1");
    expect(tile("draws")).toContain("+0 no result");
    expect(tile("peak rating")).toContain("1650");
    expect(tile("best win streak")).toContain("4");
    expect(tile("worst loss streak")).toContain("2");
    expect(tile("journey")).toContain("2 months and 5 days");
    expect(tile("most active")).toContain("Monday");
    expect(tile("most active")).toContain("14:00 UTC");

    // favourite openings
    expect(screen.getByText("favorite openings")).toBeInTheDocument();
    expect(screen.getByText("Sicilian Defence")).toBeInTheDocument();
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(container.textContent).toContain("20 games");
    expect(container.textContent).toContain("12 games");

    // countries met
    expect(screen.getByText("countries met — 2 countries")).toBeInTheDocument();
    expect(screen.getByText("France")).toBeInTheDocument();
    expect(screen.getByText("United States")).toBeInTheDocument();
    const frLi = screen.getByText("France").closest("li")!;
    const usLi = screen.getByText("United States").closest("li")!;
    expect(frLi.querySelector(".fi-fr")).toHaveAttribute("title", "France");
    expect(usLi.querySelector(".fi-us")).toHaveAttribute("title", "United States");
    expect(screen.getByText(
      "3 games against opponents with no country on their profile",
    )).toBeInTheDocument();

    // by the numbers
    expect(screen.getByText("3,000")).toBeInTheDocument();
    expect(screen.getByText("≈ 600 per game · across 5 games")).toBeInTheDocument();
    expect(screen.getByText("pieces captured")).toBeInTheDocument();
    expect(screen.getByText("1 every 7.5 moves")).toBeInTheDocument();
    expect(screen.getByText("1 every 12 moves")).toBeInTheDocument();
    expect(screen.getByText("promotions")).toBeInTheDocument();
    expect(container.textContent).toContain("1 every 150 moves");
  });

  test("hero counter animates via requestAnimationFrame unless reduced motion", async () => {
    // reference: final rendering under reduced motion
    const reduced = renderPage();
    await screen.findByText("favorite openings");
    const finalText = reduced.container.textContent;
    reduced.unmount();

    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(performance, "now").mockReturnValue(100);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return 1;
    });
    const cancel = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancel);

    const { container, unmount } = renderPage();
    await screen.findByText("favorite openings");
    expect(frames.length).toBeGreaterThan(0);
    // mid-animation: value differs from the final target
    act(() => { frames[frames.length - 1](450); });
    const mid = container.textContent;
    // finish the animation (past the 700ms duration)
    act(() => { frames[frames.length - 1](900); });
    expect(mid).not.toBe(finalText);
    expect(container.textContent).toBe(finalText);
    unmount();
    expect(cancel).toHaveBeenCalled();
  });

  test("countries met render special flags and text badges", async () => {
    localStorage.setItem("chessstats.lang", "fr");
    try {
      h.countries.mockResolvedValue(countries({
        countries: [
          { code: "XW", games: 6, opponents: 3, wins: 3, losses: 2, draws: 1 },
          { code: "XG", games: 2, opponents: 1, wins: 1, losses: 1, draws: 0 },
        ],
        total_countries: 2,
        known_games: 8,
        unknown_games: 0,
        unknown_opponents: 0,
      }));
      const { container } = renderPage();
      const wales = (await screen.findByText("Pays de Galles")).closest("li")!;
      expect(wales.querySelector(".fi-gb-wls")).toHaveAttribute("title", "Pays de Galles");
      const galicia = screen.getByText("Galice").closest("li")!;
      expect(galicia.querySelector(".fi")).toBeNull();
      expect(galicia.textContent).toContain("XG");
      expect(container.querySelector(".fi-gb-wls")).toBeInTheDocument();
    } finally {
      localStorage.removeItem("chessstats.lang");
    }
  });
});
