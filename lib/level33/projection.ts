import type {
  DuelChoice, EntryInput } from "./types";
import type { Challenge, ChallengeFormat, Color, Wheel, Game, PlayerState, PlayerStats, Turn, TurnEvent } from "./types";

/**
 * URBANO Level 33 — what one person may see of a Game
 * (Product/Level_33_Experience.md section 14).
 *
 * The stored Game holds things that are hidden while an event is open
 * (votes, duel keys and answers) and things that are private to one player
 * (who prefers not to drink). A phone never receives the Game: it receives
 * this view, built for the person asking.
 *
 * Every event and every player is rebuilt field by field. A field that is
 * added to the Game later is therefore NOT sent until somebody decides here
 * that it may be.
 */

export interface PlayerView {
  id: string;
  position: number;
  score: number;
  automatic: boolean;
  stats: PlayerStats;
}

export type EventView =
  | {
      kind: "TRUTH_OR_DARE";
      step: "CHOOSE" | "PERFORM" | "VOTE";
      choice: "TRUTH" | "DARE" | null;
      cardId: string | null;
      adult: boolean;
      replaced: number;
      substitute: boolean;
      voters: string[];
      voted: string[];
      /** The viewer's own vote, once cast; nobody else's (VI-3). */
      yourVote: boolean | null;
    }
  | { kind: "DUEL_CHOICE"; candidates: string[] }
  | {
      kind: "DUEL";
      steal: boolean;
      opponentId: string;
      ready: string[];
      questionCount: number;
      index: number;
      openedAt: number;
      answered: Record<string, number>;
      last: { index: number; winnerId: string | null } | null;
      topic: DuelChoice | null;
      clock: { started: string[]; tapped: string[] } | null;
      /** Who judges the drink and who has; only your own vote comes back. */
      chug: { judges: string[]; voted: string[]; yourVote: string | null } | null;
      /** Only for the two duelists, and only up to the question now open (VI-3); never how it was shuffled. */
      questions: { id: string }[] | null;
    }
  | { kind: "DUEL_PICK"; opponentId: string; choices: DuelChoice[] }
  | { kind: "SHOT"; candidates: string[] }
  | { kind: "ROULETTE"; wheel: Wheel; openedAt: number; startAngle: number; speed: number }
  | { kind: "CHOICE"; cardId: string };

interface ChallengeViewBase {
  round: number;
  id: string;
  category: Challenge["category"];
  promptId: string | null;
  participants: string[];
  format: ChallengeFormat;
  sides: Record<Color, string[]> | null;
  deadline: number | null;
}

/** A round challenge as one person may see it while it is open (VI-3). */
export type ChallengeView =
  | (ChallengeViewBase & {
      mechanic: "WRITE_VOTE";
      input: EntryInput;
      step: "SELFIE" | "WRITE" | "VOTE";
      selfies: string[];
      /** Whose selfie the viewer works on; nobody else's assignment is shown. */
      yourSubjectId: string | null;
      submitted: string[];
      /** Anonymous: no entry says who wrote it until the result. */
      entries: { entryId: number; text: string; hidden: boolean; subjectId?: string }[];
      voted: string[];
      /** The viewer's own text, which entry is theirs, and their own vote. */
      yourText: string | null;
      yourEntryId: number | null;
      yourVote: number | null;
    })
  | (ChallengeViewBase & {
      mechanic: "MATCH_PICK" | "LONELY_NUMBER" | "SAFE_RISKY";
      options: number;
      optionPlayers: string[] | null;
      picked: string[];
      yourPick: number | null;
    })
  | (ChallengeViewBase & { mechanic: "TIMED_TAP"; openedAt: number; targetMs: number; started: string[]; tapped: string[] })
  | (ChallengeViewBase & {
      mechanic: "QUIZ";
      questionCount: number;
      index: number;
      openedAt: number;
      answered: Record<string, number>;
      /** Only the questions that have opened; never an answer, nor how it was shuffled. */
      questions: ({ kind: "CHOICE"; id: string } | { kind: "TRUE_FALSE"; promptId: string })[];
    });

