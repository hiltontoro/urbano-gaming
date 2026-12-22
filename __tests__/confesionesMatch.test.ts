import { describe, expect, it } from "vitest";

import {
  alivePlayers,
  cancelConfesionesMatch,
  createConfesionesMatch,
  nextPhrase,
  revealNow,
  submitAnswer,
  tick,
  timeUp,
} from "../lib/confesiones/match";
import { PHRASE_BANK, findPhrase } from "../lib/confesiones/phrases";
import { projectConfesiones } from "../lib/confesiones/projection";
import {
  ANSWER_SECONDS,
  ConfesionesError,
  PENALTY_WORD,
  PHRASES_PER_MATCH,
  SPICE_LEVELS,
  type Answer,
  type ConfesionesMatch,
  type Deps,
} from "../lib/confesiones/types";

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

function deal(n: number, level?: unknown, avoid?: string[], seed = 7): ConfesionesMatch {
  return createConfesionesMatch({ id: "m1", roomId: "r1", players: people(n), level, avoidPhraseIds: avoid, now: NOW, deps: seeded(seed) });
}

const host = { memberId: "p1", isHost: true };
const as = (memberId: string) => ({ memberId, isHost: false });
const aliveIds = (m: ConfesionesMatch) => alivePlayers(m).map((p) => p.memberId);

const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    if (err instanceof ConfesionesError) return err.code;
    throw err;
  }
  return null;
};

/** Everybody still in answers the open phrase; ids not in `yes` say «Yo nunca». The last answer reveals it. */
function play(match: ConfesionesMatch, yes: string[], at = NOW + 1000): ConfesionesMatch {
  let m = match;
  const seq = m.open!.seq;
  for (const id of aliveIds(m)) {
    m = submitAnswer(m, as(id), { seq, answer: yes.includes(id) ? "YES" : "NO" }, at);
  }
  return m;
}

/** The host moves on to the next phrase. */
function advance(match: ConfesionesMatch, level?: unknown, at = NOW + 2000): ConfesionesMatch {
  return nextPhrase(match, host, { seq: match.last!.seq, level }, at, seeded(11));
}

describe("the phrases (CF-11, CF-13)", () => {
  it("has at least 40 phrases per level, each with both languages and a unique id", () => {
    const ids = new Set<string>();
    for (const level of SPICE_LEVELS) {
      expect(PHRASE_BANK[level].length).toBeGreaterThanOrEqual(40);
      for (const phrase of PHRASE_BANK[level]) {
        expect(phrase.es.length).toBeGreaterThan(10);
        expect(phrase.en.length).toBeGreaterThan(10);
        expect(phrase.level).toBe(level);
        expect(ids.has(phrase.id)).toBe(false);
        ids.add(phrase.id);
        expect(findPhrase(phrase.id)).toBe(phrase);
      }
    }
  });

  it("names no brand and no real person", () => {
    const banned = /whatsapp|facebook|instagram|tiktok|tinder|snapchat|netflix|google|uber|youtube|messi|ronaldo|trump|biden/i;
    for (const phrase of Object.values(PHRASE_BANK).flat()) {
      expect(banned.test(phrase.es + " " + phrase.en)).toBe(false);
    }
  });

  it("keeps «Muy picante» out of the Founder's forbidden ground", () => {
    const forbidden = /droga|cocaína|marihuana|\bsexo\b|desnud|golpe|\bmatar\b|\brobar\b|\biglesia\b|\bdios\b|religi|polític|enfermedad|\bdrugs?\b|cocaine|marijuana|\bsex\b|naked|\bkill|steal|church|\bgod\b|religio|politic|disease/i;
    for (const phrase of PHRASE_BANK[3]) expect(forbidden.test(phrase.es + " " + phrase.en)).toBe(false);
  });
});

