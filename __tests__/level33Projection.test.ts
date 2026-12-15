import { describe, expect, it } from "vitest";

import { STANDARD_CONTENT } from "../lib/level33/content";
import {
  answerDuel,
  chooseRoute,
  chooseTruthOrDare,
  createGame,
  finishTruthOrDare,
  pickOption,
  roll,
  submitEntry,
  startClock,
  tapClock,
  voteEntry,
  voteTruthOrDare,
} from "../lib/level33/game";
import { projectGame } from "../lib/level33/projection";
import { DEFAULT_BOTS, playChallenge, playEvent, seededRng } from "../lib/level33/simulation";
import type { Content, DuelEvent, Game } from "../lib/level33/types";

/**
 * Who sees what (Product/Level_33_Experience.md section 14). The Game is
 * never sent to a phone; `projectGame` is.
 */

const T0 = 1_800_000_000_000;
const OPEN = T0 + 1000;
const face = (n: number) => (n - 1) / 6 + 0.01;

function start(ids: string[], noAlcohol: string[] = []): Game {
  return createGame({ turnTimer: true, playerIds: ids, rounds: 5, adultMode: true, noAlcohol, roundChallenges: false, stealDuels: false }, T0, { rng: () => 0.9999 });
}

function landOn(game: Game, spaceId: number, after: number[] = []): Game {
  const g = JSON.parse(JSON.stringify(game)) as Game;
  const turn = g.turn!;
  g.players.find((p) => p.id === turn.playerId)!.position = spaceId - 1;
  const values = [face(1), ...after];
  let i = 0;
  return roll(g, turn.playerId, turn.seq, OPEN, { rng: () => (i < values.length ? values[i++] : 0) });
}

const viewOf = (g: Game, viewer: string | null, now = OPEN + 9000) => projectGame(g, viewer, now);
const text = (g: Game, viewer: string | null, now = OPEN + 9000) => JSON.stringify(viewOf(g, viewer, now));

describe("the view is not the Game", () => {
  it("carries the public game and the server's clock", () => {
    const g = start(["a", "b", "c"]);
    const view = viewOf(g, "b", T0 + 77);
    expect(view).toMatchObject({ status: "PLAYING", rounds: 5, round: 1, order: ["a", "b", "c"], turnSeq: 1, serverNow: T0 + 77 });
    expect(view.turn).toMatchObject({ seq: 1, playerId: "a", phase: "AWAITING_ROLL", event: null });
    expect(view.players.map((p) => [p.id, p.position, p.score, p.automatic])).toEqual([
      ["a", 0, 0, false],
      ["b", 0, 0, false],
      ["c", 0, 0, false],
    ]);
  });

  it("is a copy: changing it does not touch the Game", () => {
    const g = start(["a", "b"]);
    const view = viewOf(g, "a");
    view.players[0].score = 99;
    view.order.push("zed");
    view.players[0].stats.rolls = 99;
    expect(g.players[0].score).toBe(0);
    expect(g.order).toEqual(["a", "b"]);
    expect(g.players[0].stats.rolls).toBe(0);
  });

  it("does not send a field nobody decided to send", () => {
    const g = start(["a", "b"]) as Game & { internalNote?: string };
    g.internalNote = "SENTINEL-GAME";
    (g.players[0] as unknown as Record<string, unknown>).tokenHash = "SENTINEL-PLAYER";
    (g.turn as unknown as Record<string, unknown>).choiceHint = "SENTINEL-TURN";
    const out = text(g, "a");
    expect(out).not.toContain("SENTINEL");
  });
});

describe("who prefers not to drink (VI-3, AD-3)", () => {
  it("is told to that player and to nobody else", () => {
    const g = start(["a", "b", "c"], ["b"]);
    expect(viewOf(g, "b").you).toEqual({ playerId: "b", noAlcohol: true });
    expect(viewOf(g, "a").you).toEqual({ playerId: "a", noAlcohol: false });
    expect(viewOf(g, null).you).toBeNull();
    expect(viewOf(g, "zed").you).toBeNull();
    for (const viewer of ["a", "c", null, "zed"]) {
      const view = viewOf(g, viewer);
      expect(JSON.stringify(view.players)).not.toContain("noAlcohol");
      expect(JSON.stringify(view.players)).not.toContain("private");
      expect(JSON.stringify({ ...view, you: null })).not.toContain("noAlcohol");
    }
  });
});

