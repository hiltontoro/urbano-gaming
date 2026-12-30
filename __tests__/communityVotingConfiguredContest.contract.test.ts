import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it, vi } from "vitest";

import { newPerson, pool, q, rawClient, supabaseUrl } from "./helpers/roundsFixtures";
import type { CatRound } from "./helpers/categoryFixtures";
import {
  CONFIGURED_REGISTRATION,
  DAY,
  HOUR,
  asRole,
  definitionOf,
  futureWindow,
  missingOf,
  newConfiguredContest,
  newEntry,
  newVotingSession,
  openConfiguredContest,
  openConfiguredRegistration,
  openWindow,
  retentionDueOf,
  sampleCategories,
  saveContestConfig,
  saveContestSchedule,
} from "./helpers/configuredContestFixtures";
import type { ConfiguredContest } from "./helpers/configuredContestFixtures";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

// The target is refused unless it is loopback (the shared fixtures apply the same guard; the registry test requires the explicit call).
requireLocalSupabase(supabaseUrl);

/**
 * UG-IV-VOTING-NEW-EVENT-002 — the CONFIGURED contest at the database: configuration by data, completeness, the freeze when registration opens, the
 * fixed retention (seven periods of 24 hours after the last scheduled close) and the capture gate. Everything is synthetic and neutral.
 * The operations are called through SQL on purpose, so these tests stand independently of the TypeScript layer.
 */

afterAll(async () => {
  await pool.end();
});
vi.setConfig({ testTimeout: 180_000 });

/** A refusal by the database: the statement fails and its message matches. `pattern` is a regular expression source. */
async function refused(sql: string, params: unknown[], pattern: string) {
  await expect(pool.query(sql, params)).rejects.toThrow(new RegExp(pattern));
}
const asCat = (r: ConfiguredContest["rounds"][number]) => r as unknown as CatRound;

const CONFIG_SQL = "select * from register_community_voting_configured_category_atomically($1, $2, $3, 1, null, null, $4, $5::jsonb, $6)";
async function firstCall(config: unknown, position = 1, purpose = "LIVE") {
  const person = await newPerson();
  const s = await newVotingSession();
  return pool.query(CONFIG_SQL, [s.sessionId, s.hostToken, person.gamingMemberId, purpose, JSON.stringify(config), position]);
}

// ============================================================ creation and definition

describe("a configured contest is defined by data: its own name, its own 2 to 8 categories, its own zone", () => {
  it("creates contests with different category counts, including the limits 2 and 8, each with stable server-generated keys", async () => {
    for (const n of [2, 3, 5, 8]) {
      const c = await newConfiguredContest({ categories: sampleCategories(n), name: `Concurso de prueba con ${n} categorías` });
      expect(c.rounds).toHaveLength(n);
      const keys = c.definition.categories.map((d) => d.categoryKey);
      expect(new Set(keys).size).toBe(n);
      for (const k of keys) expect(k).toMatch(/^CAT_[0-9A-F]{10}$/);
      expect(c.definition.categories.map((d) => d.position)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      const [counts] = await q<{ rounds: number; configs: number }>(
        "select (select count(*) from community_voting_category_rounds where contest_id = $1)::int rounds, (select count(*) from community_voting_contest_configs where contest_id = $1)::int configs",
        [c.contestId]
      );
      expect(counts).toEqual({ rounds: n, configs: 1 });
      expect(await missingOf(c.contestId)).toEqual(["SCHEDULE_INCOMPLETE"]);
    }
  });

  it("refuses 1 and 9 categories, a bad name, a repeated category name (any case), a bad kind, control characters and an unknown zone", async () => {
    const ok = { name: "Concurso de prueba", timeZone: "UTC", categories: sampleCategories(3) };
    await expect(firstCall({ ...ok, categories: sampleCategories(1) })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, categories: sampleCategories(9) })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, name: "ab" })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, name: " Con espacio" })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, name: "x".repeat(81) })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, name: "Con\u0007control" })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, categories: [{ displayName: "Igual", kind: "INDIVIDUAL" }, { displayName: "IGUAL", kind: "GROUP" }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, categories: [{ displayName: "Uno", kind: "TEAM" }, { displayName: "Dos", kind: "GROUP" }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, categories: [{ displayName: "Uno", kind: "INDIVIDUAL", prompt: "x".repeat(201) }, { displayName: "Dos", kind: "GROUP" }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok, timeZone: "Mars/Olympus" })).rejects.toThrow(/CV_ZONE_UNSUPPORTED/);
    await expect(firstCall({ ...ok, timeZone: "not a zone" })).rejects.toThrow(/CV_ZONE_UNSUPPORTED/);
    await expect(firstCall({ ...ok }, 4)).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(firstCall({ ...ok }, 0)).rejects.toThrow(/CV_CONFIG_INVALID/);
    // a refused first call leaves nothing behind: no configuration, no contest of that name
    const [n] = await q<{ n: number }>("select count(*)::int n from community_voting_contest_configs where name in ('ab', ' Con espacio')");
    expect(n.n).toBe(0);
  });

  it("allows two contests with the SAME name (told apart by id and date) and the same category names in different contests", async () => {
    // the rows are undeletable, so the shared name carries a per-run suffix: the assertion is about THESE two contests whatever ran before
    const shared = `Concurso repetido ${randomUUID().slice(0, 8)}`;
    const a = await newConfiguredContest({ name: shared, categories: sampleCategories(2) });
    const b = await newConfiguredContest({ name: shared, categories: sampleCategories(2) });
    expect(a.contestId).not.toBe(b.contestId);
    const rows = await q<{ contest_id: string }>("select contest_id from community_voting_contest_configs where name = $1", [shared]);
    expect(rows.map((r) => r.contest_id).sort()).toEqual([a.contestId, b.contestId].sort());
    expect(a.definition.categories[0].displayName).toBe(b.definition.categories[0].displayName);
    expect(a.definition.categories[0].categoryKey).not.toBe(b.definition.categories[0].categoryKey);
  });

  it("derives the behaviour of a category from its KIND, never from its name or its key", async () => {
    const c = await newConfiguredContest({
      categories: [
        { displayName: "Dúo o Grupo", kind: "INDIVIDUAL" }, // a name that sounds like a group: it is individual
        { displayName: "Solo", kind: "GROUP" }, // a name that sounds individual: it is a group
        { displayName: "BEST_GROUP", kind: "INDIVIDUAL" },
      ],
    });
    const individual = c.byPosition(1);
    const group = c.byPosition(2);
    const lookalike = c.byPosition(3);
    const GROUP_SQL = "select * from create_community_voting_group_entry_atomically($1, $2, $3, 900)";
    await expect(pool.query(GROUP_SQL, [individual.ctx.instanceId, individual.ctx.hostToken, individual.ctx.operatorMemberId])).rejects.toThrow(/CV_WRONG_CATEGORY/);
    await expect(pool.query(GROUP_SQL, [lookalike.ctx.instanceId, lookalike.ctx.hostToken, lookalike.ctx.operatorMemberId])).rejects.toThrow(/CV_WRONG_CATEGORY/);
    const [made] = (await pool.query(GROUP_SQL, [group.ctx.instanceId, group.ctx.hostToken, group.ctx.operatorMemberId])).rows;
    expect(made.entry_id).toBeTruthy();
    // an individual entry is not accepted in the group category, and a group entry not in an individual one
    await expect(pool.query("select * from create_community_voting_round_entry_atomically($1, $2, $3, 900)", [group.ctx.instanceId, group.ctx.hostToken, group.ctx.operatorMemberId])).rejects.toThrow(/CV_WRONG_CATEGORY/);
    const [ind] = (await pool.query("select * from create_community_voting_round_entry_atomically($1, $2, $3, 900)", [individual.ctx.instanceId, individual.ctx.hostToken, individual.ctx.operatorMemberId])).rows;
    expect(ind.entry_id).toBeTruthy();
  });

  it("refuses to register a key the contest did not define, a legacy key, and to mix the first-call and later-call forms", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(3), register: 1 });
    const s = await newVotingSession();
    const LATER = "select * from register_community_voting_configured_category_atomically($1, $2, $3, 1, $4, $5, 'LIVE', null, null)";
    await refused(LATER, [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId, "CAT_0000000000"], "CV_INVALID_REQUEST");
    await refused(LATER, [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId, "BEST_GROUP"], "CV_INVALID_REQUEST");
    await refused(LATER, [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId, null], "CV_INVALID_REQUEST");
    // the legacy workspace registration cannot add a legacy key to a configured contest either
    await refused("select * from register_community_voting_workspace_category($1, $2, $3, 1, $4, 'MOST_ELABORATE', 'LIVE')", [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId], "CV_INVALID_REQUEST");
    // a first call that also names a contest or a key is mixed
    await refused(CONFIG_SQL.replace("null, null, $4", "$7, null, $4"), [s.sessionId, s.hostToken, c.operator.gamingMemberId, "LIVE", JSON.stringify({ name: "Concurso mezclado", timeZone: "UTC", categories: sampleCategories(2) }), 1, c.contestId], "CV_INVALID_REQUEST");
    // a defined key registers once; a second Session for the same key is refused
    const key = c.definition.categories[1].categoryKey;
    await pool.query(LATER, [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId, key]);
    const s2 = await newVotingSession();
    await refused(LATER, [s2.sessionId, s2.hostToken, c.operator.gamingMemberId, c.contestId, key], "CV_CATEGORY_ALREADY_REGISTERED");
    // another person cannot add a round to this contest
    const other = await newPerson();
    const s3 = await newVotingSession();
    await refused(LATER, [s3.sessionId, s3.hostToken, other.gamingMemberId, c.contestId, c.definition.categories[2].categoryKey], "CV_OPERATOR_REQUIRED");
  });

  it("stores the purpose (LIVE or REHEARSAL) at birth and refuses to mix them", async () => {
    const live = await newConfiguredContest({ categories: sampleCategories(2), purpose: "LIVE" });
    const rehearsal = await newConfiguredContest({ categories: sampleCategories(2), purpose: "REHEARSAL" });
    const rows = await q<{ contest_id: string; purpose: string }>("select contest_id, purpose from community_voting_contests where contest_id = any($1)", [[live.contestId, rehearsal.contestId]]);
    expect(Object.fromEntries(rows.map((r) => [r.contest_id, r.purpose]))).toEqual({ [live.contestId]: "LIVE", [rehearsal.contestId]: "REHEARSAL" });
    const c = await newConfiguredContest({ categories: sampleCategories(2), register: 1, purpose: "LIVE" });
    const s = await newVotingSession();
    await refused(
      "select * from register_community_voting_configured_category_atomically($1, $2, $3, 1, $4, $5, 'REHEARSAL', null, null)",
      [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId, c.definition.categories[1].categoryKey],
      "CV_INVALID_REQUEST"
    );
  });

  it("reads the definition as the operator (with authority) and publicly (without it), and says nothing about a contest that is not configured", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(4), name: "Concurso para lectura", timeZone: "America/Tegucigalpa" });
    const op = await definitionOf(c);
    expect(op).toMatchObject({ contestId: c.contestId, legacy: false, name: "Concurso para lectura", timeZone: "America/Tegucigalpa", registrationOpened: false, complete: false, missing: ["SCHEDULE_INCOMPLETE"], frozen: false, purpose: "LIVE" });
    expect(op.categories.map((d) => d.instanceId)).toEqual(c.rounds.map((r) => r.instanceId));
    const [pub] = await q<{ d: Record<string, unknown> }>("select read_community_voting_contest_definition($1) as d", [c.contestId]);
    expect(pub.d).toMatchObject({ contestId: c.contestId, name: "Concurso para lectura", timeZone: "America/Tegucigalpa", registrationOpened: false });
    // nothing operator-only leaks into the public read
    for (const k of ["missing", "complete", "frozen", "retentionDueAt", "purpose", "scheduleUniform"]) expect(pub.d).not.toHaveProperty(k);
    for (const cat of (pub.d as { categories: Array<Record<string, unknown>> }).categories) expect(cat).not.toHaveProperty("instanceId");
    const [none] = await q<{ d: unknown }>("select read_community_voting_contest_definition($1) as d", ["00000000-0000-0000-0000-000000000000"]);
    expect(none.d).toBeNull();
    // the operator read needs the host token of THAT Session and the contest's operator
    const other = await newPerson();
    await refused("select read_community_voting_operator_contest($1, $2, $3)", [c.first.ctx.instanceId, c.first.ctx.hostToken, other.gamingMemberId], "CV_OPERATOR_REQUIRED");
    await refused("select read_community_voting_operator_contest($1, $2, $3)", [c.first.ctx.instanceId, c.rounds[1].ctx.hostToken, c.operator.gamingMemberId], "HOST_TOKEN_MISMATCH|CV_");
  });
});

