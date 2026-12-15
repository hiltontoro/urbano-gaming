import { describe, expect, it } from "vitest";

import { STANDARD_CONTENT, normalizeAngle, sectorAt, validateContent, wheelFor } from "../lib/level33/content";
import type { Content } from "../lib/level33/types";

function withContent(change: (c: { -readonly [K in keyof Content]: Content[K] }) => void): Content {
  const copy = JSON.parse(JSON.stringify(STANDARD_CONTENT)) as { -readonly [K in keyof Content]: Content[K] };
  change(copy);
  return copy;
}

describe("Level 33 content in force (TD-5, SP-5, RL-1)", () => {
  it("is valid", () => {
    expect(validateContent(STANDARD_CONTENT)).toEqual([]);
  });

  it("has about 30 truths and 30 dares, plus about 10 adult cards", () => {
    const count = (kind: string, adult: boolean) => STANDARD_CONTENT.truthOrDare.filter((c) => c.kind === kind && c.adult === adult).length;
    expect([count("TRUTH", false), count("DARE", false), count("TRUTH", true), count("DARE", true)]).toEqual([30, 30, 5, 5]);
  });

  it("gives every choice a careful default and a risky option that can win and lose", () => {
    expect(STANDARD_CONTENT.choices.length).toBeGreaterThanOrEqual(3);
    for (const card of STANDARD_CONTENT.choices) {
      expect(card.defaultOption).toBe(0);
      expect(card.options[0].kind).toBe("POINTS");
      const risky = card.options[1];
      expect(risky.kind).toBe("GAMBLE");
      if (risky.kind === "GAMBLE" && card.options[0].kind === "POINTS") {
        // an advantage and a cost: the gamble can beat the careful option and can fall below it
        expect(risky.win).toBeGreaterThan(card.options[0].points);
        expect(risky.lose).toBeLessThan(card.options[0].points);
      }
    }
  });

  it("has a lucky wheel that never takes and a bad one with a way out, each with its extreme sector narrowest", () => {
    const { GOOD, BAD } = STANDARD_CONTENT.roulette;
    for (const wheel of [GOOD, BAD]) {
      expect(wheel.reduce((sum, s) => sum + s.width, 0)).toBe(360);
      const extreme = wheel.reduce((a, b) => (Math.abs(b.points) > Math.abs(a.points) ? b : a));
      expect(Math.abs(extreme.points)).toBe(5);
      expect(extreme.width).toBe(Math.min(...wheel.map((s) => s.width)));
    }
    expect(GOOD.every((s) => s.points >= 0)).toBe(true);
  });

  it("always gives the bad wheel a way out, and names a shot only where the room has alcohol (founder, 2026-12-14)", () => {
    const { GOOD, BAD } = STANDARD_CONTENT.roulette;
    for (const adult of [true, false]) {
      expect(wheelFor(BAD, adult).some((s) => s.points > 0)).toBe(true);
      expect(wheelFor(BAD, adult).some((s) => s.points === 0 && !s.drink)).toBe(true);
    }
    expect(wheelFor(BAD, true).filter((s) => s.drink).map((s) => s.drink)).toEqual(["TAKE"]);
    expect(wheelFor(GOOD, true).filter((s) => s.drink).map((s) => s.drink)).toEqual(["GIVE"]);
    for (const wheel of [GOOD, BAD]) expect(wheelFor(wheel, false).some((s) => s.drink)).toBe(false);
    expect(wheelFor(GOOD, false).every((s) => s.points > 0)).toBe(true);
  });
});

