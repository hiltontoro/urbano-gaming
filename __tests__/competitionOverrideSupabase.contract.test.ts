import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type BuiltTeam, type Person } from "./helpers/lifetimeContract";
import { GET as roundsGet, POST as roundsPost } from "../app/api/gaming/competitions/[competitionId]/rounds/route";
import { GET as overrideGet, POST as overridePost } from "../app/api/gaming/competitions/override/route";

/**
 * Founder decision 2026-12-12, against a real (disposable, local-only) database and the real route handlers: escalation, the hold on both teams,
 * URBANO's override with stored proof, reopening a finished tournament, and the organizer's 48-hour correction window.
 */
const h = createHarness("override");
process.env.NEXT_PUBLIC_SUPABASE_URL = h.supabaseUrl;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = h.anonKey;
process.env.SUPABASE_SERVICE_ROLE_KEY = h.serviceKey;
process.env.COMPETITIONS_SCHEMA_READY = "true";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
const proof = [{ name: "planilla.jpg", type: "image/jpeg", data: JPEG }];
const tokens = new Map<string, string>();
async function call(person: Person, method: "GET" | "POST", url: string, body?: unknown) {
  let token = tokens.get(person.gamingMemberId);
  if (!token) tokens.set(person.gamingMemberId, (token = await h.tokenFor(person)));
  const request = new Request(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const rounds = url.match(/competitions\/([0-9a-f-]{36})\/rounds/);
  const response = rounds
    ? await (method === "GET" ? roundsGet : roundsPost)(request, { params: { competitionId: rounds[1] } })
    : await (method === "GET" ? overrideGet : overridePost)(request);
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null, text };
}

let cid = "", host: Person, urbano: Person, stranger: Person, today = "";
const teamOf = new Map<string, BuiltTeam>();
const rounds = () => `/api/gaming/competitions/${cid}/rounds`;
const matchUrl = (id: string) => `${rounds()}?match=${id}`;
const view = async (who: Person) => (await call(who, "GET", rounds())).json;
const matchAt = async (round: number, number: number) => (await view(host)).matches.find((m: any) => m.round === round && m.number === number);
const state = async () => (await h.compRepo.getCompetitionById(cid))!.state;
const report = (team: BuiltTeam, a: number, b: number) => ({ teamAScore: a, teamBScore: b, shootoutWinner: null, participantIds: team.everyone.map((p) => p.gamingMemberId) });
async function send(who: Person, matchId: string, body: unknown, status = 200) {
  const res = await call(who, "POST", matchUrl(matchId), body);
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
}
async function play(matchId: string, a: string, b: string) {
  await send(teamOf.get(a)!.captain, matchId, report(teamOf.get(a)!, 2, 1));
  await send(teamOf.get(b)!.captain, matchId, report(teamOf.get(b)!, 2, 1));
}
const date = (matchId: string) => send(host, matchId, { dateAction: "ASSIGN", matchDate: today });
/** A committed change as the database owner with row triggers off (the harness's own rawTransaction always rolls back). */
async function asOwner(statement: string, params: unknown[]) {
  const db = new Client({ connectionString: h.dbUrl, statement_timeout: 60_000 });
  await db.connect();
  try {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    const done = await db.query(statement, params);
    await db.query("commit");
    return done.rowCount;
  } finally {
    await db.end();
  }
}
const override = (who: Person, matchId: string, body: Record<string, unknown>) => call(who, "POST", "/api/gaming/competitions/override", { competitionId: cid, matchId, ...body });
const flip = { score: { teamAScore: 0, teamBScore: 3, shootoutWinner: null }, reason: "The signed sheet shows 0-3" };

beforeAll(async () => {
  const competition = await h.setUpCompetition("Override", { format: "SOCCER_6V6", structure: { kind: "KNOCKOUT", teamCount: 4 } });
  cid = competition.competitionId;
  host = competition.organizer;
  const entries: string[] = [];
  const teams: BuiltTeam[] = [];
  for (let i = 0; i < 4; i++) {
    const team = await h.buildTeam(`Ovr${i}`, 6);
    const { entryId } = await h.enterTeam(competition, team);
    await h.rosterUp(entryId, team.captain, competition, team.everyone);
    teamOf.set(entryId, team);
    entries.push(entryId);
    teams.push(team);
  }
  await h.approveEntries(competition, ...entries);
  await h.passDeadline(cid);
  await h.one("freeze_lifetime_competition_entries_atomically", { p_competition_id: cid, p_organizer_gaming_member_id: host.gamingMemberId });
  urbano = await h.makeOperator("Override URBANO");
  stranger = await h.newPerson("Override Stranger");
  // The test organizer is created as an operator; here they must be only the organizer.
  expect(await asOwner("delete from authority_grants where gaming_member_id = $1", [host.gamingMemberId])).toBe(1);
  today = (await h.rawQuery<{ d: string }>("select to_char((now() at time zone 'America/Costa_Rica')::date, 'YYYY-MM-DD') as d"))[0].d;
  expect((await call(host, "POST", rounds(), { draw: true })).status).toBe(200);
}, 300_000);

