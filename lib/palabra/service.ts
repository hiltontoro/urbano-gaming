import { randomInt } from "node:crypto";

import { dayAt, dayNumber, endOfDay } from "./day";
import type { PalabraRepository } from "./db/repository";
import { isOver, markGuess, statsFor } from "./game";
import { PalabraError, WORD_LENGTH, type PalabraView } from "./types";
import { ANSWERS, isAllowed, plain } from "./words";

export interface PalabraDeps {
  now?: () => Date;
  /** An index below `count`, at random: which word the day gets. */
  pick?: (count: number) => number;
}

export class PalabraService {
  private now: () => Date;
  private pick: (count: number) => number;

  constructor(private repo: PalabraRepository, deps: PalabraDeps = {}) {
    this.now = deps.now ?? (() => new Date());
    this.pick = deps.pick ?? ((count) => randomInt(count));
  }

  /** The day's word, chosen the first time anybody needs it, never one already used while unused ones are left. */
  private async wordOf(day: string): Promise<string> {
    const known = await this.repo.wordFor(day);
    if (known) return known;
    const used = new Set(await this.repo.usedWords());
    const fresh = ANSWERS.filter((word) => !used.has(word));
    const pool = fresh.length ? fresh : ANSWERS;
    return this.repo.keepWord(day, pool[this.pick(pool.length)]);
  }

  async view(gamingMemberId: string, day = dayAt(this.now())): Promise<PalabraView> {
    const word = await this.wordOf(day);
    const plays = await this.repo.plays(gamingMemberId);
    const play = plays.find((p) => p.day === day) ?? null;
    const over = isOver(play);
    const answer = plain(word);
    return {
      day,
      number: dayNumber(day),
      status: play?.solved ? "won" : over ? "lost" : "playing",
      rows: (play?.guesses ?? []).map((guess) => ({ word: guess, marks: markGuess(answer, guess) })),
      ...(over ? { answer: word } : {}),
      nextAt: endOfDay(day).toISOString(),
      stats: statsFor(plays, day),
    };
  }

  /** `day` is the day the page is showing: a try typed before midnight must not be spent on the next word. */
  async guess(gamingMemberId: string, input: { word: string; day: string }): Promise<PalabraView> {
    const day = dayAt(this.now());
    if (input.day !== day) throw new PalabraError("DAY_CHANGED");
    const guess = plain(input.word.trim());
    if (Array.from(guess).length !== WORD_LENGTH || !isAllowed(guess)) throw new PalabraError("NOT_A_WORD");

    const answer = plain(await this.wordOf(day));
    const added = await this.repo.addGuess(gamingMemberId, day, guess, guess === answer);
    if (!added) {
      const play = await this.repo.play(gamingMemberId, day);
      throw new PalabraError(isOver(play) ? "FINISHED" : "ALREADY_TRIED");
    }
    return this.view(gamingMemberId, day);
  }
}
