import { describe, expect, it } from "vitest";

import {
  alivePlayers,
  cancelImpostorMatch,
  castVote,
  closeVote,
  createImpostorMatch,
  groupLives,
  guessWord,
  impostorsLeft,
  maxImpostors,
  openVote,
  skipGuess,
} from "../lib/impostor/match";
import { projectImpostor } from "../lib/impostor/projection";
import { CATEGORY_IDS, GUESS_OPTION_COUNT, ImpostorError, type Deps, type ImpostorMatch } from "../lib/impostor/types";
import { WORD_BANK, findWord } from "../lib/impostor/words";

const NOW = 1_800_000_000_000;

function seeded(seed = 1): Deps {
  let state = seed;
  return {
    rng: () => {
      state = (state * 48_271) % 2_147_483_647;
      return state / 2_147_483_647;
    },
  };
}

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ memberId: `p${i + 1}`, displayName: `Jugador ${i + 1}` }));

function deal(n: number, impostorCount = 1, seed = 7): ImpostorMatch {
  return createImpostorMatch({ id: "m1", roomId: "r1", players: people(n), impostorCount, now: NOW, deps: seeded(seed) });
}

const host = { memberId: "p1", isHost: true };
const as = (memberId: string) => ({ memberId, isHost: false });
const impostors = (m: ImpostorMatch) => m.players.filter((p) => p.impostor).map((p) => p.memberId);
const innocents = (m: ImpostorMatch) => m.players.filter((p) => !p.impostor).map((p) => p.memberId);
const aliveIds = (m: ImpostorMatch) => alivePlayers(m).map((p) => p.memberId);

/** Everyone alive votes `target`; the target votes for `otherwise`. */
function voteOut(match: ImpostorMatch, target: string, otherwise?: string): ImpostorMatch {
  let m = openVote(match, host, match.round);
  const fallback = otherwise ?? aliveIds(m).find((id) => id !== target)!;
  const seq = m.vote!.seq;
  for (const voter of aliveIds(m)) {
    m = castVote(m, as(voter), { voteSeq: seq, targetId: voter === target ? fallback : target }, NOW, seeded(3));
  }
  return m;
}

const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    if (err instanceof ImpostorError) return err.code;
    throw err;
  }
  return null;
};

describe("numbers (IR-4, IR-5)", () => {
  it("allows impostors up to 20% and gives a life for every five players", () => {
    const table = Array.from({ length: 18 }, (_, i) => i + 3).map((n) => [n, maxImpostors(n), groupLives(n)]);
    expect(table).toEqual([
      [3, 1, 1], [4, 1, 1], [5, 1, 1],
      [6, 1, 2], [7, 1, 2], [8, 1, 2], [9, 1, 2],
      [10, 2, 2],
      [11, 2, 3], [12, 2, 3], [13, 2, 3], [14, 2, 3],
      [15, 3, 3],
      [16, 3, 4], [17, 3, 4], [18, 3, 4], [19, 3, 4],
      [20, 4, 4],
    ]);
  });

  it("never lets the impostors reach parity while the group still has a life", () => {
    for (let n = 3; n <= 20; n++) {
      const worstInnocentsAlive = n - maxImpostors(n) - (groupLives(n) - 1);
      expect(worstInnocentsAlive, `${n} players`).toBeGreaterThan(maxImpostors(n));
    }
  });
});