describe("dealing a match (CF-2 to CF-4)", () => {
  it("opens the first phrase from the chosen level, with 20 seconds to answer", () => {
    for (const level of SPICE_LEVELS) {
      const m = deal(4, level);
      expect(m.status).toBe("PLAYING");
      expect(m.phase).toBe("ANSWER");
      expect(m.level).toBe(level);
      expect(m.startLevel).toBe(level);
      expect(m.open!.seq).toBe(1);
      expect(m.open!.level).toBe(level);
      expect(findPhrase(m.open!.phraseId).level).toBe(level);
      expect(m.open!.closesAt).toBe(NOW + ANSWER_SECONDS * 1000);
      expect(m.players.every((p) => p.letters === 0 && p.outAtPhrase === null)).toBe(true);
    }
  });

  it("starts Suave when no level is given", () => {
    expect(deal(4).level).toBe(1);
  });

  it("takes 3 to 20 players, each once", () => {
    expect(codeOf(() => deal(2))).toBe("INVALID_PLAYERS");
    expect(codeOf(() => deal(21))).toBe("INVALID_PLAYERS");
    expect(() => deal(3)).not.toThrow();
    expect(() => deal(20)).not.toThrow();
    const twice = [...people(3), people(3)[0]];
    expect(codeOf(() => createConfesionesMatch({ id: "m", roomId: "r", players: twice, now: NOW }))).toBe("INVALID_PLAYERS");
  });

  it("refuses a level that is not 1, 2 or 3", () => {
    for (const bad of [0, 4, "2", 1.5, true, {}, []]) {
      expect(codeOf(() => deal(4, bad))).toBe("INVALID_CONFIG");
    }
  });

  it("never repeats a phrase inside a match, even changing level", () => {
    let m = deal(3, 1);
    const seen = new Set([m.open!.phraseId]);
    for (let n = 1; n < PHRASES_PER_MATCH; n++) {
      m = advance(play(m, []), ((n % 3) + 1) as 1 | 2 | 3);
      expect(seen.has(m.open!.phraseId)).toBe(false);
      seen.add(m.open!.phraseId);
    }
    expect(seen.size).toBe(PHRASES_PER_MATCH);
  });

  it("avoids the previous match's phrases while others are left (CF-13)", () => {
    const first = deal(3, 1, undefined, 3);
    let m = first;
    for (let n = 1; n < PHRASES_PER_MATCH; n++) m = advance(play(m, []));
    const used = [...m.usedPhraseIds];
    expect(used).toHaveLength(PHRASES_PER_MATCH);
    let next = deal(3, 1, used, 5);
    const dealt = [next.open!.phraseId];
    for (let n = 1; n < PHRASES_PER_MATCH; n++) {
      next = advance(play(next, []));
      dealt.push(next.open!.phraseId);
    }
    expect(dealt.filter((id) => used.includes(id))).toEqual([]);
  });
});

