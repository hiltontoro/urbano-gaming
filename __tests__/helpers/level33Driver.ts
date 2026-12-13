import { rightChoice } from "../../lib/level33/questions";
import {
  answerDuel,
  answerQuiz,
  chooseDuelOpponent,
  pickOption,
  submitEntry, submitSelfie,
  startClock,
  tapClock,
  voteEntry,
  chooseOption,
  chooseRoute,
  chooseTruthOrDare,
  finishTruthOrDare,
  roll,
  stopRoulette,
  takeShot,
  voteTruthOrDare,
} from "../../lib/level33/game";
import type { Deps, Game } from "../../lib/level33/types";

/**
 * Test driver for Level 33: closes whatever is open with plain, fixed
 * decisions, so a test about something else can play through any space.
 *
 * Truth or Dare: Truth, Done, everybody votes fulfilled. Duel: the player in turn
 * answers right. Roulette: stopped at once. Choice: the first option. Route: the
 * ring.
 */
export function closeEvent(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now;
  const seq = g.turn?.seq;
  let guard = 200;
  while (g.status === "PLAYING" && g.turn && g.turn.seq === seq && g.turn.phase === "EVENT" && g.turn.event && guard > 0) {
    guard -= 1;
    const event = g.turn.event;
    const actor = g.turn.playerId;
    t += 10;
    if (event.kind === "TRUTH_OR_DARE") {
      if (event.step === "CHOOSE") g = chooseTruthOrDare(g, actor, seq as number, "TRUTH", t, deps);
      else if (event.step === "PERFORM") g = finishTruthOrDare(g, actor, seq as number, "DONE", t, deps);
      else g = voteTruthOrDare(g, event.voters.find((id) => !event.voted.includes(id)) as string, seq as number, true, t, deps);
    } else if (event.kind === "DUEL_CHOICE") {
      g = chooseDuelOpponent(g, actor, seq as number, event.candidates[0], t, deps);
    } else if (event.kind === "DUEL") {
      t = Math.max(t, event.openedAt + 10);
      const index = event.index;
      const key = rightChoice(event.questions[index]);
      g = answerDuel(g, actor, seq as number, index, key, t, deps);
    } else if (event.kind === "ROULETTE") {
      g = stopRoulette(g, actor, seq as number, t, deps);
    } else if (event.kind === "SHOT") {
      g = takeShot(g, actor, seq as number, null, t, deps);
    } else {
      g = chooseOption(g, actor, seq as number, 0, t, deps);
    }
  }
  return { game: g, now: t };
}

/**
 * Closes the open round challenge with plain decisions: everybody writes,
 * everybody votes for the first entry that is not theirs, everybody picks
 * the first option, taps on the target and answers right.
 */
export function closeChallenge(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now;
  const round = g.challenge?.round as number;
  let guard = 400;
  while (g.status === "PLAYING" && g.challenge && g.challenge.round === round && guard > 0) {
    guard -= 1;
    const c = g.challenge;
    t += 10;
    if (c.mechanic === "WRITE_VOTE") {
      if (c.step === "SELFIE") g = submitSelfie(g, c.participants.find((id) => !c.selfies.includes(id)) as string, round, t, deps);
      else if (c.step === "WRITE") g = submitEntry(g, c.participants.find((id) => !c.submitted.includes(id)) as string, round, c.input === "DRAWING" || c.input === "PAINT" ? "[[0,1,1,2,2]]" : "text", t, deps);
      else {
        const voter = c.participants.find((id) => !c.voted.includes(id)) as string;
        const entry = c.entries.find((e) => !e.hidden && c.secret.authors[String(e.entryId)] !== voter);
        g = voteEntry(g, voter, round, (entry as { entryId: number }).entryId, t, deps);
      }
    } else if (c.mechanic === "TIMED_TAP") {
      const who = c.participants.find((id) => !c.tapped.includes(id)) as string;
      g = startClock(g, who, round, t, deps);
      t += c.targetMs;
      g = tapClock(g, who, round, c.targetMs, t, deps);
    } else if (c.mechanic === "QUIZ") {
      t = Math.max(t, c.openedAt + 10);
      const q = c.questions[c.index];
      const key = q.kind === "CHOICE" ? rightChoice(q) : c.secret.keys[c.index];
      const who = c.participants.find((id) => c.secret.answers[id].length <= c.index) as string;
      g = answerQuiz(g, who, round, c.index, key, t, deps);
    } else {
      const low = c.mechanic === "LONELY_NUMBER" ? 1 : 0;
      g = pickOption(g, c.participants.find((id) => !c.picked.includes(id)) as string, round, low, t, deps);
    }
  }
  return { game: g, now: t };
}

/** Plays one whole turn of whoever is in turn: roll, stay on the ring at a fork, close any event. */
export function playTurn(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now + 10;
  const turn = g.turn;
  if (!turn) return { game: g, now: t };
  const seq = turn.seq;
  if (turn.phase === "AWAITING_ROLL") g = roll(g, turn.playerId, seq, t, deps);
  let guard = 20;
  while (g.status === "PLAYING" && g.turn && g.turn.seq === seq && guard > 0) {
    guard -= 1;
    t += 10;
    if (g.turn.phase === "AWAITING_ROUTE") {
      g = chooseRoute(g, g.turn.playerId, seq, g.turn.forksDecided, 0, t, deps);
    } else if (g.turn.phase === "EVENT") {
      const closed = closeEvent(g, t, deps);
      g = closed.game;
      t = closed.now;
    } else {
      break;
    }
  }
  return { game: g, now: t };
}

/** Plays whole turns until the game ends. */
export function playToEnd(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now;
  let guard = 2000;
  while (g.status === "PLAYING" && guard > 0) {
    guard -= 1;
    const played = g.turn ? playTurn(g, t, deps) : closeChallenge(g, t, deps);
    g = played.game;
    t = played.now;
  }
  return { game: g, now: t };
}
