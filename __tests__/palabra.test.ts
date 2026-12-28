import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { dayAt, dayNumber, endOfDay, FIRST_DAY, previousDay } from "../lib/palabra/day";
import { InMemoryPalabraRepository } from "../lib/palabra/db/inMemoryRepository";
import { markGuess, statsFor } from "../lib/palabra/game";
import { PalabraService } from "../lib/palabra/service";
import { PalabraError, type DailyPlay } from "../lib/palabra/types";
import { ANSWERS, isAllowed, plain } from "../lib/palabra/words";

/** URBANO Palabra: the word lists, the marking of a try, the days and streaks, and the server that keeps them. */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const ALLOWED: string[] = JSON.parse(read("lib/palabra/allowed.json"));
const builder = createRequire(import.meta.url)("../scripts/buildPalabraWords.cjs");
const hunspell = createRequire(import.meta.url)("../scripts/palabra/hunspell.cjs");

/** Noon in Honduras on a given day. */
const at = (day: string) => new Date(`${day}T18:00:00Z`);
const TODAY = "2027-01-10";

/** Five accepted words that are not `answer`. */
const wrong = (answer: string) => ["fuego", "playa", "nieve", "queso", "tigre", "barco", "libro"].filter((w) => w !== plain(answer));

describe("the word lists", () => {
  it("has a pool of five-letter words for well over a year, each accepted as a try and each once", () => {
    expect(ANSWERS.length).toBeGreaterThan(550);
    for (const word of ANSWERS) {
      expect(plain(word), word).toMatch(/^[a-zñ]{5}$/);
      expect(isAllowed(plain(word)), word).toBe(true);
    }
    expect(new Set(ANSWERS.map(plain)).size).toBe(ANSWERS.length);
  });

  it("accepts every five-letter word of the dictionary, without accents, with ñ as its own letter", () => {
    expect(ALLOWED.length).toBeGreaterThan(8000);
    for (const word of ["ameno", "chavo", "estar", "elfos", "domos", "guiro"]) expect(isAllowed(word), word).toBe(true);
    expect(ALLOWED.every((word) => /^[a-zñ]{5}$/.test(word))).toBe(true);
    expect([...new Set(ALLOWED)].sort()).toEqual(ALLOWED);
    for (const word of ["arbol", "niños", "tengo", "tenes", "canta", "casas", "meses", "jugue", "limon"]) expect(isAllowed(word), word).toBe(true);
    for (const word of ["xxxxx", "perrp", "árbol", "perros"]) expect(isAllowed(word), word).toBe(false);
  });

  it("reads the dictionary's suffix and prefix rules, one on top of the other, and leaves names out", () => {
    const rules = ["SFX A Y 1", "SFX A r s/B ar", "SFX B Y 1", "SFX B 0 te .", "PFX P Y 1", "PFX P 0 re [^r]"].join("\n");
    const entries = ["2", "cantar/AP", "Juana/AP"].join("\n");
    expect([...hunspell.expand(rules, entries)].sort()).toEqual(["cantar", "cantas", "cantaste", "recantar", "recantas"]);
  });

  it("keeps words that could hurt out of the word of the day, while still accepting them as a try", () => {
    for (const word of ["gordo", "negro", "calvo"]) {
      expect(ANSWERS.map(plain), word).not.toContain(word);
      expect(isAllowed(word), word).toBe(true);
    }
  });

  it("is built the same way the builder inflects", () => {
    expect(builder.plain("Árbol")).toBe("arbol");
    expect(builder.plain("ñandú")).toBe("ñandu");
    expect(builder.plural("pez")).toBe("peces");
    expect(builder.plural("limón")).toBe("limones");
    expect(builder.conjugate("tener").voseo).toContain("tenés");
    expect(builder.conjugate("cantar").voseo).toContain("cantá");
  });
});

describe("marking a try", () => {
  const marks = (answer: string, guess: string) => markGuess(answer, guess).map((m) => ({ hit: "H", near: "n", miss: "." })[m]).join("");

  it("marks letters in their place, in another place, or absent", () => {
    expect(marks("perro", "perro")).toBe("HHHHH");
    expect(marks("perro", "plano")).toBe("H...H");
    expect(marks("fuego", "guapo")).toBe("nH..H");
  });

  it("marks a repeated letter only as often as the word has it, the right places first", () => {
    expect(marks("perro", "rrrrr")).toBe("..HH."); // two r, both found in their places
    expect(marks("perro", "arroz")).toBe(".nHn.");
    expect(marks("casas", "sssaa")).toBe("n.HHn"); // one spare s and one spare a, each marked once
    expect(marks("gallo", "lalal")).toBe("nHH..");
  });
});

describe("the day", () => {
  it("turns over at midnight in Honduras", () => {
    expect(dayAt(new Date("2027-01-10T05:59:59Z"))).toBe("2027-01-09");
    expect(dayAt(new Date("2027-01-10T06:00:00Z"))).toBe("2027-01-10");
    expect(endOfDay("2027-01-10").toISOString()).toBe("2027-01-11T06:00:00.000Z");
    expect(previousDay("2027-01-01")).toBe("2026-12-31");
  });

  it("numbers the words from the first day", () => {
    expect(dayNumber(FIRST_DAY)).toBe(1);
    expect(dayNumber(TODAY)).toBe(14);
  });
});