describe("answering (CF-5, CF-6, CF-14)", () => {
  it("gives a letter to whoever says «sí» and none to whoever says «nunca»", () => {
    const m = play(deal(4), ["p2", "p4"]);
    expect(m.phase).toBe("REVEAL");
    expect(m.open).toBeNull();
    expect(m.players.map((p) => p.letters)).toEqual([0, 1, 0, 1]);
    expect(m.last).toMatchObject({ seq: 1, yesIds: ["p2", "p4"], lateIds: [], outIds: [] });
  });

  it("waits until everybody still in has answered", () => {
    let m = deal(3);
    m = submitAnswer(m, as("p1"), { seq: 1, answer: "YES" }, NOW + 500);
    m = submitAnswer(m, as("p2"), { seq: 1, answer: "NO" }, NOW + 600);
    expect(m.phase).toBe("ANSWER");
    expect(m.players.every((p) => p.letters === 0)).toBe(true);
    m = submitAnswer(m, as("p3"), { seq: 1, answer: "NO" }, NOW + 700);
    expect(m.phase).toBe("REVEAL");
  });

  it("an answer is final: the same one again does nothing, another is refused", () => {
    let m = submitAnswer(deal(3), as("p1"), { seq: 1, answer: "YES" }, NOW + 100);
    expect(submitAnswer(m, as("p1"), { seq: 1, answer: "YES" }, NOW + 200)).toBe(m);
    expect(codeOf(() => submitAnswer(m, as("p1"), { seq: 1, answer: "NO" }, NOW + 200))).toBe("ALREADY_ANSWERED");
    expect(m.open!.answers).toEqual({ p1: "YES" });
  });

  it("refuses an answer that is neither sí nor nunca, and somebody who is not playing", () => {
    const m = deal(3);
    for (const bad of ["MAYBE", "yes", "", null, undefined, 1]) {
      expect(codeOf(() => submitAnswer(m, as("p1"), { seq: 1, answer: bad }, NOW + 100))).toBe("INVALID_ANSWER");
    }
    expect(codeOf(() => submitAnswer(m, as("stranger"), { seq: 1, answer: "NO" }, NOW + 100))).toBe("NOT_A_PLAYER");
  });

  it("ignores a tap for a phrase that is already over", () => {
    const m = play(deal(3), ["p1"]);
    expect(submitAnswer(m, as("p2"), { seq: 1, answer: "YES" }, NOW + 1500)).toBe(m);
    const next = advance(m);
    expect(submitAnswer(next, as("p2"), { seq: 1, answer: "YES" }, NOW + 2500)).toBe(next);
    expect(next.open!.answers).toEqual({});
  });

  it("a player's letters follow the word: the first «sí» is a P, the sixth leaves them out (CF-6, CF-8)", () => {
    let m = deal(4);
    const letters: number[] = [];
    for (let n = 1; n <= PENALTY_WORD.length; n++) {
      m = play(m, ["p1"]);
      letters.push(m.players[0].letters);
      if (n < PENALTY_WORD.length) m = advance(m);
    }
    expect(letters).toEqual([1, 2, 3, 4, 5, 6]);
    expect(PENALTY_WORD).toBe("PECADO");
    expect(m.players[0].outAtPhrase).toBe(6);
    expect(m.last!.outIds).toEqual(["p1"]);
    expect(aliveIds(m)).toEqual(["p2", "p3", "p4"]);
  });

  it("somebody who is out keeps watching: cannot answer and is not waited for (CF-8)", () => {
    let m = deal(4);
    for (let n = 1; n <= PENALTY_WORD.length; n++) {
      m = play(m, ["p1"]);
      if (n < PENALTY_WORD.length) m = advance(m);
    }
    m = advance(m);
    expect(codeOf(() => submitAnswer(m, as("p1"), { seq: m.open!.seq, answer: "NO" }, NOW + 5000))).toBe("PLAYER_OUT");
    // the three still in are enough to reveal it
    m = play(m, ["p2"], NOW + 5000);
    expect(m.phase).toBe("REVEAL");
    expect(m.players[0].letters).toBe(6);
    expect(m.players[1].letters).toBe(1);
  });
});