describe("dealing a match", () => {
  it("picks the impostors, the word and its eight options", () => {
    const m = deal(10, 2);
    expect(m.status).toBe("PLAYING");
    expect(m.phase).toBe("CLUES");
    expect(impostors(m)).toHaveLength(2);
    expect(m.livesLeft).toBe(2);
    expect(m.wordId.startsWith(`${m.categoryId}:`)).toBe(true);
    expect(new Set(m.guessOptionIds).size).toBe(GUESS_OPTION_COUNT);
    expect(m.guessOptionIds).toContain(m.wordId);
    expect(m.guessOptionIds.every((id) => id.startsWith(`${m.categoryId}:`))).toBe(true);
    expect(aliveIds(m)).toContain(m.starterId);
  });

  it("can make anybody the impostor and let anybody start", () => {
    const seen = { impostor: new Set<string>(), starter: new Set<string>() };
    for (let seed = 1; seed <= 300; seed++) {
      const m = deal(5, 1, seed * 101);
      seen.impostor.add(impostors(m)[0]);
      seen.starter.add(m.starterId);
    }
    expect(seen.impostor.size).toBe(5);
    expect(seen.starter.size).toBe(5);
  });

  it("refuses too few, too many or repeated players, and too many impostors", () => {
    expect(codeOf(() => deal(2))).toBe("INVALID_PLAYERS");
    expect(codeOf(() => deal(21))).toBe("INVALID_PLAYERS");
    expect(codeOf(() => createImpostorMatch({ id: "m", roomId: "r", players: [...people(3), people(1)[0]], now: NOW })))
      .toBe("INVALID_PLAYERS");
    for (const bad of [0, 2, 1.5, "1", null]) {
      expect(codeOf(() => deal(9, bad as number)), String(bad)).toBe("INVALID_CONFIG");
    }
    expect(codeOf(() => deal(10, 3))).toBe("INVALID_CONFIG");
  });

  it("deals only from the chosen categories", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const m = createImpostorMatch({
        id: "m", roomId: "r", players: people(4), categories: ["HONDURAS"], now: NOW, deps: seeded(seed),
      });
      expect(m.categoryId).toBe("HONDURAS");
      expect(m.categoryIds).toEqual(["HONDURAS"]);
    }
    for (const bad of [[], ["NOPE"], ["FOOD", "NOPE"], "FOOD"]) {
      expect(codeOf(() => createImpostorMatch({ id: "m", roomId: "r", players: people(4), categories: bad, now: NOW })))
        .toBe("INVALID_CONFIG");
    }
  });

  it("does not deal the word of the previous match again (IR-16)", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const m = createImpostorMatch({
        id: "m", roomId: "r", players: people(4), categories: ["FOOD"], avoidWordId: "FOOD:1", now: NOW, deps: seeded(seed),
      });
      expect(m.wordId).not.toBe("FOOD:1");
    }
  });

  it("has enough words, each one once per category and in both languages", () => {
    for (const category of CATEGORY_IDS) {
      const words = WORD_BANK[category];
      expect(words.length, category).toBeGreaterThanOrEqual(24);
      expect(new Set(words.map((w) => w.es.toLowerCase())).size, category).toBe(words.length);
      expect(new Set(words.map((w) => w.en.toLowerCase())).size, category).toBe(words.length);
      for (const word of words) {
        expect(word.es && word.en).toBeTruthy();
        expect(findWord(word.id)).toBe(word);
      }
    }
  });
});

