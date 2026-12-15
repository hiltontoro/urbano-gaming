import { describe, expect, it } from "vitest";

import { STANDARD_CONTENT } from "../lib/level33/content";
import {
  answerDuel, createGame, pickDuel, readyDuel, roll, skipWait, startDuelClock, stopDuelClock, tick, voteDuel,
} from "../lib/level33/game";
import { projectGame } from "../lib/level33/projection";
import { questionText } from "../lib/level33/rehearsal/texts";
import type { DuelEvent, DuelPickEvent, Game } from "../lib/level33/types";

/**
 * The kinds of duel (founder, 2026-12-14): questions by topic, maths, the
 * stopwatch and, in rooms with alcohol, who drinks fastest.
 */

const T0 = 1_800_000_000_000;
const DUEL = 5;

function onDuel(ids = ["a", "b", "c"], options: { adultMode?: boolean; turnTimer?: boolean } = {}): Game {
  const fresh = createGame(
    { playerIds: ids, rounds: 5, roundChallenges: false, stealDuels: false, duelMenu: true, turnTimer: options.turnTimer ?? true, adultMode: options.adultMode },
    T0,
    { rng: () => 0.9999 }
  );
  const g = JSON.parse(JSON.stringify(fresh)) as Game;
  g.players[0].position = DUEL - 1;
  return roll(g, "a", g.turn!.seq, T0 + 1000, { rng: () => 0.01 });
}
const pickOf = (g: Game) => g.turn!.event as DuelPickEvent;
const duelOf = (g: Game) => g.turn!.event as DuelEvent;
const rival = (g: Game) => (g.turn!.event as { opponentId: string }).opponentId;
const third = (g: Game, ids = ["a", "b", "c"]) => ids.find((id) => id !== "a" && id !== rival(g))!;
const score = (g: Game, id: string) => g.players.find((p) => p.id === id)!.score;

describe("choosing the duel", () => {
  it("offers the topics, maths and the stopwatch; the drink only in rooms with alcohol", () => {
    expect(pickOf(onDuel()).choices).toEqual(["GENERAL", "HONDURAS", "FUTBOL", "CINE", "MATH", "CLOCK"]);
    expect(pickOf(onDuel(undefined, { adultMode: true })).choices).toContain("CHUG");
  });

  it("lets only the player in turn pick, and only from what is offered", () => {
    const g = onDuel();
    expect(() => pickDuel(g, rival(g), 1, "MATH", T0 + 2000)).toThrow();
    expect(() => pickDuel(g, "a", 1, "CHUG", T0 + 2000)).toThrow();
  });

  it("asks only the topic that was picked", () => {
    for (const topic of ["GENERAL", "HONDURAS", "FUTBOL", "CINE"] as const) {
      const g = pickDuel(onDuel(), "a", 1, topic, T0 + 2000);
      const pool = STANDARD_CONTENT.duelTopics[topic]!;
      expect(duelOf(g).questions).toHaveLength(3);
      for (const q of duelOf(g).questions) expect(pool).toContain(q.id);
    }
  });

  it("asks sums whose marked answer is the true one", () => {
    let g = pickDuel(onDuel(), "a", 1, "MATH", T0 + 2000);
    const event = duelOf(g);
    event.questions.forEach((q, i) => {
      const shown = questionText(q.id, q.order);
      const [, a, op, b] = /(\d+) (\+|−|×) (\d+)/.exec(shown.text)!;
      const right = op === "+" ? +a + +b : op === "−" ? +a - +b : +a * +b;
      expect(shown.options[event.secret.keys[i]]).toBe(String(right));
      expect(new Set(shown.options).size).toBe(4);
    });
    g = answerDuel(g, "a", 1, 0, duelOf(g).secret.keys[0], duelOf(g).openedAt + 500);
    expect(duelOf(g).index).toBe(1);
  });

  it("draws the duel itself when the time to pick runs out, and never the drink", () => {
    for (let i = 0; i < 20; i += 1) {
      const g = onDuel(undefined, { adultMode: true });
      const late = tick(g, g.turn!.deadline!, { rng: () => i / 20 });
      expect(duelOf(late).kind).toBe("DUEL");
      expect(duelOf(late).topic).not.toBe("CHUG");
      expect(late.players.find((p) => p.id === "a")!.missedActions).toBe(g.players.find((p) => p.id === "a")!.missedActions);
    }
  });
});

describe("the stopwatch duel", () => {
  const opened = () => pickDuel(onDuel(), "a", 1, "CLOCK", T0 + 2000);
  function stopped(g: Game, who: string, ms: number): Game {
    return stopDuelClock(startDuelClock(g, who, 1, T0 + 3000), who, 1, ms, T0 + 3000 + ms);
  }

  it("is won by whoever stops closest to ten seconds", () => {
    let g = opened();
    const other = rival(g);
    g = stopped(stopped(g, "a", 9400), other, 10100);
    expect(g.lastEvent).toMatchObject({ kind: "DUEL", topic: "CLOCK", outcome: "LOST", offBy: { player: 600, opponent: 100 } });
    expect(score(g, other)).toBe(3);
  });

  it("is lost by whoever never stops, and keeps each time from the others until the end", () => {
    let g = opened();
    const other = rival(g);
    g = stopped(g, "a", 7000);
    expect(JSON.stringify(projectGame(g, other, T0 + 11000))).not.toContain("7000");
    expect(tick(g, g.turn!.deadline!).lastEvent).toMatchObject({ outcome: "WON", offBy: { player: 3000, opponent: null } });
  });

  it("is only for the two in it", () => {
    const g = opened();
    expect(() => startDuelClock(g, third(g), 1, T0 + 3000)).toThrow();
  });

  it("waits for a ready that it does not need, and can be closed by the host", () => {
    const slow = pickDuel(onDuel(undefined, { turnTimer: false }), "a", 1, "CLOCK", T0 + 2000);
    expect(slow.turn!.deadline).toBeNull();
    expect(readyDuel(slow, "a", 1, T0 + 2500).turn!.deadline).toBeNull();
    expect(skipWait(slow, 1, T0 + 3000).lastEvent).toMatchObject({ kind: "DUEL", outcome: "DRAW" });
  });
});

describe("the drinking duel", () => {
  const opened = (ids = ["a", "b", "c"]) => pickDuel(onDuel(ids, { adultMode: true }), "a", 1, "CHUG", T0 + 2000);

  it("is judged by those who watched", () => {
    const g = opened(["a", "b", "c", "d"]);
    const other = rival(g);
    const judges = duelOf(g).chug!.judges;
    expect(judges).toHaveLength(2);
    expect(() => voteDuel(g, "a", 1, "a", T0 + 3000)).toThrow();
    expect(() => voteDuel(g, judges[0], 1, judges[1], T0 + 3000)).toThrow();
    let voted = voteDuel(g, judges[0], 1, other, T0 + 3000);
    expect((projectGame(voted, "a", T0 + 3000).turn!.event as { chug: { yourVote: unknown } }).chug.yourVote).toBeNull();
    voted = voteDuel(voted, judges[1], 1, other, T0 + 3100);
    expect(voted.lastEvent).toMatchObject({ topic: "CHUG", outcome: "LOST" });
  });

  it("needs the two to agree when there is nobody else, and is a draw if they do not", () => {
    let g = opened(["a", "b"]);
    g = voteDuel(voteDuel(g, "a", 1, "a", T0 + 3000), "b", 1, "b", T0 + 3100);
    expect(g.lastEvent).toMatchObject({ outcome: "DRAW" });
  });
});
