import { isDone, roundOver, totalOf } from "./match";
import {
  hasKey,
  MOVES_PER_ROUND,
  ROUNDS,
  type EndReason,
  type Move,
  type SumazoMatch,
  type SumazoStatus,
} from "./types";

/**
 * Viewer-aware read model (SZ-9): the only shape a phone ever receives. While a
 * round is on, a phone is sent the board and its own moves, and of the others
 * only who has finished: nobody's points but its own. The round's points appear
 * once it is over.
 *
 * Times travel as "in how many milliseconds", never as dates, so a phone with
 * the wrong clock still counts down correctly.
 */

export interface SumazoView {
  game: "SUMAZO";
  id: string;
  status: SumazoStatus;
  you: { memberId: string; playing: boolean };
  /** How many rounds a whole match has. */
  rounds: number;
  round: {
    number: number;
    over: boolean;
    startsInMs: number;
    endsInMs: number;
    movesAllowed: number;
    /** Who has nothing more to do on their board. */
    doneIds: string[];
    /** Only to someone who is playing, and only while the round is on. */
    board: { cells: number[]; incoming: number[][]; moves: Move[] } | null;
  } | null;
  players: Array<{
    id: string;
    displayName: string;
    /** Closed rounds, plus the one on screen once it is over. */
    total: number;
    /** The points of the round on screen, once it is over. */
    roundScore: number | null;
  }>;
  winnerIds: string[];
  /** Everybody ended level: the screen says only «¡Empate!» (SZ-11). */
  tie: boolean;
  endReason: EndReason | null;
}

export function projectSumazo(match: SumazoMatch, viewerId: string, now: number): SumazoView {
  const playing = match.players.some((p) => p.memberId === viewerId);
  const round = match.status === "PLAYING" ? match.round : null;
  const over = !!round && roundOver(match, now);
  const finished = match.status === "FINISHED";
  const playedBy = (id: string) => (round && hasKey(round.played, id) ? round.played[id] : undefined);
  return {
    game: "SUMAZO",
    id: match.id,
    status: match.status,
    you: { memberId: viewerId, playing },
    rounds: ROUNDS,
    round: round
      ? {
          number: round.number,
          over,
          startsInMs: round.startsAt - now,
          endsInMs: round.endsAt - now,
          movesAllowed: MOVES_PER_ROUND,
          doneIds: match.players.map((p) => p.memberId).filter((id) => isDone(playedBy(id))),
          board:
            playing && !over
              ? { cells: round.cells, incoming: round.incoming, moves: playedBy(viewerId)?.moves ?? [] }
              : null,
        }
      : null,
    players: match.players.map((p) => {
      const roundScore = over ? playedBy(p.memberId)?.score ?? 0 : null;
      return { id: p.memberId, displayName: p.displayName, total: totalOf(p.scores) + (roundScore ?? 0), roundScore };
    }),
    winnerIds: finished ? match.winnerIds : [],
    tie: finished && match.winnerIds.length === match.players.length,
    endReason: match.endReason,
  };
}
