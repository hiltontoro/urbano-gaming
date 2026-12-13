import { describe, expect, it } from "vitest";

import { STANDARD_CONTENT, normalizeAngle, sectorAt, validateContent } from "../lib/level33/content";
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

  it("has a wheel whose best sector is the narrowest and sits between the two worst", () => {
    const wheel = STANDARD_CONTENT.roulette;
    expect(wheel.reduce((sum, s) => sum + s.width, 0)).toBe(360);
    const best = wheel.reduce((a, b) => (b.points > a.points ? b : a));
    expect(best.width).toBe(Math.min(...wheel.map((s) => s.width)));
    const i = wheel.indexOf(best);
    const worst = Math.min(...wheel.map((s) => s.points));
    expect(wheel[(i + wheel.length - 1) % wheel.length].points).toBe(worst);
    expect(wheel[(i + 1) % wheel.length].points).toBe(worst);
  });
});

describe("the wheel's geometry", () => {
  const wheel = STANDARD_CONTENT.roulette;

  it("finds the sector under an angle, edges included", () => {
    expect(sectorAt(wheel, 0).id).toBe("WORST_A");
    expect(sectorAt(wheel, 29.99).id).toBe("WORST_A");
    expect(sectorAt(wheel, 30).id).toBe("BEST");
    expect(sectorAt(wheel, 53.99).id).toBe("BEST");
    expect(sectorAt(wheel, 54).id).toBe("WORST_B");
    expect(sectorAt(wheel, 359.99).id).toBe("BAD");
    expect(sectorAt(wheel, 360).id).toBe("WORST_A");
    expect(sectorAt(wheel, -1).id).toBe("BAD");
    expect(sectorAt(wheel, 720 + 45).id).toBe("BEST");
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
      c.roulette = c.roulette.slice(1);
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
    expect(STANDARD_CONTENT.challenges).toHaveLength(10);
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

