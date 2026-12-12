import type { ChoiceCard, Content, RouletteSector, TruthOrDareCard } from "./types";

/**
 * URBANO Level 33 — authored content the engine draws from
 * (Product/Level_33_Experience.md TD-5, SP-5, RL-1).
 *
 * The engine needs only identifiers and effects. The texts of every card,
 * option and sector, in Spanish and English, belong to the story pack and
 * are written and reviewed by people before any screen shows them (spec
 * ST-4, open item OP-6). Nothing here is generated while a game runs.
 *
 * Every value is a starting value for the first rehearsal.
 */

function cards(prefix: string, kind: TruthOrDareCard["kind"], count: number, adult: boolean): TruthOrDareCard[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${String(i + 1).padStart(2, "0")}`,
    kind,
    adult,
  }));
}

/** TD-5: about 30 truths and 30 dares in the neutral set, plus about 10 adult cards. */
export const STANDARD_TRUTH_OR_DARE: readonly TruthOrDareCard[] = [
  ...cards("T", "TRUTH", 30, false),
  ...cards("D", "DARE", 30, false),
  ...cards("TA", "TRUTH", 5, true),
  ...cards("DA", "DARE", 5, true),
];

/**
 * SP-5: each option has an advantage and a cost. Option 0 is the careful
 * one and the default when time runs out.
 */
export const STANDARD_CHOICES: readonly ChoiceCard[] = [
  { id: "CH01", options: [{ kind: "POINTS", points: 1 }, { kind: "GAMBLE", chance: 0.5, win: 4, lose: -2 }], defaultOption: 0 },
  { id: "CH02", options: [{ kind: "POINTS", points: 2 }, { kind: "GAMBLE", chance: 1 / 3, win: 8, lose: -1 }], defaultOption: 0 },
  { id: "CH03", options: [{ kind: "POINTS", points: 1 }, { kind: "GAMBLE", chance: 0.25, win: 10, lose: -2 }], defaultOption: 0 },
];

/**
 * RL-1: the wheel. The best sector is narrow and sits between the two
 * worst ones, so aiming at it is a real risk; the wide sectors are safe.
 * Widths are degrees and add up to a full turn.
 */
export const STANDARD_ROULETTE: readonly RouletteSector[] = [
  { id: "WORST_A", points: -3, width: 30 },
  { id: "BEST", points: 5, width: 24 },
  { id: "WORST_B", points: -3, width: 30 },
  { id: "SMALL", points: 1, width: 72 },
  { id: "GOOD", points: 2, width: 60 },
  { id: "NOTHING", points: 0, width: 72 },
  { id: "BAD", points: -1, width: 72 },
];

export const STANDARD_CONTENT: Content = {
  truthOrDare: STANDARD_TRUTH_OR_DARE,
  choices: STANDARD_CHOICES,
  roulette: STANDARD_ROULETTE,
};

/** Brings any angle into [0, 360). */
export function normalizeAngle(angle: number): number {
  const turn = angle % 360;
  return turn < 0 ? turn + 360 : turn;
}

/** The sector under the pointer when the wheel shows `angle`. */
export function sectorAt(sectors: readonly RouletteSector[], angle: number): RouletteSector {
  const a = normalizeAngle(angle);
  let edge = 0;
  for (const sector of sectors) {
    edge += sector.width;
    if (a < edge) return sector;
  }
  return sectors[sectors.length - 1];
}

/** Problems of a content pack; an empty list means the engine can use it. */
export function validateContent(content: Content): string[] {
  const problems: string[] = [];
  const unique = (label: string, ids: string[]) => {
    if (new Set(ids).size !== ids.length) problems.push(`${label}: repeated ids`);
    if (ids.some((id) => typeof id !== "string" || id.length === 0)) problems.push(`${label}: empty id`);
  };
  unique("truth or dare", content.truthOrDare.map((c) => c.id));
  unique("choices", content.choices.map((c) => c.id));
  unique("roulette", content.roulette.map((c) => c.id));
  for (const kind of ["TRUTH", "DARE"] as const) {
    if (!content.truthOrDare.some((c) => c.kind === kind && !c.adult)) {
      problems.push(`there must be at least one neutral ${kind} card`);
    }
  }
  if (content.choices.length === 0) problems.push("there must be at least one choice card");
  for (const card of content.choices) {
    if (card.options.length !== 2) problems.push(`choice ${card.id} must have two options`);
    if (card.defaultOption !== 0 && card.defaultOption !== 1) problems.push(`choice ${card.id} has no default option`);
    for (const option of card.options) {
      if (option.kind === "POINTS" && !Number.isInteger(option.points)) problems.push(`choice ${card.id}: points must be whole`);
      if (option.kind === "GAMBLE") {
        if (!(option.chance > 0 && option.chance < 1)) problems.push(`choice ${card.id}: a gamble needs a chance between 0 and 1`);
        if (!Number.isInteger(option.win) || !Number.isInteger(option.lose)) problems.push(`choice ${card.id}: points must be whole`);
        if (!(option.win > 0 && option.lose < 0)) problems.push(`choice ${card.id}: a gamble must be able to win and to lose`);
      }
    }
  }
  if (content.roulette.length < 2) problems.push("the wheel needs at least two sectors");
  if (content.roulette.some((s) => !(s.width > 0))) problems.push("every sector needs a width");
  if (content.roulette.some((s) => !Number.isInteger(s.points))) problems.push("sector points must be whole");
  const turn = content.roulette.reduce((sum, s) => sum + s.width, 0);
  if (Math.abs(turn - 360) > 1e-9) problems.push(`the sectors add up to ${turn} degrees, not 360`);
  return problems;
}
