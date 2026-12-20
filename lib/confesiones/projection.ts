import { tick } from "./match";
import { findPhrase, type Phrase } from "./phrases";
import { hasKey, PENALTY_WORD, PHRASES_PER_MATCH } from "./types";
import type {
  Answer,
  ConfesionesMatch,
  ConfesionesPhase,
  ConfesionesStatus,
  EndReason,
  PhraseResult,
  SpiceLevel,
} from "./types";

/**
 * Viewer-aware read model (CF-14): the only shape a phone ever receives. While
 * a phrase is open nobody's view holds anybody else's answer, only who has
 * already answered; a player's own answer is theirs alone to see.
 */

export interface ConfesionesView {
  game: "CONFESIONES";
  id: string;
  status: ConfesionesStatus;
  phase: ConfesionesPhase;
  you: {
    memberId: string;
    playing: boolean;
    out: boolean;
    /** Your own answer to the open phrase. Nobody else's is ever sent. */
    answered: Answer | null;
  };
  /** The word whose letters are given out (CF-6). */
  word: string;
  level: SpiceLevel;
  startLevel: SpiceLevel;
  /** The phrase on the table, or the one just revealed. */
  phrase: Phrase | null;
  phraseNumber: number;
  phraseTotal: number;
  /** How long is left to answer, by the server's clock; null when no phrase is open. */
  msLeft: number | null;
  /** Players still in who have answered the open phrase: only that they did. */
  answeredIds: string[];
  answererCount: number;
  players: Array<{ id: string; displayName: string; letters: number; out: boolean }>;
  last: PhraseResult | null;
  winnerIds: string[];
  /** Everybody ended with the same number of letters: the screen says only «¡Empate!» (CF-10). */
  tie: boolean;
  endReason: EndReason | null;
  /** The phrase most people confessed, and how many did (CF-10); null when nobody confessed anything. */
  topPhrase: { phrase: Phrase; count: number } | null;
}

export function projectConfesiones(stored: ConfesionesMatch, viewerId: string, now: number): ConfesionesView {
  const match = tick(stored, now);
  const you = match.players.find((p) => p.memberId === viewerId) ?? null;
  const open = match.status === "PLAYING" && match.phase === "ANSWER" ? match.open : null;
  const alive = match.players.filter((p) => p.outAtPhrase === null);
  const finished = match.status === "FINISHED";

  let top: { phraseId: string; count: number } | null = null;
  for (const entry of match.confessed) if (entry.count > 0 && (!top || entry.count > top.count)) top = entry;

  const shownId = open ? open.phraseId : match.last ? match.last.phraseId : null;
  return {
    game: "CONFESIONES",
    id: match.id,
    status: match.status,
    phase: match.phase,
    you: {
      memberId: viewerId,
      playing: you !== null,
      out: you !== null && you.outAtPhrase !== null,
      answered: open && hasKey(open.answers, viewerId) ? open.answers[viewerId] : null,
    },
    word: PENALTY_WORD,
    level: match.level,
    startLevel: match.startLevel,
    phrase: shownId ? findPhrase(shownId) : null,
    phraseNumber: open ? open.seq : match.last ? match.last.seq : 0,
    phraseTotal: PHRASES_PER_MATCH,
    msLeft: open ? Math.max(0, open.closesAt - now) : null,
    answeredIds: open ? alive.filter((p) => hasKey(open.answers, p.memberId)).map((p) => p.memberId) : [],
    answererCount: alive.length,
    players: match.players.map((p) => ({
      id: p.memberId,
      displayName: p.displayName,
      letters: p.letters,
      out: p.outAtPhrase !== null,
    })),
    last: match.last,
    winnerIds: finished ? match.winnerIds : [],
    tie: finished && match.winnerIds.length === match.players.length,
    endReason: match.endReason,
    topPhrase: finished && top ? { phrase: findPhrase(top.phraseId), count: top.count } : null,
  };
}
