import { describe, expect, it } from "vitest";
import { overrideMatch, roundView, transition, type RoundContext } from "../lib/gaming/competitions/tournamentRounds";
import { MAX_PROOF_BYTES, parseProofs } from "../lib/gaming/competitions/overrideProof";

/** Founder decision 2026-12-12: an organizer who cannot verify a disagreement passes it to URBANO, and URBANO may override a decision with proof. */

const TEAMS = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"];
type Who = "host" | "urbano" | `captain:${string}`;

function context(who: Who, season: RoundContext["season"], extra: Partial<RoundContext> = {}): RoundContext {
  const captainOf = who.startsWith("captain:") ? who.slice(8) : null;
  return {
    kind: "KNOCKOUT", teamCount: 8, host: who === "host", admin: who === "urbano", today: "2026-12-12", venue: "Cancha", revision: 1,
    token: "x", state: "TEAM_REGISTRATION_OPEN", minimumParticipants: 1, correctionOpen: true, season,
    teams: TEAMS.map((id) => ({ id, name: id, leader: id === captainOf, related: false, roster: [{ id: `p-${id}`, name: id }] })),
    ...extra,
  } as unknown as RoundContext;
}
const act = (who: Who, season: RoundContext["season"], id: string, body: Record<string, unknown>, extra: Partial<RoundContext> = {}) =>
  transition(context(who, structuredClone(season), extra), who, id, body);
const view = (who: Who, season: RoundContext["season"], id?: string, extra: Partial<RoundContext> = {}) =>
  roundView(context(who, season, extra), who, id) as Record<string, any>;

function drawn(kind: "KNOCKOUT" | "LEAGUE" = "KNOCKOUT") {
  return transition(context("host", null, { kind }), "host", null, { draw: true }).season;
}
type Season = ReturnType<typeof drawn>;
const report = (team: string, a: number, b: number) => ({ teamAScore: a, teamBScore: b, shootoutWinner: null, participantIds: [`p-${team}`] });
function dated(season: Season, id: string, extra: Partial<RoundContext> = {}) {
  return act("host", season, id, { dateAction: "ASSIGN", matchDate: "2026-12-12" }, extra).season;
}
/** Both captains report the same score: the match closes. */
function played(season: Season, id: string, a: number, b: number, extra: Partial<RoundContext> = {}) {
  const m = season.matches.find((x) => x.id === id)!;
  let next = m.date ? season : dated(season, id, extra);
  next = act(`captain:${m.A!}`, next, id, report(m.A!, a, b), extra).season;
  return act(`captain:${m.B!}`, next, id, report(m.B!, a, b), extra).season;
}
function disputed(season: Season, id: string, extra: Partial<RoundContext> = {}) {
  const m = season.matches.find((x) => x.id === id)!;
  let next = dated(season, id, extra);
  next = act(`captain:${m.A!}`, next, id, report(m.A!, 2, 0), extra).season;
  return act(`captain:${m.B!}`, next, id, report(m.B!, 0, 2), extra).season;
}
const escalated = (season: Season, id: string, extra: Partial<RoundContext> = {}) =>
  act("host", disputed(season, id, extra), id, { escalate: true, reason: "No photo of the sheet" }, extra).season;
const matchOf = (season: Season, round: number, number: number) => season.matches.find((m) => m.round === round && m.number === number)!;

