import { STANDARD_PARAMS, buildBoard } from "../lib/level33/board";
import { CHALLENGE_MATCH_POINTS, CHALLENGE_PODIUM_POINTS } from "../lib/level33/rules";
import { formatReport, policyMean, policyShare, runTournament } from "../lib/level33/simulation";
import type { ChallengeValues } from "../lib/level33/simulation";

/**
 * Balance report for Level 33 (spec BD-6, BD-7, RC-3, SP-6).
 *
 *   npx tsx scripts/level33Simulate.ts [games]
 *
 * It plays whole games with the real engine and prints (1) how the route
 * policies fare and (2) what decides a game, for several challenge values.
 */
const games = Number(process.argv[2] ?? 2000);
const board = buildBoard(STANDARD_PARAMS);
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const rules: ChallengeValues = { podium: CHALLENGE_PODIUM_POINTS, match: CHALLENGE_MATCH_POINTS };
const rulesLabel = `${rules.podium.join("/")} +${rules.match}`;

console.log(`Board in force: Center +${board.centerBonus} on an exact landing; Route A ${STANDARD_PARAMS.routeA.join(" ")}; Route B ${STANDARD_PARAMS.routeB.join(" ")}`);
console.log(`Ring: ${STANDARD_PARAMS.ring.join(" ")}   ("!5" is a trap of 5)`);
console.log(`Round challenges in force: podium ${rules.podium.join("/")}, match +${rules.match}`);
console.log("");

console.log("=== 1. Route policies ===");
console.log(formatReport("five policies at one table", runTournament({ policies: ["RING", "ROUTE", "COIN", "SMART", "PRO"], games, rounds: 10, board })));
console.log("");
console.log("2-against-2 tables: first policy's share of wins (50% is even) and mean BOARD points of each");
for (const rounds of [5, 10, 15]) {
  const cell = (a: string, b: string) => {
    const r = runTournament({ policies: [a, a, b, b], games, rounds, board });
    return `${a} vs ${b} ${pct(policyShare(r, a))} (${policyMean(r, a, "meanBoardPoints").toFixed(1)} v ${policyMean(r, b, "meanBoardPoints").toFixed(1)})`;
  };
  console.log(`  ${String(rounds).padStart(2)} rounds:  ${cell("RING", "ROUTE")}   ${cell("PRO", "RING")}   ${cell("PRO", "ROUTE")}`);
}
console.log("");

console.log("=== 2. What decides a game (everybody plays PRO, 10 rounds) ===");
const options: [string, ChallengeValues | null][] = [
  ["none", null],
  ["3/2/1 +3", { podium: [3, 2, 1], match: 3 }],
  ["6/4/2 +4", { podium: [6, 4, 2], match: 4 }],
  [`${rulesLabel} (in force)`, rules],
  ["15/9/5 +8", { podium: [15, 9, 5], match: 8 }],
];
for (const players of [4, 6, 10]) {
  for (const [label, challenges] of options) {
    const r = runTournament({ policies: new Array<string>(players).fill("PRO"), games: players > 6 ? Math.round(games / 2) : games, rounds: 10, board, challenges });
    console.log(
      `  ${String(players).padStart(2)} players, challenges ${label.padEnd(22)} points from challenges ${pct(r.challengeShare).padStart(4)}, from the Center ${pct(r.centerShare).padStart(4)}; ` +
        `best at the challenges wins ${pct(r.topChallengerWins).padStart(4)}; landed on the Center: ${pct(r.hitterShare)} of players, they win ${pct(r.hitterWinRate)}, the rest ${pct(r.nonHitterWinRate)}; ` +
        `landed on a trap: ${pct(r.trappedShare)}, they win ${pct(r.trappedWinRate)}, the rest ${pct(r.untrappedWinRate)} (${policyMean(r, "PRO", "meanTrapHits").toFixed(2)} trap landings per player)`
    );
  }
}
