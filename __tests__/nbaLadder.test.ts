import { describe, expect, it } from "vitest";
import {
  NBA_MARGIN_BANDS,
  NBA_TOTAL_BANDS,
  NbaAnswerError,
  evaluateNbaPrediction,
  nbaBandOf,
  parseNbaAnswers,
} from "../lib/gaming/predictions/nbaLadder";

const full = { attemptedLevel: 3, winner: "HOME", marginBand: "M4_6", totalBand: "T220_229" } as const;

describe("URBANO Score NBA: the approved ranges", () => {
  it("covers every margin from 1 and every total from 0 exactly once", () => {
    for (const [bands, from] of [[NBA_MARGIN_BANDS, 1], [NBA_TOTAL_BANDS, 0]] as const) {
      for (let value = from; value <= 400; value++) {
        const holding = bands.filter((b) => value >= b.min && (b.max === null || value <= b.max));
        expect(holding).toHaveLength(1);
      }
    }
  });

  it.each([[1, "M1_3"], [3, "M1_3"], [4, "M4_6"], [12, "M10_12"], [15, "M13_15"], [16, "M16_UP"], [60, "M16_UP"]])(
    "margin %i is %s", (value, key) => expect(nbaBandOf(value, NBA_MARGIN_BANDS)).toBe(key));

  it.each([[180, "T_UP_TO_209"], [209, "T_UP_TO_209"], [210, "T210_219"], [239, "T230_239"], [240, "T240_UP"]])(
    "total %i is %s", (value, key) => expect(nbaBandOf(value, NBA_TOTAL_BANDS)).toBe(key));
});

describe("URBANO Score NBA: a request", () => {
  it("accepts each attempted level with exactly its categories", () => {
    expect(parseNbaAnswers({ attemptedLevel: 1, winner: "AWAY" })).toEqual({ attemptedLevel: 1, winner: "AWAY" });
    expect(parseNbaAnswers(full)).toEqual(full);
  });

  it.each([
    ["no object", null],
    ["level 4", { ...full, attemptedLevel: 4 }],
    ["no winner", { attemptedLevel: 1 }],
    ["a tie", { attemptedLevel: 1, winner: "DRAW" }],
    ["a category above the level, even as null", { attemptedLevel: 1, winner: "HOME", marginBand: null }],
    ["a missing category", { attemptedLevel: 3, winner: "HOME", totalBand: "T220_229" }],
    ["an unknown range", { ...full, marginBand: "M1_5" }],
    ["an unknown field", { ...full, scoreline: { home: 1, away: 0 } }],
  ])("refuses %s", (_label, input) => {
    expect(() => parseNbaAnswers(input)).toThrow(NbaAnswerError);
  });
});

describe("URBANO Score NBA: the won level", () => {
  const answers = parseNbaAnswers(full);

  it.each([
    ["everything right", { home: 115, away: 110 }, 3],
    ["total wrong", { home: 100, away: 95 }, 2],
    ["margin wrong stops the ladder although the total is right", { home: 120, away: 105 }, 1],
    ["winner wrong stops it although margin and total are right", { home: 110, away: 115 }, 0],
  ])("%s", (_label, final, level) => {
    expect(evaluateNbaPrediction(answers, final).wonLevel).toBe(level);
  });

  it("gives no outcome to a category that was not attempted", () => {
    const outcome = evaluateNbaPrediction({ attemptedLevel: 1, winner: "HOME" }, { home: 101, away: 99 });
    expect(outcome).toMatchObject({ marginCorrect: null, totalCorrect: null, wonLevel: 1 });
  });

  it("refuses a tied or malformed final score", () => {
    expect(() => evaluateNbaPrediction(answers, { home: 100, away: 100 })).toThrow(NbaAnswerError);
    expect(() => evaluateNbaPrediction(answers, { home: 100.5, away: 99 })).toThrow(NbaAnswerError);
    expect(() => evaluateNbaPrediction(answers, { home: -1, away: 99 })).toThrow(NbaAnswerError);
  });
});