describe("passing a disagreement to URBANO", () => {
  it("is offered to the organizer only on a disagreement, and needs a reason", () => {
    let season = drawn();
    const id = matchOf(season, 1, 1).id;
    expect(view("host", dated(season, id), id).canEscalate).toBe(false);
    season = disputed(season, id);
    expect(view("host", season, id).canEscalate).toBe(true);
    expect(view("urbano", season, id).canEscalate).toBe(false);
    expect(view(`captain:${matchOf(season, 1, 1).A}`, season, id).canEscalate).toBe(false);
    expect(() => act("host", season, id, { escalate: true, reason: "  " })).toThrow();
  });

  it("takes the decision away from the organizer and leaves it to URBANO", () => {
    let season = drawn();
    const id = matchOf(season, 1, 1).id;
    season = escalated(season, id);
    expect(view("host", season, id)).toMatchObject({ status: "ESCALATED", canResolve: false, canRecover: false, canEscalate: false });
    expect(() => act("host", season, id, { selectedReport: "A", reason: "no" })).toThrow();
    const resolved = act("urbano", season, id, { selectedReport: "A", reason: "Checked" }).season;
    expect(view("host", resolved, id).status).toBe("CLOSED");
    expect(resolved.matches.find((m) => m.id === id)!.escalated).toBeUndefined();
  });

  it("stops both teams from reporting any other match until it is resolved, and only them", () => {
    const league = { kind: "LEAGUE" as const };
    let season = drawn("LEAGUE");
    const first = season.matches[0];
    season = escalated(season, first.id, league);
    const other = season.matches.find((m) => m.id !== first.id && [m.A, m.B].includes(first.A))!;
    const unrelated = season.matches.find((m) => ![m.A, m.B].some((t) => t === first.A || t === first.B))!;
    season = dated(dated(season, other.id, league), unrelated.id, league);
    const captain = `captain:${first.A}` as Who;
    expect(view(captain, season, other.id, league)).toMatchObject({ canReport: false, held: true });
    expect(() => act(captain, season, other.id, report(first.A!, 1, 0), league)).toThrow();
    const opponent = other.A === first.A ? other.B! : other.A!;
    expect(view(`captain:${opponent}`, season, other.id, league).canReport).toBe(false);
    expect(view(`captain:${unrelated.A}`, season, unrelated.id, league)).toMatchObject({ canReport: true, held: false });
    const resolved = act("urbano", season, first.id, { officialScore: { teamAScore: 1, teamBScore: 0, shootoutWinner: null }, reason: "Checked" }, league).season;
    expect(view(captain, resolved, other.id, league).canReport).toBe(true);
  });
});

describe("the organizer's correction window", () => {
  it("closes when the database says so", () => {
    let season = drawn();
    const id = matchOf(season, 1, 1).id;
    season = played(season, id, 2, 1);
    const correct = { correctedScore: { teamAScore: 3, teamBScore: 1, shootoutWinner: null }, reason: "Typo" };
    expect(view("host", season, id).canCorrect).toBe(true);
    expect(view("host", season, id, { correctionOpen: false }).canCorrect).toBe(false);
    expect(() => act("host", season, id, correct, { correctionOpen: false })).toThrow();
    expect(view("host", season).matches.find((m: any) => m.id === id).correctable).toBe(true);
    expect(view("host", season, undefined, { correctionOpen: false }).matches.find((m: any) => m.id === id).correctable).toBe(false);
  });
});

describe("URBANO's override", () => {
  /** An 8-team cup played to the end; side A always wins 2–1. */
  function finishedCup() {
    let season = drawn();
    for (const round of [1, 2, 3]) for (const m of season.matches.filter((x) => x.round === round)) season = played(season, m.id, 2, 1);
    return season;
  }
  const flip = { score: { teamAScore: 0, teamBScore: 3, shootoutWinner: null }, reason: "The signed match sheet shows 0–3" };
  const override = (who: Who, season: Season, id: string, body: Record<string, unknown>, extra: Partial<RoundContext> = {}) =>
    overrideMatch(context(who, season, extra), who, id, body, ["sheet.jpg"]);

  it("is URBANO's alone: not the organizer's, not a captain's, and not URBANO's when one of the teams is theirs", () => {
    const season = finishedCup();
    const m = matchOf(season, 1, 1);
    expect(() => override("host", season, m.id, flip)).toThrow();
    expect(() => override(`captain:${m.A}`, season, m.id, flip)).toThrow();
    const conflicted = context("urbano", season);
    conflicted.teams.find((t) => t.id === m.A)!.related = true;
    expect(() => overrideMatch(conflicted, "urbano", m.id, flip, ["sheet.jpg"])).toThrow();
  });

  it("needs a reason and something to change", () => {
    const season = finishedCup();
    const id = matchOf(season, 1, 1).id;
    expect(() => override("urbano", season, id, { ...flip, reason: " " })).toThrow();
    expect(() => override("urbano", season, id, { reason: "why" })).toThrow();
    expect(() => override("urbano", season, id, { reason: "why", matchDate: "12/12/2026" })).toThrow();
  });

  it("empties every later match built on the old winner, says which, and keeps what they held", () => {
    const season = finishedCup();
    const target = matchOf(season, 1, 1);
    const before = JSON.stringify(season);
    const { season: next, entry } = override("urbano", season, target.id, flip);
    expect(JSON.stringify(season)).toBe(before);
    expect(entry.voided.map((v) => [v.round, v.number, v.result?.a])).toEqual([[2, 1, 2], [3, 1, 2]]);
    expect(matchOf(next, 2, 1)).toMatchObject({ A: target.B, B: matchOf(season, 2, 1).B, reports: {}, goals: [] });
    expect(matchOf(next, 2, 1).result).toBeUndefined();
    expect(matchOf(next, 2, 1).date).toBeUndefined();
    expect(matchOf(next, 3, 1).A).toBeUndefined();
    expect(matchOf(next, 3, 1).B).toBe(matchOf(season, 3, 1).B);
    expect(matchOf(next, 3, 1).result).toBeUndefined();
    // The other half of the bracket is not touched.
    expect(matchOf(next, 2, 2)).toEqual(matchOf(season, 2, 2));
    expect(entry.before.result).toEqual({ a: 2, b: 1, shootout: null });
    expect(entry.after.result).toEqual({ a: 0, b: 3, shootout: null });
    expect(next.overrides).toEqual([entry]);
    const seen = view(`captain:${target.A}`, next);
    expect(seen.champion).toBeNull();
    expect(seen.overrides[0].proof).toEqual(["sheet.jpg"]);
  });

  it("touches nothing later when the winner stays the same, when only the date changes, or in a league", () => {
    const season = finishedCup();
    const id = matchOf(season, 1, 1).id;
    expect(override("urbano", season, id, { score: { teamAScore: 5, teamBScore: 1, shootoutWinner: null }, reason: "r" }).entry.voided).toEqual([]);
    const moved = override("urbano", season, id, { matchDate: "2026-12-10", reason: "r" });
    expect(moved.entry.voided).toEqual([]);
    expect(matchOf(moved.season, 1, 1)).toMatchObject({ date: "2026-12-10", result: { a: 2, b: 1 } });
    let league = drawn("LEAGUE");
    league = played(league, league.matches[0].id, 2, 0, { kind: "LEAGUE" });
    const changed = override("urbano", league, league.matches[0].id, { score: { teamAScore: 0, teamBScore: 2, shootoutWinner: null }, reason: "r" }, { kind: "LEAGUE" });
    expect(changed.entry.voided).toEqual([]);
    expect(changed.season.matches.slice(1)).toEqual(league.matches.slice(1));
  });

  it("works on a finished tournament and after the organizer's window, and releases a held team", () => {
    const season = finishedCup();
    expect(override("urbano", season, matchOf(season, 3, 1).id, flip, { state: "COMPLETE", correctionOpen: false }).entry.voided).toEqual([]);
    let held = drawn();
    const id = matchOf(held, 1, 1).id;
    held = escalated(held, id);
    const done = override("urbano", held, id, flip).season;
    expect(matchOf(done, 1, 1).escalated).toBeUndefined();
    expect(matchOf(done, 2, 1).A).toBe(matchOf(done, 1, 1).B);
  });
});

