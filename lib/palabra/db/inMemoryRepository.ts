import { MAX_GUESSES, type DailyPlay } from "../types";
import type { PalabraRepository } from "./repository";

const copy = (play: DailyPlay): DailyPlay => ({ ...play, guesses: [...play.guesses] });

export class InMemoryPalabraRepository implements PalabraRepository {
  private words = new Map<string, string>();
  private byMember = new Map<string, Map<string, DailyPlay>>();

  async wordFor(day: string) {
    return this.words.get(day) ?? null;
  }
  async usedWords() {
    return [...this.words.values()];
  }
  async keepWord(day: string, word: string) {
    if (!this.words.has(day)) this.words.set(day, word);
    return this.words.get(day)!;
  }
  async play(gamingMemberId: string, day: string) {
    const play = this.byMember.get(gamingMemberId)?.get(day);
    return play ? copy(play) : null;
  }
  async addGuess(gamingMemberId: string, day: string, guess: string, solved: boolean) {
    const plays = this.byMember.get(gamingMemberId) ?? new Map<string, DailyPlay>();
    this.byMember.set(gamingMemberId, plays);
    const play = plays.get(day) ?? { day, guesses: [], solved: false };
    if (play.solved || play.guesses.length >= MAX_GUESSES || play.guesses.includes(guess)) return null;
    const next = { day, guesses: [...play.guesses, guess], solved };
    plays.set(day, next);
    return copy(next);
  }
  async plays(gamingMemberId: string) {
    return [...(this.byMember.get(gamingMemberId)?.values() ?? [])].map(copy);
  }
}
