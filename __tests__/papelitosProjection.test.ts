import { describe, expect, it } from "vitest";

import {
  addPlayer,
  assignTeamsManual,
  closeReview,
  createMatch,
  markFoul,
  markGuessed,
  startMatch,
  startTurn,
  submitSlips,
  tick,
} from "../lib/papelitos/match";
import { projectMatch } from "../lib/papelitos/projection";
import type { Deps, Match } from "../lib/papelitos/types";

const T0 = 1_800_000_000_000;

function makeDeps(): Deps {
  let n = 0;
  return { rng: () => 0, newId: () => `id-${(n += 1)}` };
}

/** Unique, searchable secrets: p1..p6 write SECRET-<player>-<k>. */
function secretText(player: number, k: number): string {
  return `SECRET-ZQ${player}X${k}`;
}

function allSecrets(playerCount: number, perPlayer: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= playerCount; i += 1) {
    for (let k = 1; k <= perPlayer; k += 1) out.push(secretText(i, k));
  }
  return out;
}

function setupMatch(hostPlays: boolean): Match {
  const hostId = hostPlays ? "p1" : "host";
  let m = createMatch({
    id: "m1",
    roomId: "r1",
    host: { memberId: hostId, displayName: "Host" },
    hostPlays,
    config: { slipsPerPlayer: 3 },
    now: T0,
  });
  for (let i = 1; i <= 6; i += 1) {
    m = addPlayer(m, { memberId: `p${i}`, displayName: `Player ${i}` });
  }
  m = assignTeamsManual(m, hostId, {
    teams: [{ memberIds: ["p1", "p2", "p3"] }, { memberIds: ["p4", "p5", "p6"] }],
  });
  for (let i = 1; i <= 6; i += 1) {
    m = submitSlips(m, `p${i}`, [1, 2, 3].map((k) => secretText(i, k)));
  }
  return m;
}

const VIEWERS = ["host", "p1", "p2", "p3", "p4", "p5", "p6", "outsider"];

/** Returns the secrets that appear in a serialized view. */
function leaksIn(json: string, secrets: string[]): string[] {
  return secrets.filter((s) => json.includes(s));
}

function viewJson(m: Match, viewer: string, now: number): string {
  return JSON.stringify(projectMatch(m, viewer, now));
}