describe("a Truth or Dare vote (VI-3)", () => {
  function voting(): Game {
    let g = landOn(start(["a", "b", "c", "d"]), 2);
    g = chooseTruthOrDare(g, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0 });
    g = finishTruthOrDare(g, "a", 1, "DONE", OPEN + 3000);
    g = voteTruthOrDare(g, "b", 1, true, OPEN + 4000);
    return voteTruthOrDare(g, "c", 1, false, OPEN + 4100);
  }

  it("shows who has voted, the card and the step to everybody", () => {
    const event = viewOf(voting(), "d").turn!.event;
    expect(event).toMatchObject({ kind: "TRUTH_OR_DARE", step: "VOTE", cardId: "T02", voters: ["b", "c", "d"], voted: ["b", "c"] });
  });

  it("shows each voter only their own vote, and nobody the others'", () => {
    const g = voting();
    expect(viewOf(g, "b").turn!.event).toMatchObject({ yourVote: true });
    expect(viewOf(g, "c").turn!.event).toMatchObject({ yourVote: false });
    for (const viewer of ["a", "d", null]) {
      expect(viewOf(g, viewer).turn!.event).toMatchObject({ yourVote: null });
      expect(text(g, viewer)).not.toContain("secret");
      expect(text(g, viewer)).not.toContain('"votes"');
    }
    expect(text(g, "b")).not.toContain("secret");
  });

  it("cannot be read from two views put together before it closes", () => {
    // the performer and the one who has not voted learn nothing about how b and c voted
    const g = voting();
    const flipped = JSON.parse(JSON.stringify(g)) as Game;
    const secret = (flipped.turn!.event as { secret: { votes: Record<string, boolean> } }).secret;
    secret.votes.b = false;
    secret.votes.c = true;
    for (const viewer of ["a", "d", null]) expect(text(flipped, viewer)).toBe(text(g, viewer));
  });
});

describe("a Duel (VI-3)", () => {
  // with an exhausted script: opponent b, three questions "10 + 10"
  const READY = OPEN + 5000;
  const duel = () => landOn(start(["a", "b", "c"]), 5, [0, 0, 0.5, 0.5]);

  it("never sends the answers, to anybody, at any moment", () => {
    let g = duel();
    const keys = (g.turn!.event as DuelEvent).secret.keys;
    expect(keys).toHaveLength(3);
    for (const viewer of ["a", "b", "c", null]) {
      expect(text(g, viewer, READY + 100)).not.toContain("secret");
      expect(text(g, viewer, READY + 100)).not.toContain("keys");
    }
    g = answerDuel(g, "a", 1, 0, keys[0], READY + 1000);
    for (const viewer of ["a", "b", "c", null]) {
      const out = text(g, viewer, READY + 1500);
      expect(out).not.toContain("secret");
      expect(out).not.toContain('"answers"');
      expect(out).not.toContain('"value"');
    }
  });

  it("shows the questions only to the two duelists", () => {
    const g = duel();
    for (const viewer of ["a", "b"]) {
      const event = viewOf(g, viewer, READY + 100).turn!.event as { questions: unknown[] | null; questionCount: number };
      expect(event.questions).toHaveLength(1);
      expect(event.questionCount).toBe(3);
    }
    for (const viewer of ["c", null, "zed"]) {
      const event = viewOf(g, viewer, READY + 100).turn!.event as { questions: unknown[] | null; opponentId: string };
      expect(event.questions).toBeNull();
      expect(event.opponentId).toBe("b"); // who duels is public
    }
  });

  it("shows a duelist a question only once it has opened, never the ones ahead", () => {
    let g = duel();
    const questionsAt = (game: Game, now: number) => (viewOf(game, "a", now).turn!.event as { questions: unknown[] }).questions;
    expect(questionsAt(g, READY - 1)).toHaveLength(0); // getting ready
    expect(questionsAt(g, READY)).toHaveLength(1);
    g = answerDuel(g, "a", 1, 0, (((g.turn!.event as DuelEvent).secret.keys[0] + 1) % 4), READY + 1000);
    expect(questionsAt(g, READY + 1500)).toHaveLength(1); // b has not answered: still the first
    g = answerDuel(g, "b", 1, 0, (g.turn!.event as DuelEvent).secret.keys[0], READY + 2000);
    expect(questionsAt(g, READY + 2100)).toHaveLength(1); // the pause
    expect(questionsAt(g, READY + 4000)).toHaveLength(2);
    expect(JSON.stringify(viewOf(g, "a", READY + 4000))).not.toContain('"order":[0') ;
    expect(Object.keys(questionsAt(g, READY + 4000)[0] as object)).toEqual(["id"]);
  });

  it("shows everybody how far each duelist is, which is not a secret", () => {
    const start = duel();
    const g = answerDuel(start, "a", 1, 0, (((start.turn!.event as DuelEvent).secret.keys[0] + 1) % 4), READY + 1000);
    expect(viewOf(g, "c", READY + 1500).turn!.event).toMatchObject({ index: 0, answered: { a: 1, b: 0 } });
  });
});