describe("voting (IR-9 to IR-12)", () => {
  it("is opened only by whoever runs the room, once per round", () => {
    const m = deal(6);
    expect(codeOf(() => openVote(m, as("p2"), 1))).toBe("NOT_HOST");
    const open = openVote(m, host, 1);
    expect(open.phase).toBe("VOTE");
    expect(open.vote!.candidateIds).toEqual(aliveIds(m));
    expect(openVote(open, host, 1)).toBe(open);
    expect(openVote(m, host, 2)).toBe(m);
    expect(m.phase).toBe("CLUES");
  });

  it("takes one final vote for somebody else", () => {
    const open = openVote(deal(6), host, 1);
    const seq = open.vote!.seq;
    const voted = castVote(open, as("p2"), { voteSeq: seq, targetId: "p3" }, NOW);
    expect(voted.vote!.ballots).toEqual({ p2: "p3" });
    expect(open.vote!.ballots).toEqual({});
    expect(castVote(voted, as("p2"), { voteSeq: seq, targetId: "p3" }, NOW)).toBe(voted);
    expect(codeOf(() => castVote(voted, as("p2"), { voteSeq: seq, targetId: "p4" }, NOW))).toBe("ALREADY_VOTED");
    expect(codeOf(() => castVote(open, as("p2"), { voteSeq: seq, targetId: "p2" }, NOW))).toBe("INVALID_VOTE");
    expect(codeOf(() => castVote(open, as("p2"), { voteSeq: seq, targetId: "nadie" }, NOW))).toBe("INVALID_VOTE");
    expect(codeOf(() => castVote(open, as("visita"), { voteSeq: seq, targetId: "p3" }, NOW))).toBe("NOT_A_PLAYER");
    // A tap left over from another ballot does nothing.
    expect(castVote(open, as("p2"), { voteSeq: seq + 1, targetId: "p3" }, NOW)).toBe(open);
  });

  it("an innocent who is voted out costs a life and play goes on", () => {
    const m = deal(7);
    const target = innocents(m)[0];
    const after = voteOut(m, target);
    expect(after.status).toBe("PLAYING");
    expect(after.phase).toBe("CLUES");
    expect(after.round).toBe(2);
    expect(after.livesLeft).toBe(1);
    expect(aliveIds(after)).not.toContain(target);
    expect(after.starterId).not.toBe(m.starterId);
    expect(after.last).toMatchObject({ outId: target, wasImpostor: false, lifeLost: true, runoffNext: false });
    expect(Object.keys(after.last!.ballots)).toHaveLength(7);
    // Whoever left can no longer vote.
    const open = openVote(after, host, 2);
    expect(codeOf(() => castVote(open, as(target), { voteSeq: open.vote!.seq, targetId: aliveIds(open)[0] }, NOW)))
      .toBe("PLAYER_OUT");
    expect(open.vote!.candidateIds).not.toContain(target);
  });

  it("the impostors win when the lives run out", () => {
    let m = deal(7);
    m = voteOut(m, innocents(m)[0]);
    m = voteOut(m, innocents(m)[1]);
    expect(m).toMatchObject({ status: "FINISHED", winner: "IMPOSTORS", endReason: "NO_LIVES", livesLeft: 0 });
    expect(m.vote).toBeNull();
  });

  it("with one life, the first mistake ends the match", () => {
    const m = deal(4);
    expect(voteOut(m, innocents(m)[0])).toMatchObject({ status: "FINISHED", winner: "IMPOSTORS" });
  });

  it("votes a tie again among the tied, and a second tie costs a life", () => {
    let m = openVote(deal(6), host, 1);
    const seq = m.vote!.seq;
    // p1, p2, p3 vote p4; p4, p5, p6 vote p1: three each.
    for (const [voter, target] of [["p1", "p4"], ["p2", "p4"], ["p3", "p4"], ["p4", "p1"], ["p5", "p1"], ["p6", "p1"]]) {
      m = castVote(m, as(voter), { voteSeq: seq, targetId: target }, NOW);
    }
    expect(m.phase).toBe("VOTE");
    expect(m.vote).toMatchObject({ runoff: true, candidateIds: ["p1", "p4"], ballots: {} });
    expect(m.vote!.seq).toBe(seq + 1);
    expect(m.last).toMatchObject({ outId: null, topIds: ["p1", "p4"], runoffNext: true, lifeLost: false });
    expect(codeOf(() => castVote(m, as("p2"), { voteSeq: m.vote!.seq, targetId: "p3" }, NOW))).toBe("INVALID_VOTE");

    const again = m.vote!.seq;
    for (const [voter, target] of [["p1", "p4"], ["p2", "p4"], ["p3", "p4"], ["p4", "p1"], ["p5", "p1"], ["p6", "p1"]]) {
      m = castVote(m, as(voter), { voteSeq: again, targetId: target }, NOW);
    }
    expect(m).toMatchObject({ status: "PLAYING", phase: "CLUES", round: 2, livesLeft: 1 });
    expect(aliveIds(m)).toHaveLength(6);
    expect(m.last).toMatchObject({ outId: null, lifeLost: true, runoffNext: false });
  });

  it("whoever runs the room can close a vote with what arrived", () => {
    let m = openVote(deal(7), host, 1);
    const seq = m.vote!.seq;
    expect(codeOf(() => closeVote(m, host, seq, NOW))).toBe("NO_VOTES");
    expect(codeOf(() => closeVote(m, as("p2"), seq, NOW))).toBe("NOT_HOST");
    const target = innocents(m)[0];
    const voter = aliveIds(m).find((id) => id !== target)!;
    m = castVote(m, as(voter), { voteSeq: seq, targetId: target }, NOW);
    const closed = closeVote(m, host, seq, NOW, seeded(2));
    expect(closed.last).toMatchObject({ outId: target, ballots: { [voter]: target } });
    expect(closeVote(closed, host, seq, NOW)).toBe(closed);
  });
});