describe("time (CF-7)", () => {
  it("does nothing before the time is up", () => {
    const m = deal(3);
    expect(tick(m, NOW + ANSWER_SECONDS * 1000 - 1)).toBe(m);
    expect(timeUp(m, NOW + 5000)).toBe(m);
  });

  it("reveals when the time is up, and whoever did not answer counts as «sí»", () => {
    let m = deal(4);
    m = submitAnswer(m, as("p1"), { seq: 1, answer: "YES" }, NOW + 1000);
    m = submitAnswer(m, as("p2"), { seq: 1, answer: "NO" }, NOW + 2000);
    const after = timeUp(m, NOW + ANSWER_SECONDS * 1000);
    expect(after.phase).toBe("REVEAL");
    expect(after.last).toMatchObject({ yesIds: ["p1"], lateIds: ["p3", "p4"], outIds: [] });
    expect(after.players.map((p) => p.letters)).toEqual([1, 0, 1, 1]);
    // the late ones are not counted as having confessed it
    expect(after.confessed).toEqual([{ phraseId: m.open!.phraseId, count: 1 }]);
  });

  it("a second time-up changes nothing", () => {
    const first = timeUp(deal(3), NOW + ANSWER_SECONDS * 1000);
    expect(timeUp(first, NOW + ANSWER_SECONDS * 1000 + 5000)).toBe(first);
  });

  it("an answer that arrives after the time is up is too late", () => {
    const m = deal(3);
    const late = submitAnswer(m, as("p1"), { seq: 1, answer: "NO" }, NOW + ANSWER_SECONDS * 1000 + 1);
    expect(late.phase).toBe("REVEAL");
    expect(late.last!.lateIds).toEqual(["p1", "p2", "p3"]);
    expect(late.players.every((p) => p.letters === 1)).toBe(true);
  });

  it("whoever runs the room can reveal early, and only they", () => {
    let m = deal(3);
    m = submitAnswer(m, as("p2"), { seq: 1, answer: "NO" }, NOW + 1000);
    expect(codeOf(() => revealNow(m, as("p2"), 1, NOW + 2000))).toBe("NOT_HOST");
    const shown = revealNow(m, host, 1, NOW + 2000);
    expect(shown.phase).toBe("REVEAL");
    expect(shown.last).toMatchObject({ yesIds: [], lateIds: ["p1", "p3"] });
    // a second tap, or one for another phrase, changes nothing
    expect(revealNow(shown, host, 1, NOW + 2100)).toBe(shown);
    expect(revealNow(m, host, 2, NOW + 2000)).toBe(m);
  });
});

describe("the next phrase and the spice level (CF-4)", () => {
  it("only whoever runs the room moves on, and only after a reveal", () => {
    const answering = deal(3);
    expect(codeOf(() => nextPhrase(play(answering, []), as("p2"), { seq: 1 }, NOW + 2000))).toBe("NOT_HOST");
    // still answering: a tap that came too early does nothing
    expect(nextPhrase(answering, host, { seq: 1 }, NOW + 1000)).toBe(answering);
  });

  it("deals the next phrase from the level chosen now, and keeps it", () => {
    let m = play(deal(3, 1), []);
    const next = advance(m, 3);
    expect(next.level).toBe(3);
    expect(next.open!.seq).toBe(2);
    expect(next.open!.level).toBe(3);
    expect(findPhrase(next.open!.phraseId).level).toBe(3);
    expect(next.phase).toBe("ANSWER");
    expect(next.open!.closesAt).toBe(NOW + 2000 + ANSWER_SECONDS * 1000);
    const again = advance(play(next, [], NOW + 3000), undefined, NOW + 4000);
    expect(again.level).toBe(3);
  });

  it("refuses a bad level and ignores a repeated tap", () => {
    const m = play(deal(3), []);
    expect(codeOf(() => advance(m, 7))).toBe("INVALID_CONFIG");
    const next = advance(m, 2);
    expect(nextPhrase(next, host, { seq: 1, level: 2 }, NOW + 2100, seeded(1))).toBe(next);
  });
});