afterAll(async () => { await h.cleanup(); }, 120_000);

describe("URBANO override against the database", () => {
  let first = "", second = "", final = "";

  it("escalates a disagreement and takes it away from the organizer", async () => {
    const [m1, m2] = [await matchAt(1, 1), await matchAt(1, 2)];
    first = m1.id; second = m2.id; final = (await matchAt(2, 1)).id;
    await date(first);
    await send(teamOf.get(m1.A)!.captain, first, report(teamOf.get(m1.A)!, 2, 0));
    await send(teamOf.get(m1.B)!.captain, first, report(teamOf.get(m1.B)!, 0, 2));
    await send(urbano, first, { escalate: true, reason: "not the organizer" }, 409);
    await send(host, first, { escalate: true, reason: "No sheet" });
    expect((await matchAt(1, 1)).status).toBe("ESCALATED");
    await send(host, first, { selectedReport: "A", reason: "too late" }, 409);
    await date(second);
    await play(second, m2.A, m2.B);
  }, 120_000);

  it("is closed to everyone who is not URBANO, and the list and the files too", async () => {
    for (const who of [host, stranger, teamOf.get((await matchAt(1, 1)).A)!.captain]) {
      expect((await override(who, first, { preview: true, ...flip })).status).toBe(404);
      expect((await call(who, "GET", "/api/gaming/competitions/override")).status).toBe(404);
    }
    const listed = (await call(urbano, "GET", "/api/gaming/competitions/override")).json.competitions.find((c: any) => c.competitionId === cid);
    expect(listed).toMatchObject({ escalated: 1, state: "TEAM_REGISTRATION_OPEN" });
  });

  it("saves nothing without proof or on a preview, and then saves the decision with its file", async () => {
    const before = await view(host);
    expect((await override(urbano, first, { preview: true, ...flip })).json).toEqual({ status: "PREVIEW", voided: [] });
    expect((await override(urbano, first, { ...flip, confirmVoid: [] })).status).toBe(409);
    expect((await override(urbano, first, { ...flip, confirmVoid: [], proof: [{ name: "x.jpg", type: "image/jpeg", data: Buffer.from("<html>").toString("base64") }] })).status).toBe(409);
    expect(await view(host)).toEqual(before);
    expect((await override(urbano, first, { ...flip, confirmVoid: [], proof })).status).toBe(200);
    const after = await view(host);
    expect(after.overrides).toHaveLength(1);
    expect(after.overrides[0]).toMatchObject({ reason: flip.reason, proof: ["planilla.jpg"], voided: [] });
    const url = `/api/gaming/competitions/override?competition=${cid}&override=${after.overrides[0].id}&file=1`;
    const file = await call(urbano, "GET", url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toContain("attachment");
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await call(host, "GET", url)).status).toBe(404);
  }, 60_000);

  it("finishes the cup, then reopens it when an override changes a semifinal winner", async () => {
    const f = await matchAt(2, 1);
    await date(final);
    await play(final, f.A, f.B);
    expect(await state()).toBe("COMPLETE");
    expect((await matchAt(2, 1)).status).toBe("CLOSED");
    const target = await matchAt(1, 2);
    const preview = (await override(urbano, second, { preview: true, ...flip })).json;
    expect(preview.voided.map((m: any) => m.id)).toEqual([final]);
    const unconfirmed = await override(urbano, second, { ...flip, proof, confirmVoid: [] });
    expect(unconfirmed.status).toBe(409);
    expect(await state()).toBe("COMPLETE");
    expect((await override(urbano, second, { ...flip, proof, confirmVoid: [final] })).status).toBe(200);
    expect(await state()).toBe("TEAM_REGISTRATION_OPEN");
    const reopened = await view(host);
    expect(reopened.champion).toBeNull();
    expect((await matchAt(2, 1))).toMatchObject({ B: target.B, status: "OPEN" });
    expect(reopened.overrides).toHaveLength(2);
    await date(final);
    const again = await matchAt(2, 1);
    await play(final, again.A, again.B);
    expect(await state()).toBe("COMPLETE");
  }, 120_000);

  it("lets the organizer correct for 48 hours after the final and not after, while URBANO still can", async () => {
    const correct = { correctedScore: { teamAScore: 4, teamBScore: 1, shootoutWinner: null }, reason: "Typo" };
    expect((await matchAt(2, 1)).correctable).toBe(true);
    await send(host, final, correct);
    // The history is append-only; only inside this test is its clock moved back.
    expect(await asOwner("update tournament_round_revisions set recorded_at = recorded_at - interval '49 hours' where competition_id = $1", [cid])).toBeGreaterThan(0);
    expect((await matchAt(2, 1)).correctable).toBe(false);
    await send(host, final, correct, 409);
    // And the database refuses it on its own, even from the server's key with a current token.
    const ctx = (await h.rawQuery<{ c: any }>("select tournament_round_context($1, $2) as c", [cid, host.gamingMemberId]))[0].c;
    expect(ctx.correctionOpen).toBe(false);
    const forced = await h.service.rpc("save_tournament_round", { p_id: cid, p_actor: host.gamingMemberId, p_token: ctx.token, p_action: "CORRECT", p_snapshot: ctx.season });
    expect(forced.data).toBe(false);
    // Nor may the organizer use the override's own function, with or without a file.
    const posing = await h.service.rpc("save_tournament_override", { p_id: cid, p_actor: host.gamingMemberId, p_token: ctx.token, p_override: crypto.randomUUID(), p_snapshot: ctx.season, p_proofs: proof });
    expect(posing.data).toBe(false);
    const smuggled = await h.service.rpc("save_tournament_round", { p_id: cid, p_actor: host.gamingMemberId, p_token: ctx.token, p_action: "OVERRIDE", p_snapshot: ctx.season });
    expect(smuggled.data).toBe(false);
    expect((await override(urbano, final, { ...flip, proof, confirmVoid: [] })).status).toBe(200);
    expect(await state()).toBe("COMPLETE");
  }, 120_000);

  it("keeps the override function and the proof table away from browsers and from the ordinary save", async () => {
    const browser = await h.authenticatedClient();
    for (const name of ["save_tournament_override", "list_tournaments_for_override", "tournament_override_proof", "tournament_round_context_base"]) {
      expect((await browser.rpc(name, {})).error).not.toBeNull();
    }
    expect((await browser.from("tournament_override_proofs").select("*")).error).not.toBeNull();
    expect((await h.service.from("tournament_override_proofs").select("*")).error).not.toBeNull();
    const [{ n }] = await h.rawQuery<{ n: number }>("select count(*)::int as n from tournament_override_proofs where competition_id = $1", [cid]);
    expect(n).toBe(3);
  });

  it("deletes the proof files 30 days after the tournament ended and keeps the written history", async () => {
    const kept = async () => (await h.rawQuery<{ n: number }>("select count(*)::int as n from tournament_override_proofs where competition_id = $1", [cid]))[0].n;
    const age = (interval: string) => asOwner(`update tournament_round_revisions set recorded_at = recorded_at - interval '${interval}' where competition_id = $1`, [cid]);
    const purge = () => h.rawQuery("select purge_expired_tournament_proofs()");
    // The final was 49 hours ago by now, so 27 more days make it a little over 29.
    await age("27 days");
    await purge();
    expect(await kept()).toBe(3);
    // Past 30 days: the two files from before the end go; the one attached about 28 days ago, after the end, has its own 30 days.
    await age("1 day");
    await purge();
    expect(await kept()).toBe(1);
    const after = await view(host);
    expect(after.overrides.map((o: any) => o.filesDeleted)).toEqual([true, true, false]);
    expect(after.overrides[0]).toMatchObject({ reason: flip.reason, proof: ["planilla.jpg"] });
    const url = (entry: number) => `/api/gaming/competitions/override?competition=${cid}&override=${after.overrides[entry].id}&file=1`;
    expect((await call(urbano, "GET", url(0))).status).toBe(404);
    expect((await call(urbano, "GET", url(2))).status).toBe(200);
    await age("2 days");
    await purge();
    expect(await kept()).toBe(0);
    expect((await view(host)).overrides).toHaveLength(3);
  }, 120_000);

  it("runs the deletion on a schedule that only the database can call", async () => {
    const jobs = await h.rawQuery("select schedule, active from cron.job where jobname = 'tournament-proof-thirty-day-retention'");
    expect(jobs).toEqual([{ schedule: "23 * * * *", active: true }]);
    expect((await h.service.rpc("purge_expired_tournament_proofs")).error).not.toBeNull();
    expect((await (await h.authenticatedClient()).rpc("purge_expired_tournament_proofs")).error).not.toBeNull();
  });
});
