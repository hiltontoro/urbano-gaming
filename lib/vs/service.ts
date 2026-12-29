import type { NextGameRepository } from "./db/nextGameRepository";
import { NEXT_GAMES, NextGameError, type NextGame, type NextGameOffer, type NextGameView, type VsSeat } from "./types";

/** The room codes' own alphabet: no I, L, O, 0 or 1. */
const ROOM_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
/** A proposal older than this is forgotten. */
const FRESH_MS = 2 * 60 * 60 * 1000;

export class NextGameService {
  private readonly repo: NextGameRepository;
  private readonly now: () => number;

  constructor(deps: { repo: NextGameRepository; now?: () => number }) {
    this.repo = deps.repo;
    this.now = deps.now ?? Date.now;
  }

  async read(seat: VsSeat): Promise<NextGameView> {
    const offer = await this.current(seat);
    return {
      rivalName: seat.rivalName,
      offer: offer
        ? { game: offer.toGame, code: offer.toCode, mine: offer.fromSide === seat.side, status: offer.status }
        : null,
    };
  }

  /** The last proposal wins: whoever proposes later is shown to the other one. */
  async propose(seat: VsSeat, input: { toGame: unknown; toCode: unknown }): Promise<NextGameView> {
    if (!NEXT_GAMES.includes(input.toGame as NextGame)) throw new NextGameError("INVALID_GAME");
    const toCode = input.toCode;
    if (typeof toCode !== "string" || !ROOM_CODE.test(toCode) || toCode === seat.code) {
      throw new NextGameError("INVALID_CODE");
    }
    if (!seat.finished || seat.matchNumber === null) throw new NextGameError("NOT_FINISHED");
    await this.repo.put({
      fromCode: seat.code,
      fromMatchNumber: seat.matchNumber,
      fromSide: seat.side,
      toGame: input.toGame as NextGame,
      toCode,
    });
    return this.read(seat);
  }

  async answer(seat: VsSeat, input: { toCode: unknown; accept: unknown }): Promise<NextGameView> {
    if (typeof input.toCode !== "string" || !ROOM_CODE.test(input.toCode)) throw new NextGameError("INVALID_CODE");
    if (typeof input.accept !== "boolean") throw new NextGameError("INVALID_ANSWER");
    const offer = await this.current(seat);
    const answered =
      !!offer &&
      (await this.repo.answer({ fromCode: seat.code, answerer: seat.side, toCode: input.toCode, accept: input.accept }));
    if (!answered) throw new NextGameError("NO_OFFER");
    return this.read(seat);
  }

  /** The room's proposal, only while it still belongs to the match on screen. */
  private async current(seat: VsSeat): Promise<NextGameOffer | null> {
    if (!seat.finished || seat.matchNumber === null) return null;
    const offer = await this.repo.find(seat.code);
    if (!offer || offer.fromMatchNumber !== seat.matchNumber || this.now() - offer.createdAt > FRESH_MS) return null;
    return offer;
  }
}
