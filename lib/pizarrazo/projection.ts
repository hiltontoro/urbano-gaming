import { tick } from "./match";
import { findWord, type Word } from "./words";
import { GRACE_MS, type PizarrazoMatch, type PizarrazoStatus, type TurnPhase } from "./types";

/**
 * Role-aware read model: the only shape a phone ever receives. The word being
 * drawn goes to the drawer's phone and to nobody else; words already guessed
 * are no secret.
 */

export interface PizarrazoView {
  game: "PIZARRAZO";
  id: string;
  status: PizarrazoStatus;
  you: { memberId: string; playing: boolean; teamIndex: number | null };
  players: Array<{ id: string; displayName: string; teamIndex: number }>;
  teamCount: number;
  turnSeconds: number;
  turnsPerTeam: number;
  /** Includes the words of the turn being played. */
  scores: number[];
  turn: {
    seq: number;
    teamIndex: number;
    drawerId: string;
    isYou: boolean;
    phase: TurnPhase;
    msLeft: number;
    /** Whether a word guessed as the time ran out can still be counted. */
    late: boolean;
    word: Word | null;
    guessed: Word[];
  };
  winners: number[];
}

export function projectPizarrazo(stored: PizarrazoMatch, viewerId: string, now: number): PizarrazoView {
  const match = tick(stored, now);
  const you = match.players.find((p) => p.memberId === viewerId) ?? null;
  const turn = match.turn;
  const playing = match.status === "PLAYING";
  const isYou = playing && turn.drawerId === viewerId;
  const left = turn.endsAt === null ? match.turnSeconds * 1000 : Math.max(0, turn.endsAt - now);
  const scores = match.scores.slice();
  if (playing) scores[turn.teamIndex] += turn.guessedIds.length;

  return {
    game: "PIZARRAZO",
    id: match.id,
    status: match.status,
    you: { memberId: viewerId, playing: you !== null, teamIndex: you ? you.teamIndex : null },
    players: match.players.map((p) => ({ id: p.memberId, displayName: p.displayName, teamIndex: p.teamIndex })),
    teamCount: match.teamCount,
    turnSeconds: match.turnSeconds,
    turnsPerTeam: match.turnsPerTeam,
    scores,
    turn: {
      seq: turn.seq,
      teamIndex: turn.teamIndex,
      drawerId: turn.drawerId,
      isYou,
      phase: turn.phase,
      msLeft: left,
      late: playing && turn.phase === "REVIEW" && turn.wordId !== null && now <= turn.endsAt! + GRACE_MS,
      word: isYou && turn.wordId ? findWord(turn.wordId) : null,
      guessed: turn.guessedIds.map(findWord),
    },
    winners: match.winners,
  };
}