export interface TurnView {
  seq: number;
  round: number;
  playerId: string;
  phase: Turn["phase"];
  deadline: number | null;
  die: number | null;
  stepsLeft: number;
  forksDecided: number;
  event: EventView | null;
}

export interface GameView {
  schema: 1;
  status: Game["status"];
  rounds: number;
  adultMode: boolean;
  options: Game["options"];
  round: number;
  order: string[];
  players: PlayerView[];
  turn: TurnView | null;
  challenge: ChallengeView | null;
  lastChallenge: Game["lastChallenge"];
  lastDecree: Game["lastDecree"];
  turnSeq: number;
  lastMove: Game["lastMove"];
  turnTimer: boolean;
  colors: Record<string, Color>;
  usedCards: Game["usedCards"];
  lastEvent: Game["lastEvent"];
  ledger: Game["ledger"];
  createdAt: number;
  finishedAt: number | null;
  result: Game["result"];
  /** VI-4: every clock on a phone is drawn from this. */
  serverNow: number;
  /** The viewer, when they are a player: their own private choices and nobody else's. */
  you: { playerId: string; noAlcohol: boolean } | null;
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function playerView(player: PlayerState): PlayerView {
  return {
    id: player.id,
    position: player.position,
    score: player.score,
    automatic: player.automatic,
    stats: copy(player.stats),
  };
}

function eventView(turn: Turn, event: TurnEvent, viewerId: string | null, now: number): EventView {
  switch (event.kind) {
    case "TRUTH_OR_DARE": {
      const mine = viewerId !== null ? event.secret?.votes[viewerId] : undefined;
      return {
        kind: "TRUTH_OR_DARE",
        step: event.step,
        choice: event.choice,
        cardId: event.cardId,
        adult: event.adult,
        replaced: event.replaced,
        substitute: event.substitute,
        voters: [...event.voters],
        voted: [...event.voted],
        yourVote: typeof mine === "boolean" ? mine : null,
      };
    }
    case "DUEL": {
      const duelist = viewerId !== null && (viewerId === turn.playerId || viewerId === event.opponentId);
      // a question is shown when it opens, not during the "get ready"
      const visible = now >= event.openedAt ? event.index + 1 : event.index;
      return {
        kind: "DUEL",
        steal: event.steal,
        opponentId: event.opponentId,
        ready: [...event.ready],
        questionCount: event.questions.length,
        index: event.index,
        openedAt: event.openedAt,
        answered: { ...event.answered },
        last: event.last ? { ...event.last } : null,
        topic: event.topic ?? null,
        clock: event.clock ? { started: [...event.clock.started], tapped: [...event.clock.tapped] } : null,
        chug: event.chug
          ? { judges: [...event.chug.judges], voted: [...event.chug.voted], yourVote: (viewerId !== null ? event.secret.votes?.[viewerId] : undefined) ?? null }
          : null,
        questions: duelist ? event.questions.slice(0, visible).map((q) => ({ id: q.id })) : null,
      };
    }
    case "DUEL_PICK":
      return { kind: "DUEL_PICK", opponentId: event.opponentId, choices: [...event.choices] };
    case "SHOT":
      return { kind: "SHOT", candidates: [...event.candidates] };
    case "DUEL_CHOICE":
      return { kind: "DUEL_CHOICE", candidates: [...event.candidates] };
    case "ROULETTE":
      return { kind: "ROULETTE", wheel: event.wheel, openedAt: event.openedAt, startAngle: event.startAngle, speed: event.speed };
    case "CHOICE":
      return { kind: "CHOICE", cardId: event.cardId };
  }
}

function challengeView(challenge: Challenge, viewerId: string | null, now: number): ChallengeView {
  const base: ChallengeViewBase = {
    round: challenge.round,
    id: challenge.id,
    category: challenge.category,
    promptId: challenge.promptId,
    participants: [...challenge.participants],
    format: challenge.format,
    sides: challenge.sides ? { BLUE: [...challenge.sides.BLUE], RED: [...challenge.sides.RED] } : null,
    deadline: challenge.deadline,
  };
  switch (challenge.mechanic) {
    case "WRITE_VOTE": {
      const mineText = viewerId !== null ? challenge.secret.texts[viewerId] : undefined;
      const mineEntry = viewerId !== null ? Object.keys(challenge.secret.authors).find((id) => challenge.secret.authors[id] === viewerId) : undefined;
      const mineVote = viewerId !== null ? challenge.secret.votes[viewerId] : undefined;
      return {
        ...base,
        mechanic: "WRITE_VOTE",
        input: challenge.input,
        step: challenge.step,
        // a surprise: what the selfie is for shows only once it is in (a pose has to say what to pose)
        ...(challenge.step === "SELFIE" && challenge.input !== "POSE" ? { promptId: null } : {}),
        selfies: [...challenge.selfies],
        yourSubjectId: (viewerId !== null ? challenge.subjects[viewerId] : undefined) ?? null,
        submitted: [...challenge.submitted],
        entries: challenge.entries.map((e) => ({ entryId: e.entryId, text: e.text, hidden: e.hidden, ...(e.subjectId ? { subjectId: e.subjectId } : {}) })),
        voted: [...challenge.voted],
        yourText: typeof mineText === "string" ? mineText : null,
        yourEntryId: mineEntry !== undefined ? Number(mineEntry) : null,
        yourVote: typeof mineVote === "number" ? mineVote : null,
      };
    }
    case "MATCH_PICK":
    case "LONELY_NUMBER":
    case "SAFE_RISKY": {
      const mine = viewerId !== null ? challenge.secret.picks[viewerId] : undefined;
      return {
        ...base,
        mechanic: challenge.mechanic,
        options: challenge.options,
        optionPlayers: challenge.optionPlayers ? [...challenge.optionPlayers] : null,
        picked: [...challenge.picked],
        yourPick: typeof mine === "number" ? mine : null,
      };
    }
    case "TIMED_TAP":
      return { ...base, mechanic: "TIMED_TAP", openedAt: challenge.openedAt, targetMs: challenge.targetMs, started: [...challenge.started], tapped: [...challenge.tapped] };
    case "QUIZ": {
      const visible = now >= challenge.openedAt ? challenge.index + 1 : challenge.index;
      return {
        ...base,
        mechanic: "QUIZ",
        questionCount: challenge.questions.length,
        index: challenge.index,
        openedAt: challenge.openedAt,
        answered: { ...challenge.answered },
        questions: challenge.questions
          .slice(0, visible)
          .map((q) => (q.kind === "CHOICE" ? { kind: "CHOICE", id: q.id } : { kind: "TRUE_FALSE", promptId: q.promptId })),
      };
    }
  }
}

/**
 * The Game as `viewerId` may see it at `now`. `viewerId` is null for
 * somebody who is in the room but not playing.
 */
export function projectGame(game: Game, viewerId: string | null, now: number): GameView {
  const viewer = viewerId !== null ? game.players.find((p) => p.id === viewerId) ?? null : null;
  const turn = game.turn;
  return {
    schema: game.schema,
    status: game.status,
    rounds: game.rounds,
    adultMode: game.adultMode,
    options: { ...game.options },
    round: game.round,
    order: [...game.order],
    players: game.players.map(playerView),
    turn: turn
      ? {
          seq: turn.seq,
          round: turn.round,
          playerId: turn.playerId,
          phase: turn.phase,
          deadline: turn.deadline,
          die: turn.die,
          stepsLeft: turn.stepsLeft,
          forksDecided: turn.forksDecided,
          event: turn.event ? eventView(turn, turn.event, viewer ? viewer.id : null, now) : null,
        }
      : null,
    challenge: game.challenge ? challengeView(game.challenge, viewer ? viewer.id : null, now) : null,
    lastChallenge: copy(game.lastChallenge),
    lastDecree: copy(game.lastDecree),
    turnSeq: game.turnSeq,
    lastMove: copy(game.lastMove),
    turnTimer: game.turnTimer,
    colors: { ...game.colors },
    usedCards: copy(game.usedCards),
    lastEvent: copy(game.lastEvent),
    ledger: copy(game.ledger),
    createdAt: game.createdAt,
    finishedAt: game.finishedAt,
    result: copy(game.result),
    serverNow: now,
    you: viewer ? { playerId: viewer.id, noAlcohol: viewer.private.noAlcohol === true } : null,
  };
}
