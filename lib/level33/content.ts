import type { ChallengeDef, ChallengePrompt, ChoiceCard, Content, DecreeDef, RouletteSector, TruthOrDareCard } from "./types";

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
  // a third of each deck at every level of spice, until the cards are written and each gets its own
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${String(i + 1).padStart(2, "0")}`,
    kind,
    adult,
    spice: ((i % 3) + 1) as 1 | 2 | 3,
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
 * RL-1: two wheels of the same shape, twelve equal sectors each. The lucky
 * one only gives points and the bad one only takes them. The wheel is luck:
 * where it stops is drawn by the server when the player spins it.
 */
export const WHEEL_POINTS = [1, 2, 1, 3, 1, 2, 5, 2, 1, 3, 1, 2] as const;

function wheel(prefix: string, sign: 1 | -1): RouletteSector[] {
  return WHEEL_POINTS.map((points, i) => ({ id: `${prefix}_${String(i + 1).padStart(2, "0")}`, points: sign * points, width: 360 / WHEEL_POINTS.length }));
}

/** How many multiple-choice questions the story pack holds. */
export const QUESTION_COUNT = 92;
export const STANDARD_QUESTIONS: readonly string[] = Array.from({ length: QUESTION_COUNT }, (_, i) => `Q-${String(i + 1).padStart(2, "0")}`);

/**
 * Founder, 2026-12-14: the bad wheel always has a way out (a sector that gives
 * and one that takes nothing), and in rooms with alcohol both wheels carry a
 * shot sector. Sector numbers count from one.
 */
function withSectors(sectors: RouletteSector[], changes: Record<number, Partial<RouletteSector>>): RouletteSector[] {
  return sectors.map((sector, i) => ({ ...sector, ...changes[i + 1] }));
}

export const STANDARD_ROULETTE: Content["roulette"] = {
  GOOD: withSectors(wheel("G", 1), { 9: { points: 0, drink: "GIVE", dry: 1 } }),
  BAD: withSectors(wheel("B", -1), { 4: { points: 2 }, 6: { points: 0 }, 12: { points: 0, drink: "TAKE", dry: -2 } }),
};

/** The wheel a room actually spins: without alcohol no sector mentions a drink. */
export function wheelFor(sectors: readonly RouletteSector[], adultMode: boolean): readonly RouletteSector[] {
  return adultMode ? sectors : sectors.map(({ drink, dry, ...sector }) => (drink ? { ...sector, points: dry ?? 0 } : sector));
}

function prompts(prefix: string, count: number, extra: (i: number) => Partial<ChallengePrompt> = () => ({})): ChallengePrompt[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${String(i + 1).padStart(2, "0")}`, ...extra(i) }));
}

/**
 * The V1 starter set of round challenges (Level_33_Pruebas_de_Ronda.md):
 * ten challenges over four mechanics. Prompts are identifiers; their texts,
 * and the true or false statements with their real answers, are written and
 * reviewed by people (OP-6). The answers below are placeholders until then.
 */
export const STANDARD_CHALLENGES: readonly ChallengeDef[] = [
  { id: "P-01", category: "WIT", mechanic: "WRITE_VOTE", minPlayers: 3, easy: false, prompts: prompts("P-01", 30) },
  { id: "P-02", category: "WIT", mechanic: "WRITE_VOTE", minPlayers: 3, easy: false, prompts: prompts("P-02", 30) },
  { id: "P-03", category: "WIT", mechanic: "WRITE_VOTE", minPlayers: 3, easy: false, prompts: prompts("P-03", 30) },
  { id: "P-06", category: "READ_THE_GROUP", mechanic: "MATCH_PICK", pick: "OPTIONS", minPlayers: 3, easy: true, prompts: prompts("P-06", 30, (i) => ({ options: i % 2 === 0 ? 3 : 4 })) },
  { id: "P-07", category: "READ_THE_GROUP", mechanic: "MATCH_PICK", pick: "PLAYERS", minPlayers: 4, easy: true, prompts: prompts("P-07", 30) },
  { id: "P-09", category: "RISK", mechanic: "LONELY_NUMBER", minPlayers: 4, easy: true, prompts: prompts("P-09", 1) },
  { id: "P-10", category: "RISK", mechanic: "SAFE_RISKY", minPlayers: 4, easy: true, prompts: prompts("P-10", 1) },
  { id: "P-11", category: "REFLEXES", mechanic: "TIMED_TAP", minPlayers: 3, easy: true, prompts: prompts("P-11", 1) },
  { id: "P-14", category: "HEAD", mechanic: "QUIZ", quiz: "MULTIPLE", minPlayers: 3, easy: false, prompts: [] },
  // the drawing and selfie games use numbers the catalog document does not (yet) give away
  { id: "P-19", category: "WIT", mechanic: "WRITE_VOTE", input: "DRAWING", minPlayers: 3, easy: false, prompts: prompts("P-19", 6) },
  { id: "P-20", category: "WIT", mechanic: "WRITE_VOTE", input: "PAINT", minPlayers: 3, easy: false, prompts: prompts("P-20", 9, (i) => ({ adult: i >= 6 })) },
  { id: "P-21", category: "WIT", mechanic: "WRITE_VOTE", input: "CAPTION", minPlayers: 3, easy: false, prompts: prompts("P-21", 8, (i) => ({ adult: i >= 5 })) },
  { id: "P-22", category: "WIT", mechanic: "WRITE_VOTE", input: "POSE", minPlayers: 3, easy: false, prompts: prompts("P-22", 6, (i) => ({ adult: i >= 4 })) },
  { id: "P-15", category: "HEAD", mechanic: "QUIZ", quiz: "TRUE_FALSE", minPlayers: 3, easy: true, prompts: prompts("P-15", 60, (i) => ({ answer: i % 2 === 0 })) },
];