describe("what each person may see (VI-1 to VI-5)", () => {
  it("during setup a player sees only their own slips; the host sees who is ready, never what", () => {
    const m = setupMatch(false);
    const secrets = allSecrets(6, 3);
    for (const viewer of VIEWERS) {
      const json = viewJson(m, viewer, T0);
      const leaked = leaksIn(json, secrets);
      if (/^p[1-6]$/.test(viewer)) {
        const mine = [1, 2, 3].map((k) => secretText(Number(viewer.slice(1)), k));
        expect(leaked.sort(), viewer).toEqual(mine.sort());
      } else {
        expect(leaked, viewer).toEqual([]);
      }
    }
    const hostView = projectMatch(m, "host", T0);
    expect(hostView.players.every((p) => p.slipsReady === true)).toBe(true);
    expect(hostView.mySlips).toBeNull();
  });

  it("reports who is still writing without revealing text", () => {
    let m = setupMatch(false);
    m = { ...m, submissions: { ...m.submissions } };
    delete m.submissions["p3"];
    const view = projectMatch(m, "host", T0);
    expect(view.players.find((p) => p.memberId === "p3")!.slipsReady).toBe(false);
    expect(view.players.find((p) => p.memberId === "p2")!.slipsReady).toBe(true);
  });

  it("while a turn runs only the active player and a referee host see the current slip", () => {
    const deps = makeDeps();
    const started = startMatch(setupMatch(false), "host", T0, deps);
    const m = startTurn(started, "p1", 1, T0 + 1000, deps);
    const current = m.slips.find((s) => s.id === m.turn!.currentSlipId)!.text;
    const secrets = allSecrets(6, 3);

    for (const viewer of VIEWERS) {
      const leaked = leaksIn(viewJson(m, viewer, T0 + 2000), secrets);
      if (viewer === "p1" || viewer === "host") {
        expect(leaked, viewer).toEqual([current]);
      } else {
        expect(leaked, viewer).toEqual([]);
      }
    }
    expect(projectMatch(m, "p1", T0 + 2000).turn!.currentSlip).toEqual({ id: m.turn!.currentSlipId, text: current });
    expect(projectMatch(m, "p2", T0 + 2000).turn!.currentSlip).toBeNull();
  });

  it("a host who plays does not see another player's slip", () => {
    const deps = makeDeps();
    const started = startMatch(setupMatch(true), "p1", T0, { ...deps, rng: () => 0.99 });
    const m = startTurn(started, "p4", 1, T0 + 1000, deps);
    expect(m.turn!.playerId).toBe("p4");
    expect(leaksIn(viewJson(m, "p1", T0 + 2000), allSecrets(6, 3))).toEqual([]);
    expect(projectMatch(m, "p4", T0 + 2000).turn!.currentSlip).not.toBeNull();
  });

  it("nobody receives the jar, an author, or the raw submissions", () => {
    const deps = makeDeps();
    const m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    for (const viewer of VIEWERS) {
      const view = projectMatch(m, viewer, T0 + 2000) as unknown as Record<string, unknown>;
      expect(Object.keys(view)).not.toContain("slips");
      expect(Object.keys(view)).not.toContain("submissions");
      expect(Object.keys(view)).not.toContain("marks");
      expect(view.jar).toEqual({ remaining: 18 });
    }
    expect(viewJson(m, "p5", T0 + 2000)).not.toContain("authorMemberId");
  });

  it("the end-of-turn summary lists the guessed slips for the active player only", () => {
    const deps = makeDeps();
    let m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    const first = m.slips.find((s) => s.id === m.turn!.currentSlipId)!.text;
    m = markGuessed(m, "p1", m.turn!.currentSlipId!, T0 + 2000, deps);
    const second = m.slips.find((s) => s.id === m.turn!.currentSlipId)!.text;
    m = markGuessed(m, "p1", m.turn!.currentSlipId!, T0 + 3000, deps);
    m = tick(m, m.turn!.endsAt! + 1);
    const after = m.turn!.endsAt! + 2;

    const mine = projectMatch(m, "p1", after).turn!;
    expect(mine.currentSlip).toBeNull();
    expect(mine.summary).toEqual({ guessed: [first, second], canUndo: true });

    const secrets = allSecrets(6, 3);
    for (const viewer of VIEWERS.filter((v) => v !== "p1")) {
      expect(leaksIn(viewJson(m, viewer, after), secrets), viewer).toEqual([]);
      expect(projectMatch(m, viewer, after).turn!.summary).toBeNull();
    }
  });

  it("after a foul the phone shows a different slip and nobody else learns anything", () => {
    const deps = makeDeps();
    let m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    const fouled = m.slips.find((s) => s.id === m.turn!.currentSlipId)!.text;
    m = markFoul(m, "host", m.turn!.currentSlipId!, T0 + 2000, deps);
    const next = m.slips.find((s) => s.id === m.turn!.currentSlipId)!.text;
    expect(next).not.toBe(fouled);

    const mine = projectMatch(m, "p1", T0 + 3000).turn!;
    expect(mine).toMatchObject({ phase: "RUNNING", canUndo: false });
    expect(mine.currentSlip!.text).toBe(next);
    expect(projectMatch(m, "host", T0 + 3000).turn!.currentSlip!.text).toBe(next);
    for (const viewer of ["p2", "p4", "p5", "outsider"]) {
      expect(leaksIn(viewJson(m, viewer, T0 + 3000), allSecrets(6, 3)), viewer).toEqual([]);
    }
    expect(projectMatch(m, "p1", T0 + 3000).jar).toEqual({ remaining: 18 });
  });

  it("an expired timer is shown as expired even if nothing saved it, and msLeft counts down", () => {
    const deps = makeDeps();
    const m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    expect(projectMatch(m, "p2", T0 + 11_000).turn).toMatchObject({ phase: "RUNNING", msLeft: 50_000 });
    const later = projectMatch(m, "p1", m.turn!.endsAt! + 1);
    expect(later.turn).toMatchObject({ phase: "REVIEW", endReason: "TIME", msLeft: null, currentSlip: null });
    expect(m.turn!.phase).toBe("RUNNING"); // the stored match was not touched
  });

  it("shows scores, round and mode to everyone, and the winners at the end", () => {
    const deps = makeDeps();
    let m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    m = markGuessed(m, "p1", m.turn!.currentSlipId!, T0 + 2000, deps);
    const view = projectMatch(m, "outsider", T0 + 3000);
    expect(view.round).toEqual({ number: 1, mode: "DESCRIBE" });
    expect(view.scores[0]).toMatchObject({ teamIndex: 0, total: 1, byRound: [1, 0, 0] });
    expect(view.jar).toEqual({ remaining: 17 });
    expect(view.result).toBeNull();
    expect(view.viewer).toEqual({ memberId: "outsider", isHost: false, isPlayer: false, isReferee: false });
  });

  it("the finished match shows no slip text to anyone", () => {
    const deps = makeDeps();
    let m = startMatch(setupMatch(false), "host", T0, deps);
    let now = T0 + 1000;
    let guard = 0;
    while (m.status === "PLAYING") {
      guard += 1;
      expect(guard).toBeLessThan(300);
      const turn = m.turn!;
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      while (m.turn!.phase === "RUNNING") {
        now += 10;
        m = markGuessed(m, turn.playerId, m.turn!.currentSlipId!, now, deps);
      }
      m = closeReview(m, turn.playerId, turn.seq, now + 1);
      now += 1000;
    }
    const secrets = allSecrets(6, 3);
    for (const viewer of VIEWERS) {
      const view = projectMatch(m, viewer, now);
      expect(leaksIn(JSON.stringify(view), secrets), viewer).toEqual([]);
      expect(view.result).not.toBeNull();
      expect(view.turn).toBeNull();
    }
  });

  it("the leak scanner can fail: it flags a serialized view that does contain a secret", () => {
    const deps = makeDeps();
    const m = startTurn(startMatch(setupMatch(false), "host", T0, deps), "p1", 1, T0 + 1000, deps);
    const tampered = JSON.stringify({ ...projectMatch(m, "p5", T0 + 2000), slips: m.slips });
    expect(leaksIn(tampered, allSecrets(6, 3)).length).toBeGreaterThan(0);
  });
});