describe("the wheel's geometry", () => {
  const wheel = STANDARD_CONTENT.roulette.GOOD;

  it("finds the sector under an angle, edges included", () => {
    expect(wheel.map((s) => s.width)).toEqual(new Array(12).fill(30)); // every sector the same size
    expect(wheel.map((s) => s.points)).toEqual([1, 2, 1, 3, 1, 2, 5, 2, 0, 3, 1, 2]);
    expect(sectorAt(wheel, 0).id).toBe("G_01");
    expect(sectorAt(wheel, 29.99).id).toBe("G_01");
    expect(sectorAt(wheel, 30).id).toBe("G_02");
    expect(sectorAt(wheel, 195).id).toBe("G_07");
    expect(sectorAt(wheel, 359.99).id).toBe("G_12");
    expect(sectorAt(wheel, 360).id).toBe("G_01");
    expect(sectorAt(wheel, -1).id).toBe("G_12");
    expect(sectorAt(wheel, 720 + 45).id).toBe("G_02");
  });

  it("brings any angle into one turn", () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(360)).toBe(0);
    expect(normalizeAngle(-90)).toBe(270);
    expect(normalizeAngle(725)).toBe(5);
  });
});

describe("validateContent can fail (negative controls)", () => {
  it("catches repeated ids", () => {
    const content = withContent((c) => {
      c.truthOrDare = [...c.truthOrDare, c.truthOrDare[0]];
    });
    expect(validateContent(content).join("|")).toMatch(/truth or dare: repeated ids/);
  });

  it("catches a deck with no neutral card of a kind", () => {
    const content = withContent((c) => {
      c.truthOrDare = c.truthOrDare.filter((card) => card.kind !== "DARE" || card.adult);
    });
    expect(validateContent(content).join("|")).toMatch(/at least one neutral DARE/);
  });

  it("catches a gamble that cannot lose, or with an impossible chance", () => {
    const cannotLose = withContent((c) => {
      c.choices = [{ id: "X", options: [{ kind: "POINTS", points: 1 }, { kind: "GAMBLE", chance: 0.5, win: 4, lose: 0 }], defaultOption: 0 }];
    });
    expect(validateContent(cannotLose).join("|")).toMatch(/must be able to win and to lose/);
    const certain = withContent((c) => {
      c.choices = [{ id: "X", options: [{ kind: "POINTS", points: 1 }, { kind: "GAMBLE", chance: 1, win: 4, lose: -2 }], defaultOption: 0 }];
    });
    expect(validateContent(certain).join("|")).toMatch(/chance between 0 and 1/);
  });

  it("catches a wheel that is not a full turn, and no choices at all", () => {
    const short = withContent((c) => {
      c.roulette = { ...c.roulette, GOOD: c.roulette.GOOD.slice(1) };
    });
    expect(validateContent(short).join("|")).toMatch(/not 360/);
    const none = withContent((c) => {
      c.choices = [];
    });
    expect(validateContent(none).join("|")).toMatch(/at least one choice card/);
  });
});

describe("the catalog of round challenges (RC-2)", () => {
  it("is valid and holds the ten of the starter set", () => {
    expect(STANDARD_CONTENT.challenges).toHaveLength(14);
    expect(validateContent(STANDARD_CONTENT)).toEqual([]);
  });

  it("catches a challenge with no prompt, a pick that does not say over what, and a statement without its answer", () => {
    const bad = (change: (c: { -readonly [K in keyof Content]: Content[K] }) => void) => validateContent(withContent(change)).join("|");
    expect(bad((c) => { c.challenges = [{ id: "X", category: "WIT", mechanic: "WRITE_VOTE", minPlayers: 3, easy: false, prompts: [] }]; })).toMatch(/has no prompt/);
    expect(bad((c) => { c.challenges = [{ id: "X", category: "READ_THE_GROUP", mechanic: "MATCH_PICK", minPlayers: 3, easy: true, prompts: [{ id: "p" }] }]; })).toMatch(/must say what is picked/);
    expect(bad((c) => { c.challenges = [{ id: "X", category: "READ_THE_GROUP", mechanic: "MATCH_PICK", pick: "OPTIONS", minPlayers: 3, easy: true, prompts: [{ id: "p" }] }]; })).toMatch(/number of options/);
    expect(bad((c) => { c.challenges = [{ id: "X", category: "HEAD", mechanic: "QUIZ", quiz: "TRUE_FALSE", minPlayers: 3, easy: true, prompts: [{ id: "p" }] }]; })).toMatch(/needs its answer/);
    expect(bad((c) => { c.challenges = [c.challenges[0], c.challenges[0]]; })).toMatch(/challenges: repeated ids/);
  });
});