describe("proof files past their 30 days", () => {
  it("says which overrides no longer have their files, and keeps what was written", () => {
    const season = drawn();
    const m = matchOf(season, 1, 1);
    const { season: after, entry } = overrideMatch(context("urbano", season), "urbano", m.id,
      { matchDate: "2026-12-10", reason: "The venue moved it" }, ["sheet.jpg"]);
    expect(view("host", after, undefined, { proofsKept: [entry.id] }).overrides[0].filesDeleted).toBe(false);
    expect(view("host", after, undefined, { proofsKept: [] }).overrides[0]).toMatchObject({ filesDeleted: true, reason: "The venue moved it", proof: ["sheet.jpg"] });
  });
});

describe("the proof files", () => {
  const file = (bytes: number[], type: string, name = "sheet") => ({ name, type, data: Buffer.from(bytes).toString("base64") });
  const jpeg = [0xff, 0xd8, 0xff, 0x00];

  it("accepts a photo or a PDF whose own bytes agree with its type", () => {
    expect(parseProofs([file(jpeg, "image/jpeg"), file([0x25, 0x50, 0x44, 0x46, 0x2d], "application/pdf", "../a\u0000b.pdf")]).map((p) => p.name)).toEqual(["sheet", "..ab.pdf"]);
  });

  it.each([
    ["nothing", []],
    ["not a list", "x"],
    ["four files", [1, 2, 3, 4].map(() => file(jpeg, "image/jpeg"))],
    ["a page called a photo", [file([...Buffer.from("<html>")], "image/jpeg")]],
    ["an unknown type", [file(jpeg, "text/html")]],
    ["no name", [file(jpeg, "image/jpeg", "  ")]],
    ["bad base64", [{ name: "a", type: "image/jpeg", data: "not base64!" }]],
    ["one file too large", [file([...jpeg, ...new Array(MAX_PROOF_BYTES).fill(0)], "image/jpeg")]],
    ["too large together", [1, 2].map(() => file([...jpeg, ...new Array(1_700_000).fill(0)], "image/jpeg"))],
  ])("refuses %s", (_label, value) => {
    expect(() => parseProofs(value)).toThrow();
  });
});