describe("streaks and totals", () => {
  const won = (day: string, tries = 3): DailyPlay => ({ day, guesses: Array(tries).fill("aaaaa"), solved: true });
  const lost = (day: string): DailyPlay => ({ day, guesses: Array(6).fill("aaaaa"), solved: false });

  it("counts finished games, wins by number of tries, and the best run", () => {
    const stats = statsFor([won("2027-01-01", 1), won("2027-01-02"), won("2027-01-03"), lost("2027-01-04"), won("2027-01-09", 6), { day: TODAY, guesses: ["aaaaa"], solved: false }], TODAY);
    expect(stats).toEqual({ played: 5, won: 4, streak: 1, best: 3, distribution: [1, 0, 2, 0, 0, 1] });
  });

  it("keeps the run while today's word is still open, and breaks it on a miss or a day away", () => {
    const run = [won("2027-01-08"), won("2027-01-09")];
    expect(statsFor(run, TODAY).streak).toBe(2); // not played yet today
    expect(statsFor([...run, won(TODAY)], TODAY).streak).toBe(3);
    expect(statsFor([...run, lost(TODAY)], TODAY).streak).toBe(0);
    expect(statsFor(run, "2027-01-11").streak).toBe(0); // the 10th went by
    expect(statsFor([], TODAY)).toEqual({ played: 0, won: 0, streak: 0, best: 0, distribution: [0, 0, 0, 0, 0, 0] });
  });
});

describe("the game on the server", () => {
  let repo: InMemoryPalabraRepository;
  let now: Date;
  let picked: number;
  let service: PalabraService;

  beforeEach(() => {
    repo = new InMemoryPalabraRepository();
    now = at(TODAY);
    picked = 0;
    service = new PalabraService(repo, { now: () => now, pick: () => picked });
  });

  const answerOf = async (day = TODAY) => (await repo.wordFor(day))!;
  const code = async (promise: Promise<unknown>) => promise.then(() => "ok", (err) => (err instanceof PalabraError ? err.code : "other"));

  it("chooses the day's word once and gives everybody the same one, without showing it", async () => {
    const mine = await service.view("ana");
    picked = 7;
    const theirs = await service.view("beto");
    expect(await answerOf()).toBe(ANSWERS[0]);
    expect([mine.number, theirs.number, mine.status, mine.rows]).toEqual([14, 14, "playing", []]);
    expect(mine).not.toHaveProperty("answer");
    expect(JSON.stringify(mine)).not.toContain(plain(ANSWERS[0]));
    expect(mine.nextAt).toBe("2027-01-11T06:00:00.000Z");
  });

  it("does not repeat a word while there are unused ones", async () => {
    await service.view("ana");
    now = at("2027-01-11");
    await service.view("ana");
    expect(await answerOf("2027-01-11")).toBe(ANSWERS[1]);
  });

  it("marks a try and remembers it for that member only", async () => {
    await service.view("ana");
    const answer = plain(await answerOf());
    const [first] = wrong(answer);
    const after = await service.guess("ana", { word: `  ${first.toUpperCase()} `, day: TODAY });
    expect(after.rows).toEqual([{ word: first, marks: markGuess(answer, first) }]);
    expect(after.status).toBe("playing");
    expect(after).not.toHaveProperty("answer");
    expect((await service.view("beto")).rows).toEqual([]);
  });

  it("refuses what is not a word, a repeat, and a try typed for yesterday, spending nothing", async () => {
    await service.view("ana");
    const [first] = wrong(await answerOf());
    await service.guess("ana", { word: first, day: TODAY });
    expect(await code(service.guess("ana", { word: "xxxxx", day: TODAY }))).toBe("NOT_A_WORD");
    expect(await code(service.guess("ana", { word: "casa", day: TODAY }))).toBe("NOT_A_WORD");
    expect(await code(service.guess("ana", { word: first, day: TODAY }))).toBe("ALREADY_TRIED");
    expect(await code(service.guess("ana", { word: first, day: "2027-01-09" }))).toBe("DAY_CHANGED");
    expect((await service.view("ana")).rows).toHaveLength(1);
  });

  it("wins with the word, shows it, and counts the day", async () => {
    await service.view("ana");
    const word = await answerOf();
    const won = await service.guess("ana", { word: word, day: TODAY }); // with its accent, if it has one
    expect([won.status, won.answer, won.rows[0].marks.every((m) => m === "hit")]).toEqual(["won", word, true]);
    expect(won.stats).toMatchObject({ played: 1, won: 1, streak: 1, best: 1 });
    expect(await code(service.guess("ana", { word: wrong(word)[0], day: TODAY }))).toBe("FINISHED");
  });

  it("is lost after six tries, shows the word, and never takes a seventh", async () => {
    await service.view("ana");
    const word = await answerOf();
    let view = await service.view("ana");
    for (const guess of wrong(word).slice(0, 6)) view = await service.guess("ana", { word: guess, day: TODAY });
    expect([view.status, view.answer, view.rows.length]).toEqual(["lost", word, 6]);
    expect(view.stats).toMatchObject({ played: 1, won: 0, streak: 0 });
    expect(await code(service.guess("ana", { word: word, day: TODAY }))).toBe("FINISHED");
  });

  it("spends one try when the same word arrives twice at once", async () => {
    await service.view("ana");
    const [first] = wrong(await answerOf());
    const results = await Promise.all([code(service.guess("ana", { word: first, day: TODAY })), code(service.guess("ana", { word: first, day: TODAY }))]);
    expect(results.sort()).toEqual(["ALREADY_TRIED", "ok"]);
    expect((await service.view("ana")).rows).toHaveLength(1);
  });
});