describe("catching impostors (IR-11, IR-13)", () => {
  it("catching one of two costs no life and the match goes on", () => {
    const m = deal(10, 2);
    const after = voteOut(m, impostors(m)[0]);
    expect(after).toMatchObject({ status: "PLAYING", phase: "CLUES", round: 2, livesLeft: 2 });
    expect(impostorsLeft(after)).toBe(1);
  });

  it("the last one caught gets one guess: right wins, wrong loses", () => {
    const m = deal(8);
    const caught = voteOut(m, impostors(m)[0]);
    expect(caught).toMatchObject({ status: "PLAYING", phase: "GUESS", guesserId: impostors(m)[0] });
    const wrong = caught.guessOptionIds.find((id) => id !== caught.wordId)!;

    expect(codeOf(() => guessWord(caught, as(innocents(m)[0]), caught.wordId, NOW))).toBe("NOT_YOUR_GUESS");
    expect(codeOf(() => guessWord(caught, as(caught.guesserId!), "FOOD:999", NOW))).toBe("INVALID_GUESS");

    const right = guessWord(caught, as(caught.guesserId!), caught.wordId, NOW);
    expect(right).toMatchObject({ status: "FINISHED", winner: "IMPOSTORS", endReason: "GUESSED" });
    expect(guessWord(right, as(caught.guesserId!), caught.wordId, NOW)).toBe(right);
    expect(codeOf(() => guessWord(right, as(caught.guesserId!), wrong, NOW))).toBe("MATCH_CLOSED");

    expect(guessWord(caught, as(caught.guesserId!), wrong, NOW))
      .toMatchObject({ status: "FINISHED", winner: "GROUP", endReason: "WRONG_GUESS" });
  });

  it("whoever runs the room can skip a guess nobody can make", () => {
    const m = deal(8);
    const caught = voteOut(m, impostors(m)[0]);
    expect(codeOf(() => skipGuess(caught, as("p2"), NOW))).toBe("NOT_HOST");
    expect(codeOf(() => skipGuess(m, host, NOW))).toBe("WRONG_PHASE");
    const skipped = skipGuess(caught, host, NOW);
    expect(skipped).toMatchObject({ status: "FINISHED", winner: "GROUP", endReason: "GUESS_SKIPPED" });
    expect(skipGuess(skipped, host, NOW)).toBe(skipped);
  });

  it("can be cancelled by whoever runs the room, once", () => {
    const m = deal(5);
    expect(codeOf(() => cancelImpostorMatch(m, as("p2"), NOW))).toBe("NOT_HOST");
    const cancelled = cancelImpostorMatch(m, host, NOW);
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelImpostorMatch(cancelled, host, NOW)).toBe(cancelled);
    expect(codeOf(() => openVote(cancelled, host, 1))).toBe("MATCH_CLOSED");
  });
});

describe("what each phone receives (IR-18)", () => {
  const mentionsWord = (view: unknown, wordId: string) => {
    const text = JSON.stringify(view);
    const word = findWord(wordId);
    return text.includes(`"${word.id}"`) || text.includes(`"es":"${word.es}"`) || text.includes(`"en":"${word.en}"`);
  };

  it("never sends the word to an impostor or to somebody sitting out while the match is on", () => {
    const m = deal(10, 2);
    const [first, second] = impostors(m);
    let state = m;
    const check = () => {
      for (const viewer of [first, second, "visita"]) {
        const view = projectImpostor(state, viewer);
        expect(view.word, viewer).toBeNull();
        expect(mentionsWord(view, m.wordId), viewer).toBe(false);
      }
    };
    check();
    state = openVote(state, host, 1);
    check();
    state = voteOut(m, first);
    check();
    // The control: a player who may see it does.
    expect(mentionsWord(projectImpostor(state, innocents(m)[0]), m.wordId)).toBe(true);
  });

  it("does not say who the impostors are until they are out or it is over", () => {
    const m = deal(10, 2);
    const viewer = innocents(m)[0];
    expect(projectImpostor(m, viewer).players.map((p) => p.impostor)).toEqual(Array(10).fill(null));
    expect(projectImpostor(m, impostors(m)[0]).players.map((p) => p.impostor)).toEqual(Array(10).fill(null));
    const after = voteOut(m, impostors(m)[0]);
    const revealed = projectImpostor(after, viewer).players.filter((p) => p.impostor !== null);
    expect(revealed).toEqual([expect.objectContaining({ id: impostors(m)[0], impostor: true, out: true })]);
  });

  it("keeps a ballot private until the vote is over", () => {
    let m = openVote(deal(6), host, 1);
    m = castVote(m, as("p2"), { voteSeq: m.vote!.seq, targetId: "p3" }, NOW);
    const other = projectImpostor(m, "p4");
    expect(other.vote).toMatchObject({ votedIds: ["p2"], voterCount: 6, yourVote: null });
    expect(JSON.stringify(other.vote)).not.toContain('"p2":"p3"');
    expect(projectImpostor(m, "p2").vote!.yourVote).toBe("p3");
  });

  it("gives the eight options only to whoever is guessing, and opens everything at the end", () => {
    const m = deal(8);
    const impostor = impostors(m)[0];
    const caught = voteOut(m, impostor);
    expect(projectImpostor(caught, impostor).guess!.options).toHaveLength(GUESS_OPTION_COUNT);
    expect(projectImpostor(caught, innocents(m)[0]).guess).toMatchObject({ isYou: false, options: [] });
    const done = guessWord(caught, as(impostor), caught.wordId, NOW);
    const view = projectImpostor(done, impostor);
    expect(view.word!.id).toBe(m.wordId);
    expect(view.guessedWord!.id).toBe(m.wordId);
    expect(view.players.every((p) => p.impostor !== null)).toBe(true);
  });
});