describe("the end of the match (CF-9, CF-10)", () => {
  it("ends after the tenth phrase; those with the fewest letters win", () => {
    let m = deal(4);
    for (let n = 1; n <= PHRASES_PER_MATCH; n++) {
      m = play(m, n % 2 === 0 ? ["p1"] : n === 5 ? ["p2"] : []);
      if (n < PHRASES_PER_MATCH) {
        expect(m.status).toBe("PLAYING");
        m = advance(m);
      }
    }
    expect(m.status).toBe("FINISHED");
    expect(m.endReason).toBe("COMPLETED");
    expect(m.players.map((p) => p.letters)).toEqual([5, 1, 0, 0]);
    expect(m.winnerIds).toEqual(["p3", "p4"]);
    expect(m.last!.seq).toBe(PHRASES_PER_MATCH);
    expect(m.open).toBeNull();
  });

  it("says only «¡Empate!» when everybody ends level (everyone nunca)", () => {
    let m = deal(3);
    for (let n = 1; n <= PHRASES_PER_MATCH; n++) {
      m = play(m, []);
      if (n < PHRASES_PER_MATCH) m = advance(m);
    }
    const view = projectConfesiones(m, "p1", NOW + 100_000);
    expect(view.winnerIds).toEqual(["p1", "p2", "p3"]);
    expect(view.tie).toBe(true);
  });

  it("ends early when only one player is left in; they win", () => {
    let m = deal(3);
    for (let n = 1; n <= PENALTY_WORD.length; n++) {
      m = play(m, ["p1", "p2"]);
      if (n < PENALTY_WORD.length) m = advance(m);
    }
    expect(m.status).toBe("FINISHED");
    expect(m.endReason).toBe("ONE_LEFT");
    expect(m.winnerIds).toEqual(["p3"]);
    expect(projectConfesiones(m, "p3", NOW + 100_000).tie).toBe(false);
  });

  it("ends when nobody is left in, and then it is a tie", () => {
    let m = deal(3);
    for (let n = 1; n <= PENALTY_WORD.length; n++) {
      m = play(m, ["p1", "p2", "p3"]);
      if (n < PENALTY_WORD.length) m = advance(m);
    }
    expect(m.status).toBe("FINISHED");
    expect(m.endReason).toBe("NONE_LEFT");
    expect(m.winnerIds).toHaveLength(3);
    expect(projectConfesiones(m, "p1", NOW + 100_000).tie).toBe(true);
  });

  it("is final: nothing more happens to a finished match", () => {
    let m = deal(3);
    for (let n = 1; n <= PHRASES_PER_MATCH; n++) {
      m = play(m, []);
      if (n < PHRASES_PER_MATCH) m = advance(m);
    }
    expect(codeOf(() => submitAnswer(m, as("p1"), { seq: 10, answer: "YES" }, NOW + 90_000))).toBe("MATCH_CLOSED");
    expect(codeOf(() => nextPhrase(m, host, { seq: 10 }, NOW + 90_000))).toBe("MATCH_CLOSED");
    expect(codeOf(() => revealNow(m, host, 10, NOW + 90_000))).toBe("MATCH_CLOSED");
    expect(timeUp(m, NOW + 90_000)).toBe(m);
  });

  it("a last phrase left to time out ends the match too", () => {
    let m = deal(3);
    for (let n = 1; n < PHRASES_PER_MATCH; n++) m = advance(play(m, []));
    const done = timeUp(m, m.open!.closesAt);
    expect(done.status).toBe("FINISHED");
    expect(done.endReason).toBe("COMPLETED");
    expect(done.players.map((p) => p.letters)).toEqual([1, 1, 1]);
  });

  it("can be cancelled by whoever runs the room, once", () => {
    const m = deal(3);
    expect(codeOf(() => cancelConfesionesMatch(m, as("p2"), NOW))).toBe("NOT_HOST");
    const cancelled = cancelConfesionesMatch(m, host, NOW + 10);
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.open).toBeNull();
    expect(cancelConfesionesMatch(cancelled, host, NOW + 20)).toBe(cancelled);
    expect(codeOf(() => submitAnswer(cancelled, as("p1"), { seq: 1, answer: "NO" }, NOW))).toBe("MATCH_CLOSED");
  });

  it("never mutates the match it was given", () => {
    const m = deal(3);
    const frozen = JSON.stringify(m);
    submitAnswer(m, as("p1"), { seq: 1, answer: "YES" }, NOW + 100);
    revealNow(m, host, 1, NOW + 100);
    timeUp(m, NOW + ANSWER_SECONDS * 1000);
    expect(JSON.stringify(m)).toBe(frozen);
  });
});