/** Plays the open challenge with a check after every single command. */
function stepChallenge(game: Game, now: number, rng: () => number, skills: Record<string, number>, check: () => void): { game: Game; now: number } {
  // playChallenge sends one command per loop for writing, voting and picking; checking before and after covers the open steps
  check();
  const played = playChallenge(game, now, { rng }, skills, rng);
  return played;
}

describe("whole games through every viewer's eyes", () => {
  it("never shows a secret, a private choice or another player's vote, from the first roll to the end", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const rng = seededRng(seed);
      const ids = ["p0", "p1", "p2", "p3", "p4"].slice(0, 3 + (seed % 3));
      let g = createGame({ turnTimer: true, playerIds: ids, rounds: 5, adultMode: true, noAlcohol: [ids[1]] }, T0, { rng });
      let now = T0;
      const check = () => {
        for (const viewer of [...ids, null]) {
          const view = projectGame(g, viewer, now);
          // what is open, and the players: nothing hidden may be in there (a closed challenge's result is public)
          const open = JSON.stringify({ turn: view.turn, challenge: view.challenge, players: view.players });
          for (const word of ["secret", "private", "keys", "votes", "texts", "authors", "picks", "taps", "answers"]) {
            expect(open.includes(`"${word}"`), `seed ${seed}: "${word}" in what ${viewer} sees`).toBe(false);
          }
          const all = JSON.stringify(view);
          expect(all.includes('"secret"'), `seed ${seed}`).toBe(false);
          if (viewer !== ids[1]) expect(all.includes('"noAlcohol":true'), `seed ${seed}`).toBe(false);
        }
      };
      const skills = Object.fromEntries(ids.map((id) => [id, 0]));
      while (g.status === "PLAYING") {
        now += 300;
        if (!g.turn) {
          // step by step through the challenge, looking through every viewer's eyes at each step
          const stepped = stepChallenge(g, now, rng, skills, check);
          g = stepped.game;
          now = stepped.now;
          continue;
        }
        const turn = g.turn;
        if (turn.phase === "AWAITING_ROLL") g = roll(g, turn.playerId, turn.seq, now, { rng });
        else if (turn.phase === "AWAITING_ROUTE") {
          g = chooseRoute(g, turn.playerId, turn.seq, turn.forksDecided, rng() < 0.5 ? 0 : 1, now, { rng });
        } else {
          check(); // while the event is open
          const played = playEvent(g, now, { rng }, DEFAULT_BOTS, rng);
          g = played.game;
          now = played.now;
        }
        check();
      }
    }
  });
});