// --- the route ----------------------------------------------------------------------------------------------------------------

const shared = vi.hoisted(() => ({ repo: null as any }));
vi.mock("@/lib/palabra/db/supabaseRepository", () => ({ SupabasePalabraRepository: class { constructor() { return shared.repo; } } }));
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const { NextResponse } = await import("next/server");
  return {
    getSupabaseCredentials: () => ({ url: "http://supabase.test", serviceKey: "test" }),
    requireGamingMember: async (request: Request) => {
      const member = /^Bearer (ana|beto)$/.exec(request.headers.get("authorization") || "")?.[1];
      return member ? { gamingMemberId: member } : { errorResponse: NextResponse.json({ error: "no" }, { status: 401 }) };
    },
  };
});

describe("/api/gaming/palabra", () => {
  const url = "http://gaming.test/api/gaming/palabra";
  const as = (member: string | null) => (member ? { Authorization: `Bearer ${member}` } : undefined);
  const get = async (member: string | null) => (await (await import("../app/api/gaming/palabra/route")).GET(new Request(url, { headers: as(member) })))!;
  const post = async (member: string | null, body: unknown) =>
    (await (await import("../app/api/gaming/palabra/route")).POST(new Request(url, { method: "POST", headers: as(member), body: typeof body === "string" ? body : JSON.stringify(body) })))!;

  beforeEach(() => {
    shared.repo = new InMemoryPalabraRepository();
  });

  it("serves nobody without an account, and never lets a cache keep an answer", async () => {
    for (const response of [await get(null), await post(null, { word: "perro", day: dayAt(new Date()) })]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(await shared.repo.usedWords()).toEqual([]);
  });

  it("answers the signed-in member's own game, whoever the request names", async () => {
    const first = await get("ana");
    expect(first.headers.get("cache-control")).toBe("no-store");
    const view = await first.json();
    const guess = wrong(await shared.repo.wordFor(view.day))[0];
    const posted = await post("ana", { word: guess, day: view.day, gamingMemberId: "beto" });
    expect(posted.status).toBe(200);
    expect((await posted.json()).rows.map((r: { word: string }) => r.word)).toEqual([guess]);
    expect((await (await get("beto")).json()).rows).toEqual([]);
  });

  it("says why a try was refused", async () => {
    const view = await (await get("ana")).json();
    const notAWord = await post("ana", { word: "xxxxx", day: view.day });
    expect([notAWord.status, (await notAWord.json()).code]).toEqual([422, "NOT_A_WORD"]);
    const old = await post("ana", { word: "perro", day: "2020-01-01" });
    expect([old.status, (await old.json()).code]).toEqual([409, "DAY_CHANGED"]);
    for (const body of ["not json", {}, { word: 5, day: view.day }, { word: "a".repeat(40), day: view.day }]) {
      expect((await post("ana", body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("the migration that stores the word of the day", () => {
  const sql = read("supabase/migrations/20261228140000_daily_word.sql").replace(/^\s*--.*$/gm, "");

  it("closes both tables and the function to every client role, and only adds things", () => {
    expect(sql).toContain("alter table public.daily_words enable row level security;");
    expect(sql).toContain("alter table public.daily_word_plays enable row level security;");
    expect(sql).toContain("revoke all on table public.daily_words, public.daily_word_plays from public, anon, authenticated;");
    expect(sql).toContain("revoke execute on function public.add_daily_word_guess(uuid, date, text, boolean) from public, anon, authenticated;");
    expect(sql).toContain("grant execute on function public.add_daily_word_guess(uuid, date, text, boolean) to service_role;");
    expect(sql).not.toMatch(/\b(drop|alter table public\.(?!daily_word)|delete from|truncate)\b/i);
  });

  it("is what the repository calls", () => {
    const repository = read("lib/palabra/db/supabaseRepository.ts");
    expect(repository).toContain('rpc("add_daily_word_guess"');
    for (const name of ["p_gaming_member_id", "p_day", "p_guess", "p_solved"]) {
      expect(repository).toContain(name);
      expect(sql).toContain(name);
    }
  });
});