describe("what a phone may receive (CF-14, CF-15)", () => {
  it("never carries anybody else's answer while the phrase is open", () => {
    let m = deal(4);
    m = submitAnswer(m, as("p1"), { seq: 1, answer: "YES" }, NOW + 100);
    m = submitAnswer(m, as("p2"), { seq: 1, answer: "NO" }, NOW + 200);
    const strangers = ["p3", "p4"].map((id) => JSON.stringify(projectConfesiones(m, id, NOW + 300)));
    for (const json of strangers) {
      expect(json).not.toMatch(/"YES"|"NO"/);
      expect(json).not.toContain("answers");
    }
    // somebody who answered sees only their own
    const mine = projectConfesiones(m, "p1", NOW + 300);
    expect(mine.you.answered).toBe("YES");
    expect(JSON.stringify(mine)).not.toContain('"NO"');
    expect(projectConfesiones(m, "p2", NOW + 300).you.answered).toBe("NO");
    expect(projectConfesiones(m, "p3", NOW + 300).you.answered).toBeNull();
    // everybody can see who has answered, not what
    expect(projectConfesiones(m, "p3", NOW + 300).answeredIds).toEqual(["p1", "p2"]);
    expect(projectConfesiones(m, "p3", NOW + 300).answererCount).toBe(4);
  });

  it("shows who got a letter once the phrase is revealed, and counts down by the server's clock", () => {
    let m = deal(3);
    const view = projectConfesiones(m, "p2", NOW + 5000);
    expect(view.msLeft).toBe(ANSWER_SECONDS * 1000 - 5000);
    expect(view.phrase!.id).toBe(m.open!.phraseId);
    expect(view.phraseNumber).toBe(1);
    expect(view.phraseTotal).toBe(10);
    expect(view.word).toBe("PECADO");
    m = play(m, ["p3"]);
    const shown = projectConfesiones(m, "p1", NOW + 2000);
    expect(shown.msLeft).toBeNull();
    expect(shown.last!.yesIds).toEqual(["p3"]);
    expect(shown.phrase!.id).toBe(m.last!.phraseId);
    expect(shown.players.find((p) => p.id === "p3")!.letters).toBe(1);
  });

  it("answers a time-out on a read without saving anything", () => {
    const m = deal(3);
    const view = projectConfesiones(m, "p1", NOW + ANSWER_SECONDS * 1000);
    expect(view.phase).toBe("REVEAL");
    expect(view.last!.lateIds).toEqual(["p1", "p2", "p3"]);
    expect(m.phase).toBe("ANSWER");
  });

  it("names the phrase most people confessed, only when somebody did (CF-10)", () => {
    let m = deal(4);
    for (let n = 1; n <= PHRASES_PER_MATCH; n++) {
      // the third phrase is confessed by three people, the others by one
      m = play(m, n === 3 ? ["p1", "p2", "p3"] : n === 1 ? ["p1"] : []);
      if (n < PHRASES_PER_MATCH) m = advance(m);
    }
    const view = projectConfesiones(m, "p4", NOW + 100_000);
    expect(view.topPhrase!.count).toBe(3);
    expect(view.topPhrase!.phrase.id).toBe(m.confessed[2].phraseId);

    let quiet = deal(3);
    for (let n = 1; n <= PHRASES_PER_MATCH; n++) {
      quiet = play(quiet, []);
      if (n < PHRASES_PER_MATCH) quiet = advance(quiet);
    }
    expect(projectConfesiones(quiet, "p1", NOW + 100_000).topPhrase).toBeNull();
  });

  it("tells somebody in the room who is not playing that they are watching", () => {
    const view = projectConfesiones(deal(3), "someone-else", NOW + 100);
    expect(view.you).toEqual({ memberId: "someone-else", playing: false, out: false, answered: null });
  });
});
