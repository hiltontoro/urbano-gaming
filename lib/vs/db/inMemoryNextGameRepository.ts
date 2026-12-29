import type { NextGameOffer, VsSide } from "../types";
import type { NextGameRepository } from "./nextGameRepository";

export class InMemoryNextGameRepository implements NextGameRepository {
  private offers = new Map<string, NextGameOffer>();

  constructor(private readonly now: () => number = Date.now) {}

  async put(offer: Omit<NextGameOffer, "status" | "createdAt">): Promise<void> {
    this.offers.set(offer.fromCode, { ...offer, status: "PENDING", createdAt: this.now() });
  }

  async find(fromCode: string): Promise<NextGameOffer | null> {
    const found = this.offers.get(fromCode);
    return found ? { ...found } : null;
  }

  async answer(input: { fromCode: string; answerer: VsSide; toCode: string; accept: boolean }): Promise<boolean> {
    const offer = this.offers.get(input.fromCode);
    if (!offer || offer.status !== "PENDING" || offer.fromSide === input.answerer || offer.toCode !== input.toCode) return false;
    offer.status = input.accept ? "ACCEPTED" : "DECLINED";
    return true;
  }
}
