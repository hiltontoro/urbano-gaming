import { randomUUID } from "node:crypto";

import type { CruzaPuzzle } from "../../lib/cruza/types";

/**
 * Two tiny crosswords for tests. The game's own are not in the repository.
 *
 *   S O L ·      M A R
 *   · J · ·      · R ·
 *   · O S O      T O S
 *
 * Cells are row * cols + col. In the first: S0 O1 L2 J5 O9 S10 O11.
 */
export function samplePuzzles(): [CruzaPuzzle, CruzaPuzzle] {
  return [
    {
      id: randomUUID(),
      title: "Muestra uno",
      rows: 3,
      cols: 4,
      words: [
        { answer: "SOL", clue: "Alumbra de día", row: 0, col: 0, dir: "H" },
        { answer: "OJO", clue: "Con él miras", row: 0, col: 1, dir: "V" },
        { answer: "OSO", clue: "Grande y peludo", row: 2, col: 1, dir: "H" },
      ],
    },
    {
      id: randomUUID(),
      title: "Muestra dos",
      rows: 3,
      cols: 3,
      words: [
        { answer: "MAR", clue: "Agua salada", row: 0, col: 0, dir: "H" },
        // A clue that is only a drawing.
        { answer: "ARO", clue: "⭕", row: 0, col: 1, dir: "V" },
        { answer: "TOS", clue: "Suena con la gripe", row: 2, col: 0, dir: "H" },
      ],
    },
  ];
}