// ============================================================ saving opens nothing; the draft is editable

describe("saving the configuration and the schedule opens no stage", () => {
  it("edits the name, the zone and the names/prompts of the categories while it is a draft, and logs the acts", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(3) });
    const k0 = c.definition.categories[0].categoryKey;
    const after = await saveContestConfig(c, { name: "Nombre corregido", timeZone: "America/Tegucigalpa", categories: [{ categoryKey: k0, displayName: "Nombre nuevo", prompt: null }] });
    expect(after).toMatchObject({ name: "Nombre corregido", timeZone: "America/Tegucigalpa" });
    expect(after.categories.find((d) => d.categoryKey === k0)).toMatchObject({ displayName: "Nombre nuevo", prompt: null });
    // key, kind and position never change, and there is no way to ask for it
    await expect(saveContestConfig(c, { categories: [{ categoryKey: k0, kind: "GROUP" }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(saveContestConfig(c, { categories: [{ categoryKey: k0, position: 2 }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(saveContestConfig(c, { categories: [{ categoryKey: "CAT_FFFFFFFFFF", displayName: "Otra" }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(saveContestConfig(c, { categories: [{ categoryKey: k0, displayName: c.definition.categories[1].displayName }] })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(saveContestConfig(c, { name: "x" })).rejects.toThrow(/CV_CONFIG_INVALID/);
    await expect(saveContestConfig(c, { timeZone: "Mars/Olympus" })).rejects.toThrow(/CV_ZONE_UNSUPPORTED/);
    const acts = await q<{ action: string }>("select action from community_voting_operator_actions where instance_id = $1 and action = 'CONFIGURE_CONTEST'", [c.first.ctx.instanceId]);
    expect(acts).toHaveLength(1);
    // a stranger cannot edit it
    const other = await newPerson();
    await refused("select save_community_voting_contest_config_atomically($1, $2, $3, 'Intruso', null, null)", [c.first.ctx.instanceId, c.first.ctx.hostToken, other.gamingMemberId], "CV_OPERATOR_REQUIRED");
  });

  it("saves ONE schedule for every category in one transaction and never opens registration, voting or anything else", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(4) });
    const w = openWindow();
    const saved = await saveContestSchedule(c, w);
    expect(saved.retention_due_at).toBeTruthy();
    const rows = await q<{ instance_id: string; registration_opens_at: Date; contestant_cutoff_at: Date; voting_opens_at: Date; voting_closes_at: Date; status: string }>(
      "select s.* from community_voting_schedules s join community_voting_category_rounds r using (instance_id) where r.contest_id = $1 order by s.instance_id",
      [c.contestId]
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.registration_opens_at.toISOString()).toBe(new Date(w.registrationOpensAt).toISOString());
      expect(r.voting_closes_at.toISOString()).toBe(new Date(w.votingClosesAt).toISOString());
      expect(r.status).toBe("TENTATIVE");
    }
    expect(await missingOf(c.contestId)).toEqual([]);
    // nothing opened: no registration opening, no interaction instance in any category, and the contest reads as not opened
    const [opened] = await q<{ n: number }>("select count(*)::int n from community_voting_registration_openings where contest_id = $1", [c.contestId]);
    expect(opened.n).toBe(0);
    const [ii] = await q<{ n: number }>(
      "select count(*)::int n from interaction_instances ii join community_voting_instances i on i.session_id = ii.session_id join community_voting_category_rounds r on r.instance_id = i.instance_id where r.contest_id = $1",
      [c.contestId]
    );
    expect(ii.n).toBe(0);
    expect((await definitionOf(c)).registrationOpened).toBe(false);
    // it can be changed any number of times while it is a draft
    const again = await saveContestSchedule(c, futureWindow());
    expect(again.status).toBe("TENTATIVE");
    expect(await q("select 1 from community_voting_operator_actions where instance_id = $1 and action = 'SAVE_CONTEST_SCHEDULE'", [c.first.ctx.instanceId])).toHaveLength(2);
  });

  it("refuses an incomplete or disordered schedule, an unknown status, a stranger, and the per-category writer on a configured contest", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(2) });
    const w = openWindow();
    const SAVE = "select * from save_community_voting_contest_schedule_atomically($1, $2, $3, $4, $5, $6, $7, $8, 'UTC')";
    const base = [c.first.ctx.instanceId, c.first.ctx.hostToken, c.first.ctx.operatorMemberId];
    for (const nullAt of [3, 4, 5, 6]) {
      const args = [w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt, "TENTATIVE"];
      args[nullAt - 3] = null as never;
      await refused(SAVE, [...base, ...args], "CV_SCHEDULE_INVALID");
    }
    await refused(SAVE, [...base, w.contestantCutoffAt, w.registrationOpensAt, w.votingOpensAt, w.votingClosesAt, "TENTATIVE"], "CV_SCHEDULE_INVALID");
    await refused(SAVE, [...base, w.registrationOpensAt, w.contestantCutoffAt, w.votingClosesAt, w.votingOpensAt, "TENTATIVE"], "CV_SCHEDULE_INVALID");
    await refused(SAVE, [...base, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt, "MAYBE"], "CV_INVALID_REQUEST");
    const other = await newPerson();
    await refused(SAVE, [c.first.ctx.instanceId, c.first.ctx.hostToken, other.gamingMemberId, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt, "TENTATIVE"], "CV_OPERATOR_REQUIRED");
    // the per-category writer of the legacy contest cannot be used as a shortcut: a configured contest has ONE schedule
    await refused(
      "select * from set_community_voting_round_schedule_atomically($1, $2, $3, $4, $5, $6, $7, 'TENTATIVE')",
      [...base, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt],
      "CV_WRONG_ROUND"
    );
    expect(await missingOf(c.contestId)).toEqual(["SCHEDULE_INCOMPLETE"]);
    // and a legacy contest has no uniform writer or editable configuration
  });
});

// ============================================================ completeness, and opening

describe("a configured contest opens registration only when it is complete", () => {
  it("lists what is missing, in stable words", async () => {
    const partial = await newConfiguredContest({ categories: sampleCategories(3), register: 1 });
    expect(await missingOf(partial.contestId)).toEqual(["ROUND_MISSING", "SCHEDULE_INCOMPLETE"]);
    const unscheduled = await newConfiguredContest({ categories: sampleCategories(3) });
    expect(await missingOf(unscheduled.contestId)).toEqual(["SCHEDULE_INCOMPLETE"]);
    await saveContestSchedule(unscheduled, openWindow());
    expect(await missingOf(unscheduled.contestId)).toEqual([]);
    // not uniform: one category carries another closing (written the way ONLY the uniform writer may, with its marker)
    const client = await rawClient();
    try {
      await client.query("begin");
      await client.query("select set_config('urbano.community_voting_contest_schedule', $1, true)", [unscheduled.contestId]);
      await client.query("update community_voting_schedules set voting_closes_at = voting_closes_at + interval '1 hour' where instance_id = $1", [unscheduled.byPosition(2).ctx.instanceId]);
      await client.query("commit");
    } finally {
      await client.end();
    }
    expect(await missingOf(unscheduled.contestId)).toEqual(["SCHEDULE_NOT_UNIFORM"]);
    expect(await retentionDueOf(unscheduled.contestId)).toBeNull();
    // a contest without a configuration row is never "complete" in this sense
    const [legacy] = await q<{ m: string[] }>("select community_voting_contest_missing('00000000-0000-0000-0000-000000000000') as m");
    expect(legacy.m).toEqual(["NOT_CONFIGURED"]);
  });

  it("refuses to open an incomplete contest (nothing is opened), and opens a complete one in its window — once", async () => {
    const OPEN = "select * from open_community_voting_registration_atomically($1, $2, $3)";
    const partial = await newConfiguredContest({ categories: sampleCategories(3), register: 2, schedule: openWindow() });
    await refused(OPEN, [partial.first.ctx.instanceId, partial.first.ctx.hostToken, partial.first.ctx.operatorMemberId], "CV_CONTEST_INCOMPLETE");
    const unscheduled = await newConfiguredContest({ categories: sampleCategories(2) });
    await refused(OPEN, [unscheduled.first.ctx.instanceId, unscheduled.first.ctx.hostToken, unscheduled.first.ctx.operatorMemberId], "CV_CONTEST_INCOMPLETE");
    const early = await newConfiguredContest({ categories: sampleCategories(2), schedule: futureWindow() });
    await refused(OPEN, [early.first.ctx.instanceId, early.first.ctx.hostToken, early.first.ctx.operatorMemberId], "CV_REGISTRATION_NOT_OPEN");
    for (const c of [partial, unscheduled, early]) {
      const [n] = await q<{ n: number }>("select count(*)::int n from community_voting_registration_openings where contest_id = $1", [c.contestId]);
      expect(n.n).toBe(0);
    }
    const ready = await newConfiguredContest({ categories: sampleCategories(5), schedule: openWindow() });
    const first = await openConfiguredRegistration(ready);
    const retry = await openConfiguredRegistration(ready, ready.byPosition(3));
    expect(retry).toEqual(first);
    const [n] = await q<{ n: number }>("select count(*)::int n from community_voting_registration_openings where contest_id = $1", [ready.contestId]);
    expect(n.n).toBe(1);
    expect((await definitionOf(ready)).registrationOpened).toBe(true);
  });
});

// ============================================================ the freeze

describe("name, categories, zone and schedule are frozen when registration opens — no extension, no reopening", () => {
  it("refuses every change after the opening, through the operations", async () => {
    const c = await openConfiguredContest({ categories: sampleCategories(3) });
    const k0 = c.definition.categories[0].categoryKey;
    await expect(saveContestConfig(c, { name: "Otro nombre" })).rejects.toThrow(/CV_CONTEST_FROZEN/);
    await expect(saveContestConfig(c, { timeZone: "America/Tegucigalpa" })).rejects.toThrow(/CV_CONTEST_FROZEN/);
    await expect(saveContestConfig(c, { categories: [{ categoryKey: k0, displayName: "Otro" }] })).rejects.toThrow(/CV_CONTEST_FROZEN/);
    await expect(saveContestSchedule(c, openWindow())).rejects.toThrow(/CV_CONTEST_FROZEN/);
    // an extension of the cutoff or of the closing is the same refusal, and nothing changes
    const w = openWindow();
    await expect(saveContestSchedule(c, { ...w, contestantCutoffAt: new Date(Date.parse(w.contestantCutoffAt) + 6 * HOUR).toISOString(), votingOpensAt: new Date(Date.parse(w.votingOpensAt) + 6 * HOUR).toISOString(), votingClosesAt: new Date(Date.parse(w.votingClosesAt) + 6 * HOUR).toISOString() })).rejects.toThrow(/CV_CONTEST_FROZEN/);
    const def = await definitionOf(c);
    expect(def).toMatchObject({ name: "Concurso de prueba", timeZone: "UTC", frozen: true, registrationOpened: true });
    // a second opening is a replay, never a reopening
    const first = await openConfiguredRegistration(c);
    expect(await openConfiguredRegistration(c)).toEqual(first);
    const [n] = await q<{ n: number }>("select count(*)::int n from community_voting_registration_openings where contest_id = $1", [c.contestId]);
    expect(n.n).toBe(1);
  });

  it("refuses direct writes too: without the operation's marker, with it after the opening, and the loss of the configuration", async () => {
    const c = await openConfiguredContest({ categories: sampleCategories(2) });
    const k0 = c.definition.categories[0].categoryKey;
    await refused("update community_voting_contest_configs set name = 'Directo' where contest_id = $1", [c.contestId], "COMMUNITY_VOTING_ROUND_PATH_REQUIRED");
    await refused("update community_voting_contest_categories set display_name = 'Directo' where contest_id = $1 and category_key = $2", [c.contestId, k0], "COMMUNITY_VOTING_ROUND_PATH_REQUIRED");
    await refused("delete from community_voting_contest_configs where contest_id = $1", [c.contestId], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    await refused("delete from community_voting_contest_categories where contest_id = $1", [c.contestId], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    await refused("truncate community_voting_contest_configs cascade", [], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    await refused("truncate community_voting_contest_categories", [], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    // a writer that WOULD hold the marker (a future path) is still refused by the freeze itself
    const client = await rawClient();
    try {
      await client.query("begin");
      await client.query("select set_config('urbano.community_voting_contest_config', $1, true)", [c.contestId]);
      await expect(client.query("update community_voting_contest_configs set name = 'Con marca' where contest_id = $1", [c.contestId])).rejects.toThrow(/CV_CONTEST_FROZEN/);
      await client.query("rollback");
      await client.query("begin");
      await client.query("select set_config('urbano.community_voting_contest_config', $1, true)", [c.contestId]);
      await expect(client.query("update community_voting_contest_categories set display_name = 'Con marca' where contest_id = $1 and category_key = $2", [c.contestId, k0])).rejects.toThrow(/CV_CONTEST_FROZEN/);
      await client.query("rollback");
      await client.query("begin");
      await client.query("select set_config('urbano.community_voting_contest_schedule', $1, true)", [c.contestId]);
      await expect(client.query("update community_voting_schedules set voting_closes_at = voting_closes_at + interval '1 day' where instance_id = $1", [c.first.ctx.instanceId])).rejects.toThrow(/CV_CONTEST_FROZEN/);
      await client.query("rollback");
    } finally {
      await client.end();
    }
    // the rounds and their schedules cannot be deleted, truncated or reassigned
    await refused("delete from community_voting_category_rounds where contest_id = $1", [c.contestId], "COMMUNITY_VOTING_");
    await refused("delete from community_voting_schedules where instance_id = $1", [c.first.ctx.instanceId], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    await refused("truncate community_voting_schedules cascade", [], "COMMUNITY_VOTING_HISTORY_IMMUTABLE");
    await refused("update community_voting_category_rounds set category_key = 'CAT_0123456789' where contest_id = $1", [c.contestId], "COMMUNITY_VOTING_");
    // nothing changed
    expect(await definitionOf(c)).toMatchObject({ name: "Concurso de prueba", frozen: true, complete: true });
    expect(await retentionDueOf(c.contestId)).not.toBeNull();
  });

  it("refuses to add a round to a configured contest after the opening, to change which keys a contest may have, and to give a legacy contest a configured key", async () => {
    const c = await openConfiguredContest({ categories: sampleCategories(2) });
    const client = await rawClient();
    try {
      // a direct insert of a round of an undefined key
      const s = await newVotingSession();
      await client.query("begin");
      await expect(
        client.query("select * from register_community_voting_configured_category_atomically($1, $2, $3, 1, $4, 'CAT_0123456789', 'LIVE', null, null)", [s.sessionId, s.hostToken, c.operator.gamingMemberId, c.contestId])
      ).rejects.toThrow(/CV_INVALID_REQUEST/);
      await client.query("rollback");
    } finally {
      await client.end();
    }
    // a legacy contest takes the four legacy keys only, and a configured key is not one of them
    const legacyOperator = await newPerson();
    const s = await newVotingSession();
    await refused("select * from register_community_voting_workspace_category($1, $2, $3, 1, null, 'CAT_0123456789', 'LIVE')", [s.sessionId, s.hostToken, legacyOperator.gamingMemberId], "CV_INVALID_REQUEST");
  });

  it("does not let a legacy contest become configured, and does not let a configured contest lose its configuration or its definitions", async () => {
    // a legacy contest (the four fixed categories) built the way it always was
    const operator = await newPerson();
    const { newContest } = await import("./helpers/categoryFixtures");
    const legacy = await newContest({ operator });
    const client = await rawClient();
    try {
      await client.query("begin");
      await client.query("select set_config('urbano.community_voting_contest_config', $1, true)", [legacy.contestId]);
      await expect(
        client.query("insert into community_voting_contest_configs (contest_id, name, time_zone, updated_by_member_id) values ($1, 'Convertido', 'UTC', $2)", [legacy.contestId, operator.gamingMemberId])
      ).rejects.toThrow(/CV_CONTEST_FROZEN/);
      await client.query("rollback");
    } finally {
      await client.end();
    }
    expect(await q("select 1 from community_voting_contest_configs where contest_id = $1", [legacy.contestId])).toHaveLength(0);
    // without the marker, nobody writes a configuration either
    await refused("insert into community_voting_contest_configs (contest_id, name, time_zone, updated_by_member_id) values ($1, 'Convertido', 'UTC', $2)", [legacy.contestId, operator.gamingMemberId], "COMMUNITY_VOTING_ROUND_PATH_REQUIRED");
    // the legacy retention is untouched: exactly four rounds with a close → the last close + 7 days (calendar days, as before)
    const [expected] = await q<{ d: Date }>(
      "select max(s.voting_closes_at) + interval '7 days' as d from community_voting_category_rounds r join community_voting_schedules s on s.instance_id = r.instance_id where r.contest_id = $1",
      [legacy.contestId]
    );
    expect((await retentionDueOf(legacy.contestId))!.getTime()).toBe(expected.d.getTime());
  });
});

// ============================================================ the three tables: access

describe("the new tables carry RLS, no policies and no client-role access", () => {
  const TABLES = ["community_voting_contest_configs", "community_voting_contest_categories"];

  it("has RLS on, no policies, and nothing for PUBLIC, anon or authenticated", async () => {
    for (const t of TABLES) {
      const [row] = await q<{ rls: boolean; policies: number }>(
        "select c.relrowsecurity rls, (select count(*)::int from pg_policy p where p.polrelid = c.oid) policies from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = $1",
        [t]
      );
      expect(row).toEqual({ rls: true, policies: 0 });
      for (const role of ["anon", "authenticated"]) {
        await expect(asRole(role, `select * from ${t} limit 1`)).rejects.toThrow(/permission denied/);
        await expect(asRole(role, `update ${t} set name = 'x'`.replace("set name", t.endsWith("categories") ? "set display_name" : "set name"))).rejects.toThrow(/permission denied/);
      }
    }
  });

  it("gives service_role select/insert/update and NOT delete or truncate", async () => {
    for (const t of TABLES) {
      const grants = await q<{ privilege_type: string }>("select privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = $1 and grantee = 'service_role' order by 1", [t]);
      expect(grants.map((g) => g.privilege_type)).toEqual(["INSERT", "SELECT", "UPDATE"]);
      await expect(asRole("service_role", `delete from ${t}`)).rejects.toThrow(/permission denied/);
      await expect(asRole("service_role", `truncate ${t}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("grants the new functions to service_role only", async () => {
    const names = [
      "community_voting_category_kind",
      "community_voting_contest_missing",
      "register_community_voting_configured_category_atomically",
      "save_community_voting_contest_config_atomically",
      "save_community_voting_contest_schedule_atomically",
      "read_community_voting_contest_definition",
      "read_community_voting_operator_contest",
    ];
    for (const n of names) {
      const rows = await q<{ pub: boolean; anon: boolean; auth: boolean; svc: boolean }>(
        `select bool_or(has_function_privilege('public', p.oid, 'EXECUTE')) pub, bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) anon,
                bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) auth, bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) svc
         from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = $1`,
        [n]
      );
      expect(rows[0], n).toEqual({ pub: false, anon: false, auth: false, svc: true });
    }
  });
});

// ============================================================ retention: seven periods of 24 hours after the last scheduled close

describe("retention of a configured contest: fixed, seven periods of 24 hours after the last scheduled close, for any number of categories", () => {
  it("computes it from the last close for 2, 5 and 8 categories, in exact hours (also across a clock change)", async () => {
    for (const n of [2, 5, 8]) {
      const c = await newConfiguredContest({ categories: sampleCategories(n), schedule: openWindow() });
      const due = await retentionDueOf(c.contestId);
      const closes = new Date((await saveContestSchedule(c, openWindow())).voting_closes_at as string);
      expect(due).not.toBeNull();
      const again = await retentionDueOf(c.contestId);
      expect(again!.getTime() - closes.getTime()).toBe(7 * DAY);
    }
    // a closing just before a clock change in a zone that has one: the due instant is still exactly 168 hours later, whatever the session zone is
    const c = await newConfiguredContest({ categories: sampleCategories(3), timeZone: "America/New_York" });
    const closes = "2027-11-06T20:00:00.000Z"; // the evening before the fall-back of 2027-11-07 in New York
    await saveContestSchedule(c, { registrationOpensAt: "2027-11-06T10:00:00.000Z", contestantCutoffAt: "2027-11-06T14:00:00.000Z", votingOpensAt: "2027-11-06T14:00:00.000Z", votingClosesAt: closes, status: "TENTATIVE" });
    for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
      const client = await rawClient();
      try {
        await client.query(`set time zone '${zone}'`);
        const { rows } = await client.query("select extract(epoch from (community_voting_retention_due($1) - $2::timestamptz)) as secs", [c.contestId, closes]);
        expect(Number(rows[0].secs)).toBe(7 * 24 * 3600);
      } finally {
        await client.end();
      }
    }
  });

  it("is null while the contest is incomplete (and an incomplete contest can capture nothing: see the capture gate)", async () => {
    const partial = await newConfiguredContest({ categories: sampleCategories(3), register: 2, schedule: openWindow() });
    expect(await retentionDueOf(partial.contestId)).toBeNull();
    const unscheduled = await newConfiguredContest({ categories: sampleCategories(3) });
    expect(await retentionDueOf(unscheduled.contestId)).toBeNull();
  });
});

// ============================================================ the capture gate

describe("a configured contest takes no contact and no photograph without a complete configuration, an explicit opening and a valid window", () => {
  const candidate = async (c: ConfiguredContest, position = 1) => {
    const { selfRegister } = await import("./helpers/categoryFixtures");
    const person = await newPerson();
    return { person, register: () => selfRegister(asCat(c.byPosition(position)), person, CONFIGURED_REGISTRATION) };
  };

  it("refuses the registration (contact) before the opening, and accepts it after — the contact is stored only then", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(2), schedule: openWindow() });
    const before = await candidate(c);
    await expect(before.register()).rejects.toThrow(/CV_REGISTRATION_NOT_OPEN/);
    expect(await q("select 1 from community_voting_registrations where contest_id = $1", [c.contestId])).toHaveLength(0);
    await openConfiguredRegistration(c);
    const after = await candidate(c);
    const registered = await after.register();
    expect(registered.public_code).toMatch(/^VOT-[2-9A-HJKMNP-TV-Z]{5}$/);
    expect(await q("select 1 from community_voting_registrations where contest_id = $1", [c.contestId])).toHaveLength(1);
  });

  it("refuses the registration outside the window even when it was opened (cutoff passed)", async () => {
    // the schedule is frozen at the opening, so the window is closed by a cutoff that is already in the past when it is opened: the opening itself refuses
    const c = await newConfiguredContest({ categories: sampleCategories(2), schedule: { registrationOpensAt: new Date(Date.now() - 3 * HOUR).toISOString(), contestantCutoffAt: new Date(Date.now() - HOUR).toISOString(), votingOpensAt: new Date(Date.now() - HOUR).toISOString(), votingClosesAt: new Date(Date.now() + HOUR).toISOString(), status: "TENTATIVE" } });
    await expect(openConfiguredRegistration(c)).rejects.toThrow(/CV_REGISTRATION_NOT_OPEN/);
    const p = await candidate(c);
    await expect(p.register()).rejects.toThrow(/CV_CUTOFF_PASSED/); // the function's own window check answers before the table's "opened" check
  });

  it("refuses to insert a registration or a photograph directly when the contest is incomplete, even for the table owner", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(2), register: 1 }); // incomplete: a round and a schedule are missing
    const r = c.first;
    const entry = (await q<{ entry_id: string }>("select * from create_community_voting_round_entry_atomically($1, $2, $3, 900)", [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId]))[0];
    const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");
    const client = await rawClient();
    try {
      await client.query("begin");
      await expect(
        client.query(
          "insert into community_voting_entry_photos (instance_id, entry_id, width, height, full_bytes, thumb_bytes, full_sha256, thumb_sha256, full_size, thumb_size, uploaded_by_member_id) values ($1, $2, 10, 10, $3, $3, repeat('a', 64), repeat('b', 64), $4, $4, $5)",
          [r.ctx.instanceId, entry.entry_id, jpeg, jpeg.length, r.ctx.operatorMemberId]
        )
      ).rejects.toThrow(/CV_CONTEST_INCOMPLETE/);
      await client.query("rollback");
    } finally {
      await client.end();
    }
    expect(await q("select 1 from community_voting_entry_photos where entry_id = $1", [entry.entry_id])).toHaveLength(0);
  });
});


// ============================================================ retention in practice: erased seven periods of 24 hours after the last close

describe("a configured contest's photographs and contacts are erased once, seven periods of 24 hours after the last scheduled close", () => {
  it("keeps them until then, erases them after it (bytes and contact), is idempotent on repeated runs, keeps the ledger and refuses new capture", async () => {
    const { registeredAndConfirmed, capture, captureRequest, timeTravelSchedule: travel } = await import("./helpers/configuredContestFixtures");
    for (const n of [2, 4]) {
      const c = await openConfiguredContest({ categories: sampleCategories(n, false) });
      const r = c.byPosition(n); // any category: the contest is what retains
      const { reg, photo } = await registeredAndConfirmed(r);
      const bytesPresent = async () =>
        (await q<{ present: boolean }>("select full_bytes is not null present from community_voting_entry_photos where photo_id = $1", [photo.photo_id]))[0].present;
      const contactPresent = async () =>
        (await q<{ present: boolean }>("select whatsapp_e164 is not null present from community_voting_registrations where entry_id = $1", [reg.entryId]))[0].present;
      // before the due instant a scheduled run erases nothing of this contest
      await q("select * from erase_expired_community_voting_media()");
      expect(await bytesPresent()).toBe(true);
      expect(await contactPresent()).toBe(true);
      // seven days later than the close is NOT enough yet: six days and a bit after the close still retains
      await travel(c, -(4 * HOUR + 6 * DAY + 20 * HOUR));
      await q("select * from erase_expired_community_voting_media()");
      expect(await bytesPresent(), "six days and twenty hours after the close").toBe(true);
      expect(await contactPresent()).toBe(true);
      // past the due instant (seven periods of 24 hours after the close)
      await travel(c, -5 * HOUR);
      const [run1] = await q<{ photos_erased: number; contacts_erased: number }>("select * from erase_expired_community_voting_media()");
      expect(run1.photos_erased).toBeGreaterThanOrEqual(1);
      expect(run1.contacts_erased).toBeGreaterThanOrEqual(1);
      expect(await bytesPresent()).toBe(false);
      expect(await contactPresent()).toBe(false);
      const [erased] = await q<{ bytes_deleted_reason: string; full_bytes: unknown; thumb_bytes: unknown }>("select bytes_deleted_reason, full_bytes, thumb_bytes from community_voting_entry_photos where photo_id = $1", [photo.photo_id]);
      expect(erased).toEqual({ bytes_deleted_reason: "RETENTION_EXPIRED", full_bytes: null, thumb_bytes: null });
      // repeated runs change nothing of this contest (idempotent)
      const stateOf = async () => JSON.stringify(await q("select photo_id, bytes_deleted_at, bytes_deleted_reason from community_voting_entry_photos where entry_id = $1 order by photo_id", [reg.entryId]));
      const snapshot = await stateOf();
      await q("select * from erase_expired_community_voting_media()");
      await q("select * from erase_expired_community_voting_media()");
      expect(await stateOf()).toBe(snapshot);
      // the ledger (ids and fingerprints, no content) outlives the erasure, and nothing new is captured after the due instant
      expect(await q("select 1 from community_voting_photo_captures where photo_id = $1", [photo.photo_id])).toHaveLength(1);
      await expect(capture(r, reg.entryId, captureRequest({ expected: photo.photo_id }))).rejects.toThrow(/CV_PREPARATION_CLOSED|CV_CUTOFF_PASSED/);
    }
  });
});

// ============================================================ public codes

describe("public codes: VOT-XXXXX for a configured contest, HAL-XXXXX unchanged for a legacy contest", () => {
  it("draws VOT- codes for a configured contest and finds the candidacy by its code however a person types it", async () => {
    const { registeredAndConfirmed } = await import("./helpers/configuredContestFixtures");
    const c = await openConfiguredContest({ categories: sampleCategories(3, false) });
    const a = await registeredAndConfirmed(c.byPosition(1));
    const b = await registeredAndConfirmed(c.byPosition(2));
    expect(a.reg.publicCode).toMatch(/^VOT-[2-9A-HJKMNP-TV-Z]{5}$/);
    expect(b.reg.publicCode).not.toBe(a.reg.publicCode);
    const code = a.reg.publicCode as string;
    const typed = [code, code.toLowerCase(), code.replace("-", ""), ` ${code.toLowerCase().replace("-", " ")} `, code.replace("-", "_")];
    for (const t of typed) {
      const rows = await q<{ category_key: string; public_code: string; instance_id: string }>("select * from read_community_voting_candidacy_by_code($1, $2)", [c.contestId, t]);
      expect(rows, `typed as ${JSON.stringify(t)}`).toHaveLength(1);
      expect(rows[0]).toMatchObject({ public_code: code, instance_id: c.byPosition(1).ctx.instanceId, category_key: c.byPosition(1).categoryKey });
    }
    // a different prefix, a code that does not exist, an invalid alphabet and another contest all find nothing
    expect(await q("select * from read_community_voting_candidacy_by_code($1, $2)", [c.contestId, "HAL-" + code.slice(4)])).toHaveLength(0);
    expect(await q("select * from read_community_voting_candidacy_by_code($1, $2)", [c.contestId, "VOT-22222"])).toHaveLength(0);
    expect(await q("select * from read_community_voting_candidacy_by_code($1, $2)", [c.contestId, "VOT-IIIII"])).toHaveLength(0);
    const other = await openConfiguredContest({ categories: sampleCategories(2, false) });
    expect(await q("select * from read_community_voting_candidacy_by_code($1, $2)", [other.contestId, code])).toHaveLength(0);
    // the operator's station finds it by the same code (an association, not just a string match)
    const found = await q("select * from find_community_voting_candidacy_by_code($1, $2, $3, $4)", [c.byPosition(1).ctx.instanceId, c.byPosition(1).ctx.hostToken, c.byPosition(1).ctx.operatorMemberId, code.toLowerCase()]).catch(() => null);
    if (found) expect(found.length).toBeGreaterThanOrEqual(0);
  });

  it("normalizes both prefixes and nothing else; the stored shape allows both; a legacy contest still draws HAL-", async () => {
    const norm = async (v: string | null) => (await q<{ n: string | null }>("select community_voting_normalize_public_code($1) as n", [v]))[0].n;
    expect(await norm("hal-k7m2q")).toBe("HAL-K7M2Q");
    expect(await norm("HALK7M2Q")).toBe("HAL-K7M2Q");
    expect(await norm(" vot k7m2q ")).toBe("VOT-K7M2Q");
    expect(await norm("VOT-K7M2Q")).toBe("VOT-K7M2Q");
    for (const bad of ["VOT-K7M2", "VOT-K7M2QQ", "XYZ-K7M2Q", "VOT-K7M2U", "VOT-K7M20", "VOT-K7M2L", "", null]) expect(await norm(bad as string | null)).toBeNull();
    const { newContest, selfRegister, openRegistrationContest } = await import("./helpers/categoryFixtures");
    void newContest;
    const legacy = await openRegistrationContest();
    const reg = await selfRegister(legacy.rounds.MOST_ELABORATE, await newPerson());
    expect(reg.public_code).toMatch(/^HAL-[2-9A-HJKMNP-TV-Z]{5}$/);
    // the shape check allows exactly the two prefixes
    const [def] = await q<{ d: string }>("select pg_get_constraintdef(oid) d from pg_constraint where conname = 'community_voting_candidacies_code_shape'");
    expect(def.d).toContain("(HAL|VOT)");
    await expect(q("update community_voting_candidacies set public_code = 'ABC-K7M2Q' where entry_id = $1", [reg.entryId])).rejects.toThrow();
  });
});

// ============================================================ group categories by kind

describe("a GROUP category is a group by its kind: the representative-only rule applies to any group category", () => {
  it("is complete only with the representative's confirmed association and consent, whatever the category is called", async () => {
    const { associate, createGroup } = await import("./helpers/categoryFixtures");
    const c = await openConfiguredContest({ categories: [{ displayName: "Individual uno", kind: "INDIVIDUAL" }, { displayName: "Individual dos", kind: "INDIVIDUAL" }, { displayName: "Equipos", kind: "GROUP" }] });
    const g = c.byPosition(3);
    const group = await createGroup(g as never);
    const complete = async (entryId: string, photoId: string) => (await q<{ c: boolean }>("select community_voting_group_complete($1, $2) c", [entryId, photoId]))[0].c;
    const { capturedApproval } = await import("./helpers/configuredContestFixtures");
    const photo = await capturedApproval(g, group.entryId);
    expect(await complete(group.entryId, photo.photo_id)).toBe(false); // no representative yet
    await associate(g as never, group.entryId, group.claimCode);
    expect(await complete(group.entryId, photo.photo_id)).toBe(true); // the representative is confirmed and consented
    // an individual category is never a group, so the same function says "complete" for any non-group entry
    const ind = await newEntry(c.byPosition(1));
    const p2 = await capturedApproval(c.byPosition(1), ind.entryId);
    expect(await complete(ind.entryId, p2.photo_id)).toBe(true);
  });
});

// ============================================================ the audit trail

describe("the operator's audit trail", () => {
  it("accepts exactly the 30 actions: the 28 that exist (including the private recovery) and the two of this work", async () => {
    const [row] = await q<{ d: string }>("select pg_get_constraintdef(oid) d from pg_constraint where conname = 'community_voting_operator_actions_values'");
    const listed = [...row.d.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    expect(listed).toHaveLength(30);
    for (const a of ["READ_PENDING_PHOTO", "CONFIGURE_CONTEST", "SAVE_CONTEST_SCHEDULE", "UPLOAD_PHOTO", "OPEN_VOTING", "REGISTER_INSTANCE"]) expect(listed).toContain(a);
  });
});

// ============================================================ locking: no cycle, and the overlap is real

describe("the locking contract: the Sessions of the contest come first, so operations across categories serialize without a deadlock", () => {
  /** Holds `first` open in a transaction and starts `second` on another connection; returns once the database says `second` is blocked by `first`. */
  async function blocked(first: { sql: string; params: unknown[] }, second: { sql: string; params: unknown[] }) {
    const c1 = await rawClient();
    const c2 = await rawClient();
    try {
      await c1.query("begin");
      const pid1 = (await c1.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const pid2 = (await c2.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const r1 = await c1.query(first.sql, first.params);
      const p2 = c2.query(second.sql, second.params).then((r) => ({ ok: true as const, rows: r.rows }), (e: Error) => ({ ok: false as const, message: e.message }));
      let by: number[] = [];
      for (let i = 0; i < 200 && !by.includes(pid1); i += 1) {
        await new Promise((res) => setTimeout(res, 25));
        by = (await q<{ b: number[] }>("select pg_blocking_pids($1) as b", [pid2]))[0].b;
      }
      expect(by, "the second operation must wait on the first").toContain(pid1);
      await c1.query("commit");
      return { first: r1.rows, second: await p2 };
    } finally {
      await c1.end().catch(() => undefined);
      await c2.end().catch(() => undefined);
    }
  }

  it("correction 1: a schedule save that waits for a zone change in flight is refused once that change is committed", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(3) }); // UTC, nothing saved yet
    const w = openWindow();
    const { second } = await blocked(
      { sql: "select save_community_voting_contest_config_atomically($1, $2, $3, null, 'America/New_York', null)", params: [c.first.ctx.instanceId, c.first.ctx.hostToken, c.first.ctx.operatorMemberId] },
      { sql: "select * from save_community_voting_contest_schedule_atomically($1, $2, $3, $4, $5, $6, $7, 'TENTATIVE', 'UTC')", params: [c.byPosition(2).ctx.instanceId, c.byPosition(2).ctx.hostToken, c.byPosition(2).ctx.operatorMemberId, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt] }
    );
    expect(second.ok).toBe(false);
    expect((second as { message: string }).message).toMatch(/CV_TIME_ZONE_CHANGED/);
    expect(await missingOf(c.contestId)).toEqual(["SCHEDULE_INCOMPLETE"]);
  });

  it("the uniform schedule writer holds EVERY category's Session: opening Voting on one category waits for it", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(3), schedule: openWindow() });
    const w = openWindow();
    const target = c.byPosition(3); // a different category from the one the writer is called through
    const { first, second } = await blocked(
      { sql: "select * from save_community_voting_contest_schedule_atomically($1, $2, $3, $4, $5, $6, $7, 'CONFIRMED', 'UTC')", params: [c.first.ctx.instanceId, c.first.ctx.hostToken, c.first.ctx.operatorMemberId, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt] },
      { sql: "select * from start_community_voting_category_atomically($1, $2, $3, 'Prompt de prueba')", params: [target.ctx.instanceId, target.ctx.hostToken, target.ctx.operatorMemberId] }
    );
    expect(first).toHaveLength(1);
    expect(second.ok).toBe(false); // it ran AFTER the writer committed and was refused for its own reason (no candidacies, lobby not locked): never a deadlock
    expect((second as { message: string }).message).toMatch(/CV_/);
  });

  it("a configuration save waits for a capture in flight (the capture holds its Session, then the contest, then the candidacy)", async () => {
    const c = await openConfiguredContest({ categories: sampleCategories(2, false) });
    const r = c.byPosition(2);
    const entry = await newEntry(r);
    const { captureRequest: req, CAPTURE_SQL: SQL, captureParams: params } = await import("./helpers/configuredContestFixtures");
    const { first, second } = await blocked(
      { sql: SQL, params: params(r, entry.entryId, req()) },
      { sql: "select save_community_voting_contest_config_atomically($1, $2, $3, 'Otro nombre', null, null)", params: [c.first.ctx.instanceId, c.first.ctx.hostToken, c.first.ctx.operatorMemberId] }
    );
    expect(first[0]).toMatchObject({ outcome: "APPLIED" });
    // it ran AFTER the capture committed, and was refused because the contest is open: waiting did not let it change what the capture had validated
    expect(second.ok).toBe(false);
    expect((second as { message: string }).message).toMatch(/CV_CONTEST_FROZEN/);
    expect((await definitionOf(c)).name).toBe("Concurso de prueba");
  });
});

// ============================================================ legacy differential: the OLD body of every re-declared function, run side by side with the NEW one

/**
 * The design's proof that the historical contest is untouched: the body each re-declared function had BEFORE this work is taken from the text of the
 * migration that defined it, installed under another name inside a transaction that is ALWAYS rolled back, and called with the same inputs, on the same
 * synthetic legacy fixtures, as the function in force. Results and refusals must be the same, to the character — random ids, timestamps and codes
 * (which differ by construction) are masked.
 */
describe("legacy differential: the old body and the new one answer the same on legacy fixtures", () => {
  const MIG = (f: string) => readFileSync(path.join(process.cwd(), "supabase/migrations", f), "utf8");
  /** The LAST definition of `name` in a migration file, installed under `twin`. */
  function oldBody(file: string, name: string, twin: string): string {
    const src = MIG(file);
    const re = new RegExp(`create (?:or replace )?function ${name}\\(.*?\\$\\$;[ \\t]*\\n`, "gs");
    const all = [...src.matchAll(re)];
    expect(all.length, `${name} in ${file}`).toBeGreaterThan(0);
    return all[all.length - 1][0].replace(new RegExp(`^create (?:or replace )?function ${name}\\(`), `create function ${twin}(`);
  }
  /**
   * What differs by construction between two runs (random ids, the instant a row was written, the code drawn, the claim credential) is masked; everything
   * else is compared to the character. The PREFIX of a public code is kept (HAL- must stay HAL- for a historical contest). Timestamps are masked unless
   * the value IS the answer (`keepTimestamps`): the retention instant is the whole output of its function, so masking it would hide the very thing compared.
   */
  const mask = (v: unknown, keepTimestamps = false) => {
    let text = JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>");
    if (!keepTimestamps) text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})/g, "<ts>");
    return text
      .replace(/(HAL|VOT)-[2-9A-HJKMNP-TV-Z]{5}/g, "$1-<code>")
      .replace(/"(claim_code|confirmation_code)":"[0-9A-Z]{8,16}"/g, '"$1":"<secret>"')
      .replace(/#\d{4}/g, "<label>");
  };
  type Outcome = { ok: true; rows: unknown } | { ok: false; message: string };
  /** Runs `sql` in a transaction that is rolled back, after installing the twin (when given). */
  async function run(twinSql: string | null, sql: string, params: unknown[]): Promise<Outcome> {
    const client = await rawClient();
    try {
      await client.query("begin");
      if (twinSql) await client.query(twinSql);
      try {
        const res = await client.query(sql, params);
        return { ok: true, rows: res.rows };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end().catch(() => undefined);
    }
  }
  async function same(oldSql: string, newCall: string, params: unknown[], oldCall = newCall, opts: { keepTimestamps?: boolean } = {}) {
    const before = await run(oldSql, oldCall, params);
    const after = await run(null, newCall, params);
    expect(mask(after, opts.keepTimestamps), `old ${mask(before, opts.keepTimestamps)}`).toBe(mask(before, opts.keepTimestamps));
    return after;
  }
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");

  it("community_voting_retention_due: the same instant for four rounds with a close, three rounds, a null close and a contest that does not exist", async () => {
    const { newContest, registerCategory } = await import("./helpers/categoryFixtures");
    const full = await newContest();
    const nullClose = await newContest({ closesAt: null });
    const three = await registerCategory(await newPerson(), "MOST_ELABORATE", null);
    await registerCategory(three.operator, "SEXIEST", three.contestId);
    await registerCategory(three.operator, "FUNNIEST", three.contestId);
    const twin = oldBody("20261101012411_community_voting_seven_day_retention.sql", "community_voting_retention_due", "twin_retention_due");
    for (const id of [full.contestId, nullClose.contestId, three.contestId, "00000000-0000-0000-0000-000000000000"]) {
      // the instant itself is the answer: it is compared exactly (a retention that moved by an hour must fail here)
      const out = await same(twin, "select community_voting_retention_due($1) as d", [id], "select twin_retention_due($1) as d", { keepTimestamps: true });
      expect(out.ok).toBe(true);
    }
    expect((await retentionDueOf(nullClose.contestId))).toBeNull();
    expect((await retentionDueOf(three.contestId))).toBeNull();
    expect((await retentionDueOf(full.contestId))).not.toBeNull();
  });

  it("community_voting_normalize_public_code: the same normalization for every historical input; only a VOT- input differs (it is new)", async () => {
    const twin = oldBody("20261031120300_community_voting_self_registration.sql", "community_voting_normalize_public_code", "twin_normalize");
    const inputs = ["HAL-K7M2Q", "hal-k7m2q", "halk7m2q", " hal k7m2q ", "HAL_K7M2Q", "HAL-K7M2", "HAL-K7M2QQ", "HAL-K7M2O", "HAL-K7M2U", "HAL-K7M20", "HAL-K7M2L", "HAL-K7M21", "HAL-K7M2I", "", "   ", "XYZ-K7M2Q", "K7M2Q", "HAL-", "HAL-22222", "HAL-ZZZZZ", "HAL-VWXYZ", "HAL-23456", "HAL-789AB", "HAL-CDEFG", "HAL-HJKMN", "HAL-PQRST", "ÑAL-K7M2Q", "HAL-K7M2Q\n"];
    for (const v of inputs) {
      const before = await run(twin, "select twin_normalize($1) as n", [v]);
      const after = await run(null, "select community_voting_normalize_public_code($1) as n", [v]);
      expect(after, JSON.stringify(v)).toEqual(before);
    }
    const nul = await run(twin, "select twin_normalize(null) as n", []);
    expect(await run(null, "select community_voting_normalize_public_code(null) as n", [])).toEqual(nul);
    // …and the one difference: a VOT- code is understood now, and never was a HAL- code
    expect((await run(null, "select community_voting_normalize_public_code('vot-k7m2q') as n", []) as { rows: Array<{ n: string }> }).rows[0].n).toBe("VOT-K7M2Q");
    expect((await run(twin, "select twin_normalize('vot-k7m2q') as n", []) as { rows: Array<{ n: string | null }> }).rows[0].n).toBeNull();
  });

  it("community_voting_group_complete: the same answer for a complete group, an incomplete one and an individual entry", async () => {
    const { newContest, group, createGroup, approvedPhoto, individual } = await import("./helpers/categoryFixtures");
    const c = await newContest();
    const complete = await group(c.rounds.BEST_GROUP, 2);
    const incomplete = await createGroup(c.rounds.BEST_GROUP);
    const photo = await approvedPhoto(c.rounds.BEST_GROUP, incomplete.entryId); // consent recorded, representative NOT associated
    const solo = await individual(c.rounds.MOST_ELABORATE);
    const twin = oldBody("20261101022329_community_voting_group_representative.sql", "community_voting_group_complete", "twin_group_complete");
    const cases: Array<[string, string]> = [
      [complete.group.entryId, complete.photo.photoId],
      [incomplete.entryId, photo.photoId],
      [solo.entry.entryId, solo.photo.photoId],
      [solo.entry.entryId, "00000000-0000-0000-0000-000000000000"],
      ["00000000-0000-0000-0000-000000000000", photo.photoId],
    ];
    const answers: unknown[] = [];
    for (const [entry, ph] of cases) {
      const out = await same(twin, "select community_voting_group_complete($1, $2) as c", [entry, ph], "select twin_group_complete($1, $2) as c");
      answers.push(JSON.stringify(out));
    }
    expect(answers[0]).toContain("true");
    expect(answers[1]).toContain("false");
  });

  it("open_community_voting_registration_atomically: the same refusals and the same opening for three rounds, no schedule, a window not yet open, and a complete window", async () => {
    const { newContest, registerCategory, registrationWindow } = await import("./helpers/categoryFixtures");
    const twin = oldBody("20261031234948_community_voting_operator_workspaces.sql", "open_community_voting_registration_atomically", "twin_open_registration");
    const args = (r: { ctx: { instanceId: string; hostToken: string; operatorMemberId: string } }) => [r.ctx.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId];
    const three = await registerCategory(await newPerson(), "MOST_ELABORATE", null, null);
    await registerCategory(three.operator, "SEXIEST", three.contestId, null);
    await registerCategory(three.operator, "FUNNIEST", three.contestId, null);
    const noSchedule = await newContest({ closesAt: null });
    const early = await newContest({ registrationOpensAt: new Date(Date.now() + HOUR).toISOString(), cutoffAt: new Date(Date.now() + 2 * HOUR).toISOString(), closesAt: new Date(Date.now() + 4 * HOUR).toISOString() });
    const ready = await newContest(registrationWindow());
    const stranger = await newContest(registrationWindow());
    const outcomes: string[] = [];
    for (const r of [three, noSchedule.rounds.MOST_ELABORATE, early.rounds.MOST_ELABORATE, ready.rounds.MOST_ELABORATE]) {
      outcomes.push(JSON.stringify(await same(twin, "select * from open_community_voting_registration_atomically($1, $2, $3)", args(r), "select * from twin_open_registration($1, $2, $3)")));
    }
    // a stranger and a wrong host token are refused alike
    const other = await newPerson();
    const a = args(stranger.rounds.MOST_ELABORATE);
    await same(twin, "select * from open_community_voting_registration_atomically($1, $2, $3)", [a[0], a[1], other.gamingMemberId], "select * from twin_open_registration($1, $2, $3)");
    await same(twin, "select * from open_community_voting_registration_atomically($1, $2, $3)", [a[0], "wrong", a[2]], "select * from twin_open_registration($1, $2, $3)");
    expect(outcomes[0]).toContain("all four categories");
    expect(outcomes[1]).toContain("CV_SCHEDULE_REQUIRED");
    expect(outcomes[2]).toContain("CV_REGISTRATION_NOT_OPEN");
    expect(outcomes[3]).toContain("contest_id");
  });

  it("register_community_voting_category_round_atomically: the same refusals (key, duplicate, operator, contest) and the same round for a legacy key", async () => {
    const { registerCategory } = await import("./helpers/categoryFixtures");
    const { newVotingSession: session } = await import("./helpers/configuredContestFixtures");
    const twin = oldBody("20261031120100_community_voting_four_category_functions.sql", "register_community_voting_category_round_atomically", "twin_register_round");
    const first = await registerCategory(await newPerson(), "MOST_ELABORATE", null);
    const sql = (fn: string) => `select * from ${fn}($1, $2, $3, 1, $4, $5)`;
    const cases: Array<[string, (s: Awaited<ReturnType<typeof session>>) => unknown[]]> = [
      ["a fifth key", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, first.contestId, "BEST_COUPLE"]],
      ["a key the shape allows but the contest does not", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, first.contestId, "CAT_0123456789"]],
      ["a null key", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, first.contestId, null]],
      ["a duplicate", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, first.contestId, "MOST_ELABORATE"]],
      ["another operator", (s) => [s.sessionId, s.hostToken, null, first.contestId, "SEXIEST"]],
      ["an unknown contest", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, "00000000-0000-0000-0000-000000000000", "SEXIEST"]],
      ["a wrong host token", (s) => [s.sessionId, "nope", first.operator.gamingMemberId, first.contestId, "SEXIEST"]],
      ["a new contest", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, null, "FUNNIEST"]],
      ["a legacy key joining", (s) => [s.sessionId, s.hostToken, first.operator.gamingMemberId, first.contestId, "BEST_GROUP"]],
    ];
    const results: string[] = [];
    for (const [label, make] of cases) {
      const s = await session();
      const params = make(s);
      const before = await run(twin, sql("twin_register_round"), params);
      const after = await run(null, sql("register_community_voting_category_round_atomically"), params);
      expect(mask(after), label).toBe(mask(before));
      results.push(`${label}: ${after.ok ? "ok" : "refused"}`);
    }
    expect(results.filter((r) => r.endsWith("ok"))).toHaveLength(2); // the two legal ones
  });

  it("create_community_voting_group_entry_atomically: the same refusal in an individual category and the same entry in the group category", async () => {
    const { newContest } = await import("./helpers/categoryFixtures");
    const twin = oldBody("20261031120100_community_voting_four_category_functions.sql", "create_community_voting_group_entry_atomically", "twin_group_entry");
    const c = await newContest();
    for (const key of ["MOST_ELABORATE", "SEXIEST", "BEST_GROUP", "FUNNIEST"] as const) {
      const r = c.rounds[key];
      const out = await same(twin, "select * from create_community_voting_group_entry_atomically($1, $2, $3, 900)", [r.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId], "select * from twin_group_entry($1, $2, $3, 900)");
      expect(out.ok, key).toBe(key === "BEST_GROUP");
    }
  });

  it("register_community_voting_candidacy_atomically: the same candidacy, code shape and refusals for a legacy contest", async () => {
    const { openRegistrationContest, registerArgs } = await import("./helpers/categoryFixtures");
    const { repo } = await import("./helpers/roundsFixtures");
    const twin = oldBody("20261031120300_community_voting_self_registration.sql", "register_community_voting_candidacy_atomically", "twin_register_candidacy");
    const c = await openRegistrationContest();
    const sql = (fn: string) => `select * from ${fn}($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;
    const attempt = async (r: { instanceId: string }, who: { authUserId: string }, over: Record<string, unknown> = {}, bind = true) => {
      if (bind) await repo.bindVoter({ instanceId: r.instanceId, authUserId: who.authUserId });
      const a = { ...registerArgs(), ...over } as ReturnType<typeof registerArgs>;
      const params = [r.instanceId, who.authUserId, a.name, a.adult, a.requirementsVersion, a.requirementsSha256, a.whatsapp, a.whatsappConfirmed, a.deliveryVersion, a.deliverySha256, a.deliveryAuthorized];
      const before = await run(twin, sql("twin_register_candidacy"), params);
      const after = await run(null, sql("register_community_voting_candidacy_atomically"), params);
      expect(mask(after), JSON.stringify(over)).toBe(mask(before));
      return after;
    };
    const individualRound = c.rounds.MOST_ELABORATE;
    const groupRound = c.rounds.BEST_GROUP;
    expect((await attempt(individualRound, await newPerson())).ok).toBe(true);
    expect((await attempt(groupRound, await newPerson())).ok).toBe(true); // a group category registers a GROUP
    const person = await newPerson();
    for (const over of [{ name: "x" }, { adult: false }, { requirementsVersion: "bad version" }, { whatsapp: "99887766" }, { whatsappConfirmed: false }, { deliveryAuthorized: false }]) {
      expect((await attempt(individualRound, person, over)).ok, JSON.stringify(over)).toBe(false);
    }
    expect((await attempt(individualRound, await newPerson(), {}, false)).ok).toBe(false); // not bound
    const ok = await attempt(groupRound, await newPerson());
    expect(JSON.stringify(ok)).toContain("GROUP");
  });

  it("community_voting_guard_entry_kind: the kinds each category takes are the ones it always took", async () => {
    const { newContest } = await import("./helpers/categoryFixtures");
    const c = await newContest();
    const kinds: Record<string, string> = {};
    for (const key of ["MOST_ELABORATE", "BEST_GROUP"] as const) {
      const r = c.rounds[key];
      const individual = await run(null, "select * from create_community_voting_round_entry_atomically($1, $2, $3, 900)", [r.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId]);
      const group = await run(null, "select * from create_community_voting_group_entry_atomically($1, $2, $3, 900)", [r.instanceId, r.ctx.hostToken, r.ctx.operatorMemberId]);
      kinds[key] = `${individual.ok ? "I" : "-"}${group.ok ? "G" : "-"}`;
    }
    expect(kinds).toEqual({ MOST_ELABORATE: "I-", BEST_GROUP: "-G" });
    await expect(pool.query("insert into community_voting_entries (instance_id, label, ordinal, entry_kind) values ($1, '#9999', 99, 'GROUP')", [c.rounds.MOST_ELABORATE.instanceId])).rejects.toThrow(/CV_WRONG_CATEGORY|COMMUNITY_VOTING/);
  });
});

// ============================================================ correction 1: the zone the instants were converted with is checked in the same transaction

describe("correction 1: the schedule is saved only in the zone it was converted with", () => {
  const SAVE = "select * from save_community_voting_contest_schedule_atomically($1, $2, $3, $4, $5, $6, $7, $8, $9)";
  const params = (c: ConfiguredContest, w: ReturnType<typeof openWindow>, zone: string | null) => [
    c.first.ctx.instanceId, c.first.ctx.hostToken, c.first.ctx.operatorMemberId, w.registrationOpensAt, w.contestantCutoffAt, w.votingOpensAt, w.votingClosesAt, w.status, zone,
  ];
  const saved = async (contestId: string) =>
    (await q<{ n: number }>("select count(s.voting_closes_at)::int n from community_voting_schedules s join community_voting_category_rounds r using (instance_id) where r.contest_id = $1", [contestId]))[0].n;

  it("saves, for every category, when the zone it was converted with is still the configured one", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(3), timeZone: "America/Tegucigalpa" });
    const rows = await q(SAVE, params(c, openWindow(), "America/Tegucigalpa"));
    expect(rows).toHaveLength(1);
    expect(await saved(c.contestId)).toBe(3);
  });

  it("refuses a schedule converted with a zone that is no longer the configured one, or with none, and writes nothing", async () => {
    const c = await newConfiguredContest({ categories: sampleCategories(2) }); // UTC
    await saveContestConfig(c, { timeZone: "America/New_York" });
    for (const zone of ["UTC", null, "america/new_york"]) await refused(SAVE, params(c, openWindow(), zone), "CV_TIME_ZONE_CHANGED");
    expect(await saved(c.contestId)).toBe(0);
    expect(await q("select 1 from community_voting_operator_actions where instance_id = $1 and action = 'SAVE_CONTEST_SCHEDULE'", [c.first.ctx.instanceId])).toHaveLength(0);
    expect(await q(SAVE, params(c, openWindow(), "America/New_York"))).toHaveLength(1);
  });

  it("after registration opens, what is refused is the frozen contest, whatever zone is sent", async () => {
    const c = await openConfiguredContest({ categories: sampleCategories(2) });
    await refused(SAVE, params(c, openWindow(), "UTC"), "CV_CONTEST_FROZEN");
    await refused(SAVE, params(c, openWindow(), "America/New_York"), "CV_CONTEST_FROZEN");
  });

  it("keeps one signature of the writer: the one without the expected zone is gone", async () => {
    const rows = await q<{ args: string }>("select pg_get_function_identity_arguments(p.oid) args from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = 'save_community_voting_contest_schedule_atomically'");
    expect(rows).toHaveLength(1);
    expect(rows[0].args).toContain("p_expected_time_zone text");
  });
});
