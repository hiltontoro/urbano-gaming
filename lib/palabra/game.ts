import { MAX_GUESSES, type DailyPlay, type Mark, type Stats } from "./types";
import { previousDay } from "./day";

/** Both words plain. A letter is marked at most as many times as the word has it, places that match going first. */
export function markGuess(answer: string, guess: string): Mark[] {
  const marks: Mark[] = Array.from(guess, (letter, i) => (answer[i] === letter ? "hit" : "miss"));
  const left = new Map<string, number>();
  Array.from(answer).forEach((letter, i) => {
    if (marks[i] !== "hit") left.set(letter, (left.get(letter) ?? 0) + 1);
  });
  Array.from(guess).forEach((letter, i) => {
    const spare = left.get(letter) ?? 0;
    if (marks[i] === "miss" && spare > 0) {
      marks[i] = "near";
      left.set(letter, spare - 1);
    }
  });
  return marks;
}

export const isOver = (play: DailyPlay | null) => !!play && (play.solved || play.guesses.length >= MAX_GUESSES);

export function statsFor(plays: DailyPlay[], today: string): Stats {
  const finished = plays.filter(isOver);
  const solved = new Map(finished.filter((play) => play.solved).map((play) => [play.day, play.guesses.length]));
  const distribution = Array.from({ length: MAX_GUESSES }, () => 0);
  for (const tries of solved.values()) distribution[tries - 1] += 1;

  // The current run ends today; while today's game is still open it ends yesterday.
  let day = solved.has(today) || finished.some((play) => play.day === today) ? today : previousDay(today);
  let streak = 0;
  while (solved.has(day)) {
    streak += 1;
    day = previousDay(day);
  }

  let best = 0;
  for (const start of solved.keys()) {
    if (solved.has(previousDay(start))) continue;
    let length = 0;
    // walk the run forwards from its first day
    for (let cursor = start; solved.has(cursor); cursor = nextDay(cursor)) length += 1;
    best = Math.max(best, length);
  }

  return { played: finished.length, won: solved.size, streak, best, distribution };
}

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
