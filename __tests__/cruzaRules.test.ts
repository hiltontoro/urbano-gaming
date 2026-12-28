import { describe, expect, it } from "vitest";

import { buildPuzzle, loadSql, parseSource, seededRandom } from "../lib/cruza/puzzleFile";
import { checkPuzzle, layoutCrossword, normalizeAnswer } from "../lib/cruza/layout";
import { projectCruza } from "../lib/cruza/projection";
import {
  CRUZA_RULES,
  advanceRoom,
  bagOf,
  computeTurn,
  createRoomState,
  joinRoomState,
  newOpening,
  otherSide,
  play,
  solutionOf,
} from "../lib/cruza/rules";
import { CruzaError, type CruzaPuzzle, type CruzaSide } from "../lib/cruza/types";
import { placed } from "./helpers/cruzaRoomRepositoryContract";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";

const [puzzle] = samplePuzzles();
const first = () => 0;

function seated(starter: CruzaSide = "HOME", from: CruzaPuzzle = puzzle, random: () => number = first) {
  const state = createRoomState({ id: "room", code: "C1", turnSeconds: 60, displayName: "Ana", now: 0 });
  joinRoomState(state, "Luis", (name) => name.toLowerCase(), 0, newOpening(from, starter, random));
  return state;
}

/** Both hands together never hold more of a letter than the empty cells need. */
function handsFit(from: CruzaPuzzle, state: ReturnType<typeof seated>): boolean {
  const need = bagOf(solutionOf(from), (cell) => Boolean(state.match!.filled[String(cell)]), []);
  for (const letter of [...state.match!.racks.HOME, ...state.match!.racks.AWAY]) {
    const at = need.indexOf(letter);
    if (at < 0) return false;
    need.splice(at, 1);
  }
  return true;
}

describe("cruza turns", () => {
  it("deals each one up to five of the letters still missing", () => {
    expect(newOpening(puzzle, "HOME", first).racks).toEqual({ HOME: "JLOOO", AWAY: "SS" });
    for (let i = 0; i < 50; i++) {
      const state = seated("AWAY", puzzle, seededRandom(`deal ${i}`));
      expect(state.match!.racks.AWAY).toHaveLength(5);
      expect(state.match!.racks.HOME).toHaveLength(2);
      expect(handsFit(puzzle, state)).toBe(true);
    }
  });

  it("refuses letters it did not deal and cells that are not open", () => {
    const match = seated().match!;
    const refused = (letters: ReturnType<typeof placed>) => {
      expect(() => computeTurn(puzzle, match, "HOME", letters, first)).toThrow(CruzaError);
    };
    refused(placed([0, "S"])); // the S are the rival's
    refused(placed([3, "J"])); // no word there
    refused(placed([99, "J"]));
    refused(placed([5, "J"], [5, "O"])); // twice on one cell
    refused(placed([1, "J"], [5, "J"])); // one J only
    refused(placed([1, "O"], [2, "L"], [5, "J"], [9, "O"], [11, "O"], [10, "O"]));
    match.filled["5"] = "AWAY";
    refused(placed([5, "J"]));
  });

  it("plays whole games to the end, the hands always fitting the grid", () => {
    for (let game = 0; game < 40; game++) {
      const random = seededRandom(`game ${game}`);
      const solution = solutionOf(puzzle);
      const state = seated(game % 2 ? "AWAY" : "HOME", puzzle, random);
      let now = CRUZA_RULES.startDelayMs;
      for (let turn = 0; state.match!.status === "PLAYING"; turn++) {
        expect(turn).toBeLessThan(200);
        const match = state.match!;
        const side = match.turn!;
        // Places what it holds somewhere it may or may not belong.
        const open = [...solution.keys()].filter((cell) => !match.filled[String(cell)]);
        const letters = [...match.racks[side]].flatMap((letter) => {
          if (!open.length || random() < 0.3) return [];
          const right = open.findIndex((cell) => solution.get(cell) === letter);
          const at = right >= 0 && random() < 0.6 ? right : Math.floor(random() * open.length);
          return [{ cell: open.splice(at, 1)[0], letter }];
        });
        play(state, side, 1, match.turnNumber, computeTurn(puzzle, match, side, letters, random), now);
        now += 1_000;
        if (state.match!.status === "PLAYING") {
          expect(handsFit(puzzle, state)).toBe(true);
          expect(state.match!.racks[state.match!.turn!].length).toBeGreaterThan(0);
        }
      }
      const match = state.match!;
      expect(match.endReason).toBe("FILLED");
      expect(Object.keys(match.filled)).toHaveLength(solution.size);
      const { HOME, AWAY } = match.scores;
      expect(match.winner).toBe(HOME > AWAY ? "HOME" : AWAY > HOME ? "AWAY" : null);
    }
  });

  it("gives a finished match no more turns when time goes by", () => {
    const state = seated();
    advanceRoom(state, 60 * 60_000);
    const over = JSON.stringify(state.match);
    advanceRoom(state, 2 * 60 * 60_000);
    expect(JSON.stringify(state.match)).toBe(over);
    expect(state.match).toMatchObject({ endReason: "ABANDONED", winner: otherSide("HOME") });
  });
});

