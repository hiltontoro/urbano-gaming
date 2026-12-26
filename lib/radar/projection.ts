/**
 * What one player may know about their match, and what the code alone shows
 * before joining. This is the only place a room leaves the server, so every
 * field is picked by name: nothing is spread and nothing is copied wholesale.
 *
 * The rule it exists for: while a match is being played, the other player's
 * figures are not in the view. What shows of them is what was found by
 * shooting: hits, and the cells of a figure once all of it has been hit.
 */

import { otherSide } from "./rules";
import type {
  RadarEndReason,
  RadarForm,
  RadarMatch,
  RadarMatchStatus,
  RadarPreview,
  RadarRoomStatus,
  RadarShot,
  RadarSide,
  RadarSnapshot,
} from "./types";

export interface RadarPreviewView {
  challenger: string;
  open: boolean;
}

export function projectPreview(preview: RadarPreview): RadarPreviewView {
  return { challenger: preview.challenger, open: preview.open };
}

export interface RadarPlayerView {
  side: RadarSide;
  displayName: string;
  /** Has hidden their figures for the current match. */
  ready: boolean;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface RadarMatchView {
  number: number;
  status: RadarMatchStatus;
  yourForms: RadarForm[] | null;
  /** The rival's figures: only once the match is over. */
  rivalForms: RadarForm[] | null;
  turn: RadarSide | null;
  turnOpensAt: number | null;
  turnClosesAt: number | null;
  missed: Record<RadarSide, number>;
  shots: RadarShot[];
  /** Figures completely found, by who found them. */
  found: Record<RadarSide, RadarForm[]>;
  winner: RadarSide | null;
  endReason: RadarEndReason | null;
}

export interface RadarView {
  serverNow: number;
  code: string;
  status: RadarRoomStatus;
  you: RadarSide;
  players: RadarPlayerView[];
  match: RadarMatchView | null;
}

const copyForm = (form: RadarForm): RadarForm => ({
  formId: form.formId,
  cells: form.cells.map((c) => ({ row: c.row, col: c.col })),
});

function foundBy(match: RadarMatch, side: RadarSide): RadarForm[] {
  const hits = new Set(
    match.shots.filter((s) => s.side === side && s.result !== "MISS").map((s) => `${s.row},${s.col}`)
  );
  return (match.forms[otherSide(side)] ?? [])
    .filter((form) => form.cells.every((c) => hits.has(`${c.row},${c.col}`)))
    .map(copyForm);
}

function matchView(match: RadarMatch, you: RadarSide): RadarMatchView {
  const over = match.status === "FINISHED" || match.status === "VOIDED";
  const own = match.forms[you];
  const rival = match.forms[otherSide(you)];
  return {
    number: match.number,
    status: match.status,
    yourForms: own ? own.map(copyForm) : null,
    rivalForms: over && rival ? rival.map(copyForm) : null,
    turn: match.turn,
    turnOpensAt: match.turnOpensAt,
    turnClosesAt: match.turnClosesAt,
    missed: { HOME: match.missed.HOME, AWAY: match.missed.AWAY },
    shots: match.shots.map((s) => ({ side: s.side, row: s.row, col: s.col, result: s.result })),
    found: { HOME: foundBy(match, "HOME"), AWAY: foundBy(match, "AWAY") },
    winner: match.winner,
    endReason: match.endReason,
  };
}

export function projectRadar(snapshot: RadarSnapshot, you: RadarSide): RadarView {
  const { room, now } = snapshot;
  return {
    serverNow: now,
    code: room.code,
    status: room.status,
    you,
    players: room.players.map((p) => ({
      side: p.side,
      displayName: p.displayName,
      ready: !!room.match?.forms[p.side],
      rematchRequested: p.rematchRequested,
      seriesWins: p.seriesWins,
    })),
    match: room.match ? matchView(room.match, you) : null,
  };
}