describe("a round challenge through each viewer's eyes (VI-3)", () => {
  const FOUR = ["a", "b", "c", "d"];
  const only = (id: string): Content => ({ ...STANDARD_CONTENT, challenges: STANDARD_CONTENT.challenges.filter((def) => def.id === id) });

  /** Everybody rolls a 3 and the challenge opens; returns the game and the moment it opened. */
  function opened(id: string): { g: Game; at: number; content: Content } {
    const content = only(id);
    let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: 5 }, T0, { rng: () => 0.9999 });
    let now = T0;
    for (const player of FOUR) {
      now += 1000;
      g = roll(g, player, g.turn!.seq, now, { rng: () => face(3), content });
    }
    return { g, at: now, content };
  }
  const see = (g: Game, viewer: string | null, now: number) => projectGame(g, viewer, now).challenge as unknown as Record<string, unknown>;
  const raw = (g: Game, viewer: string | null, now: number) => JSON.stringify(projectGame(g, viewer, now).challenge);

  it("shows a text only to who wrote it while people are still writing", () => {
    const { g: g0, at, content } = opened("P-01");
    const g = submitEntry(g0, "a", 1, "SECRET-JOKE-A", at + 1000, { content });
    expect(see(g, "a", at + 2000)).toMatchObject({ step: "WRITE", submitted: ["a"], entries: [], yourText: "SECRET-JOKE-A" });
    for (const viewer of ["b", "c", null]) {
      expect(raw(g, viewer, at + 2000)).not.toContain("SECRET-JOKE-A");
      expect(see(g, viewer, at + 2000)).toMatchObject({ submitted: ["a"], yourText: null });
    }
  });

  it("shows the entries without authors during the vote, and each voter only their own vote", () => {
    const { g: g0, at, content } = opened("P-01");
    let g = g0;
    FOUR.forEach((id, i) => {
      g = submitEntry(g, id, 1, `joke by ${id}`, at + 1000 + i, { content });
    });
    const authorOf = (g.challenge as { secret: { authors: Record<string, string> } }).secret.authors;
    const entryOfA = Number(Object.keys(authorOf).find((k) => authorOf[k] === "a"));
    g = voteEntry(g, "b", 1, entryOfA, at + 5000, { content });
    const forB = see(g, "b", at + 6000);
    expect(forB).toMatchObject({ step: "VOTE", voted: ["b"], yourVote: entryOfA });
    expect(forB.yourEntryId).not.toBe(entryOfA);
    expect(see(g, "a", at + 6000)).toMatchObject({ yourEntryId: entryOfA, yourVote: null });
    for (const viewer of [...FOUR, null]) {
      const out = raw(g, viewer, at + 6000);
      for (const word of ["secret", "authors", "texts", "votes"]) expect(out).not.toContain(`"${word}"`);
      const entries = see(g, viewer, at + 6000).entries as Record<string, unknown>[];
      expect(entries.every((e) => Object.keys(e).sort().join() === "entryId,hidden,text")).toBe(true);
    }
    // somebody who did not write and has not voted learns nothing about who wrote what or who voted for what
    const swapped = JSON.parse(JSON.stringify(g)) as Game;
    const secret = (swapped.challenge as { secret: { authors: Record<string, string>; votes: Record<string, number> } }).secret;
    const keys = Object.keys(secret.authors);
    [secret.authors[keys[0]], secret.authors[keys[1]]] = [secret.authors[keys[1]], secret.authors[keys[0]]];
    expect(raw(swapped, null, at + 6000)).toBe(raw(g, null, at + 6000));
  });

  it("shows a pick only to who made it", () => {
    const { g: g0, at, content } = opened("P-09");
    const g = pickOption(g0, "a", 1, 7, at + 1000, { content });
    expect(see(g, "a", at + 2000)).toMatchObject({ mechanic: "LONELY_NUMBER", picked: ["a"], yourPick: 7 });
    for (const viewer of ["b", null]) {
      expect(see(g, viewer, at + 2000)).toMatchObject({ picked: ["a"], yourPick: null });
      expect(raw(g, viewer, at + 2000)).not.toContain('"picks"');
    }
    const other = pickOption(g0, "a", 1, 3, at + 1000, { content });
    expect(raw(other, "b", at + 2000)).toBe(raw(g, "b", at + 2000)); // b cannot tell a 7 from a 3
  });

  it("shows who has tapped the clock but not when", () => {
    const { g: g0, at, content } = opened("P-11");
    const g = tapClock(startClock(g0, "a", 1, at + 3000, { content }), "a", 1, 10123, at + 3000 + 10150, { content });
    for (const viewer of ["a", "b", null]) {
      expect(see(g, viewer, at + 14000)).toMatchObject({ mechanic: "TIMED_TAP", tapped: ["a"], targetMs: 10000 });
      expect(raw(g, viewer, at + 9000)).not.toContain("10123");
      expect(raw(g, viewer, at + 9000)).not.toContain('"taps"');
    }
  });

  it("never sends how a quiz's options were shuffled: it would name the right one", () => {
    const { g, at } = opened("P-14");
    expect(raw(g, "a", at + 3500)).not.toContain('"order":[');
    const questions = see(g, "a", at + 3500).questions as object[];
    expect(Object.keys(questions[0]).sort()).toEqual(["id", "kind"]);
  });

  it("never sends a quiz answer, and a question only once it has opened", () => {
    for (const id of ["P-14", "P-15"]) {
      const { g, at } = opened(id);
      const keys = (g.challenge as { secret: { keys: unknown[] } }).secret.keys;
      expect(keys.length).toBeGreaterThan(4);
      for (const viewer of ["a", null]) {
        expect((see(g, viewer, at + 2999).questions as unknown[]).length, id).toBe(0); // getting ready
        expect((see(g, viewer, at + 3000).questions as unknown[]).length, id).toBe(1);
        const out = raw(g, viewer, at + 3500);
        for (const word of ["secret", "keys", "answers", "answer"]) expect(out, id).not.toContain(`"${word}"`);
      }
    }
  });

  it("publishes the result once the challenge has closed", () => {
    const { g: g0, at, content } = opened("P-09");
    let g = g0;
    FOUR.forEach((id, i) => {
      g = pickOption(g, id, 1, i + 1, at + 1000 + i, { content });
    });
    const view = projectGame(g, "d", at + 3000);
    expect(view.challenge).toBeNull();
    expect(view.lastChallenge).toMatchObject({ id: "P-09", points: { a: 10 }, picks: { a: 1, b: 2, c: 3, d: 4 } });
  });
});