describe("what a player is shown", () => {
  it("never carries an unfound letter, an answer or the rival's hand", () => {
    const state = seated();
    const turn = computeTurn(puzzle, state.match!, "HOME", placed([5, "J"]), first);
    play(state, "HOME", 1, 1, turn, CRUZA_RULES.startDelayMs);
    const room = { ...state, players: state.players };
    const view = projectCruza({ now: 0, room, puzzle }, "AWAY");
    const match = view.match!;
    // Every field that leaves, by name: a new one has to be added here on purpose.
    expect(Object.keys(view).sort()).toEqual(["code", "match", "players", "serverNow", "status", "turnSeconds", "you"]);
    expect(Object.keys(match).sort()).toEqual(
      [
        "cells", "cols", "endReason", "hand", "last", "number", "rivalHand", "rows", "scores", "status", "title",
        "turn", "turnEndsAt", "turnNumber", "turnOpensAt", "winner", "words",
      ]
    );
    expect(match.hand).toBe("SS");
    expect(match.rivalHand).toBe(state.match!.racks.HOME.length);
    expect(match.cells.filter((c) => c.letter).map((c) => [c.cell, c.letter, c.by])).toEqual([[5, "J", "HOME"]]);
    expect(match.cells.map((c) => c.number)).toEqual([1, 2, null, null, 3, null, null]);
    expect(match.words.map((w) => [w.index, w.number, w.dir, w.cells.length, w.done])).toEqual([
      [0, 1, "H", 3, false],
      [2, 3, "H", 3, false],
      [1, 2, "V", 3, false],
    ]);
    const text = JSON.stringify(view);
    expect(text).not.toMatch(/answer|racks|puzzle|history|OJO|SOL|OSO/);
  });

  it("reveals every letter once the match is over", () => {
    const state = seated();
    advanceRoom(state, 60 * 60_000);
    const view = projectCruza({ now: 0, room: state, puzzle }, "HOME");
    expect(view.match!.cells.map((c) => c.letter).join("")).toBe("SOLJOSO");
  });
});

describe("crosswords", () => {
  const words = [
    ["Canción", "Suena en la radio"],
    ["Piano", "Tiene teclas"],
    ["Niño", "Juega en el parque"],
    ["Coro", "Cantan juntos"],
    ["Nota", "Do, re, mi…"],
    ["Ópera", "Teatro cantado"],
    ["Banda", "Toca en el desfile"],
    ["Arpa", "Cuerdas altas"],
    ["Ritmo", "Lo llevas con las palmas"],
    ["Bajo", "Voz grave"],
    ["Son", "Música cubana"],
    ["Disco", "Gira en la fiesta"],
  ];
  const source = { slug: "prueba", title: "Prueba", words: words as [string, string][] };

  it("reads answers in capitals without accents, the Ñ apart", () => {
    expect([normalizeAnswer(" canción "), normalizeAnswer("niño"), normalizeAnswer("pingüino")]).toEqual(["CANCION", "NIÑO", "PINGUINO"]);
  });

  it("lays out a sound crossword, the same every time", () => {
    const built = buildPuzzle(source);
    expect(checkPuzzle(built.puzzle)).toEqual([]);
    expect(built.puzzle.words.length + built.left.length).toBe(words.length);
    expect(built.puzzle.rows).toBeLessThanOrEqual(10);
    expect(built.puzzle.cols).toBeLessThanOrEqual(9);
    expect(buildPuzzle(source)).toEqual(built);
  });

  it("leaves out what cannot cross", () => {
    const layout = layoutCrossword([{ answer: "SOL", clue: "a" }, { answer: "PEZ", clue: "b" }], first, 20);
    expect(layout.words).toHaveLength(1);
    expect(layout.left).toHaveLength(1);
  });

  it("names what is wrong with a broken one", () => {
    const [good] = samplePuzzles();
    expect(checkPuzzle(good)).toEqual([]);
    const broken = (change: (p: CruzaPuzzle) => void) => {
      const copy = JSON.parse(JSON.stringify(good)) as CruzaPuzzle;
      change(copy);
      return checkPuzzle(copy).join("; ");
    };
    expect(broken((p) => (p.words[1].answer = "UJO"))).toContain("crossing letters differ");
    expect(broken((p) => (p.words[0].clue = "Es el sol"))).toContain("gives away SOL");
    expect(broken((p) => (p.words[2].col = 3))).toContain("outside the grid OSO");
    expect(
      broken((p) => {
        p.rows = 5;
        p.words[2] = { answer: "PEZ", clue: "Nada", row: 4, col: 0, dir: "H" };
      })
    ).toContain("some words are apart");
    // Two letters touching where no word is listed.
    expect(broken((p) => p.words.push({ answer: "AL", clue: "x", row: 1, col: 2, dir: "H" }))).toContain("stray word");
    expect(broken((p) => (p.cols = 10))).toContain("cols 10");
  });

  it("writes a loading file that can be pasted again", () => {
    const sql = loadSql([buildPuzzle({ ...source, title: "O'Higgins" })]);
    expect(sql).toContain("insert into public.cruza_puzzles (slug, title, grid_rows, grid_cols, words) values");
    expect(sql).toContain("('prueba', 'O''Higgins', ");
    expect(sql).toContain("on conflict (slug) do nothing;");
    expect(sql).toContain("$cruza$::jsonb");
  });

  it("refuses a list it cannot read", () => {
    expect(() => parseSource('[{"slug":"a b","title":"x","words":[]}]')).toThrow("slug");
    expect(() => parseSource('[{"slug":"a","title":"x","words":[["SOL"]]}]')).toThrow("puzzle");
    expect(() => buildPuzzle({ slug: "pocas", title: "Pocas", words: [["SOL", "a"], ["OSO", "b"]] })).toThrow("only 2 words fit");
  });
});
