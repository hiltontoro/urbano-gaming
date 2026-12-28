/**
 * Builds URBANO Cruza's loading file from the private list of words and clues.
 *
 *   npx tsx scripts/buildCruzaPuzzles.ts <palabras.json> <cargar.sql>
 *
 * Both files stay outside the repository. It only reads and writes them: nothing
 * is sent to any database.
 */

import { readFileSync, writeFileSync } from "node:fs";

import { buildPuzzle, drawGrid, loadSql, parseSource } from "../lib/cruza/puzzleFile";

const [source, out] = process.argv.slice(2);
if (!source || !out) {
  console.error("usage: npx tsx scripts/buildCruzaPuzzles.ts <palabras.json> <cargar.sql>");
  process.exit(2);
}

const built = parseSource(readFileSync(source, "utf8")).map((one) => buildPuzzle(one));
for (const { slug, puzzle, left } of built) {
  console.log(`\n${slug}: ${puzzle.title} (${puzzle.rows}×${puzzle.cols}, ${puzzle.words.length} words)`);
  console.log(drawGrid(puzzle));
  if (left.length) console.log(`left out: ${left.join(", ")}`);
}
writeFileSync(out, loadSql(built));
console.log(`\n${built.length} crosswords written to ${out}`);