/**
 * AI-5: about 15 neutral and 10 adult decrees. The ones the server can
 * judge lean towards whoever is behind; the ones only the table can judge
 * (TABLE) carry no points, in adult mode or out of it (AI-4).
 */
export const STANDARD_DECREES: readonly DecreeDef[] = [
  { id: "DG01", criterion: "LAST_PLACE", points: 3, adult: false },
  { id: "DG02", criterion: "LAST_PLACE", points: 2, adult: false },
  { id: "DG03", criterion: "LEADER", points: -2, adult: false },
  { id: "DG04", criterion: "LEADER", points: -1, adult: false },
  { id: "DG05", criterion: "MOST_CENTER", points: 2, adult: false },
  { id: "DG06", criterion: "LAST_CHALLENGE_WINNER", points: 1, adult: false },
  { id: "DG07", criterion: "FIRST_IN_ORDER", points: 1, adult: false },
  { id: "DG08", criterion: "LAST_IN_ORDER", points: 2, adult: false },
  ...Array.from({ length: 7 }, (_, i): DecreeDef => ({ id: `DT0${i + 1}`, criterion: "TABLE", points: 0, adult: false })),
  ...Array.from({ length: 10 }, (_, i): DecreeDef => ({ id: `DA${String(i + 1).padStart(2, "0")}`, criterion: "TABLE", points: 0, adult: true })),
];

export const STANDARD_CONTENT: Content = {
  decrees: STANDARD_DECREES,
  truthOrDare: STANDARD_TRUTH_OR_DARE,
  choices: STANDARD_CHOICES,
  roulette: STANDARD_ROULETTE,
  questions: STANDARD_QUESTIONS,
  // the story pack keeps them in blocks: general first, then sixteen of each topic
  duelTopics: {
    GENERAL: STANDARD_QUESTIONS.slice(0, 44),
    HONDURAS: STANDARD_QUESTIONS.slice(44, 60),
    FUTBOL: STANDARD_QUESTIONS.slice(60, 76),
    CINE: STANDARD_QUESTIONS.slice(76, 92),
  },
  challenges: STANDARD_CHALLENGES,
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
  unique("roulette", [...content.roulette.GOOD, ...content.roulette.BAD].map((c) => c.id));
  for (const kind of ["TRUTH", "DARE"] as const) {
    if (!content.truthOrDare.some((c) => c.kind === kind && !c.adult && c.spice === 1)) {
      problems.push(`there must be at least one neutral ${kind} card of the mildest level`);
    }
  }
  if (content.truthOrDare.some((c) => c.spice !== 1 && c.spice !== 2 && c.spice !== 3)) problems.push("every card needs a spice level from 1 to 3");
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
  for (const [name, sectors] of Object.entries(content.roulette)) {
    if (sectors.length < 2) problems.push(`the ${name} wheel needs at least two sectors`);
    if (sectors.some((x) => !(x.width > 0))) problems.push("every sector needs a width");
    if (sectors.some((x) => !Number.isInteger(x.points))) problems.push("sector points must be whole");
    const turn = sectors.reduce((sum, x) => sum + x.width, 0);
    if (Math.abs(turn - 360) > 1e-9) problems.push(`the sectors add up to ${turn} degrees, not 360`);
  }
  if (content.roulette.GOOD.some((x) => x.points < 0)) problems.push("the lucky wheel never takes points");
  const dryBad = wheelFor(content.roulette.BAD, false);
  if (!dryBad.some((x) => x.points > 0) || !dryBad.some((x) => x.points === 0)) problems.push("the bad wheel needs a sector that gives and one that takes nothing");
  unique("decrees", content.decrees.map((d) => d.id));
  if (!content.decrees.some((d) => !d.adult)) problems.push("there must be at least one neutral decree");
  for (const decree of content.decrees) {
    if (decree.criterion === "TABLE" && decree.points !== 0) problems.push(`decree ${decree.id}: only the server's own criteria may carry points`);
    if (decree.adult && decree.criterion !== "TABLE") problems.push(`decree ${decree.id}: an adult decree is something done at the table`);
    if (!Number.isInteger(decree.points) || Math.abs(decree.points) > 3) problems.push(`decree ${decree.id}: points go from -3 to 3`);
  }
  unique("challenges", content.challenges.map((c) => c.id));
  for (const def of content.challenges) {
    unique(`challenge ${def.id} prompts`, def.prompts.map((p) => p.id));
    if (!(def.minPlayers >= 2)) problems.push(`challenge ${def.id} needs a minimum of players`);
    const needsPrompts = !(def.mechanic === "QUIZ" && def.quiz === "MULTIPLE");
    if (needsPrompts && def.prompts.length === 0) problems.push(`challenge ${def.id} has no prompt`);
    if (def.mechanic === "MATCH_PICK") {
      if (def.pick !== "OPTIONS" && def.pick !== "PLAYERS") problems.push(`challenge ${def.id} must say what is picked`);
      if (def.pick === "OPTIONS" && def.prompts.some((p) => !(Number.isInteger(p.options) && (p.options as number) >= 2))) {
        problems.push(`challenge ${def.id}: every prompt needs its number of options`);
      }
    }
    if (def.mechanic === "QUIZ") {
      if (def.quiz !== "MULTIPLE" && def.quiz !== "TRUE_FALSE") problems.push(`challenge ${def.id} must say which quiz it is`);
      if (def.quiz === "TRUE_FALSE" && def.prompts.some((p) => typeof p.answer !== "boolean")) {
        problems.push(`challenge ${def.id}: every statement needs its answer`);
      }
    }
  }
  unique("questions", [...content.questions]);
  if (content.questions.length < 5) problems.push("at least five questions are needed");
  return problems;
}
