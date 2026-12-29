import { randomUUID } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { consent, createGroup, createMember, newContest, type CatRound } from "./helpers/categoryFixtures";
import { jpeg, photoArgs, pool, q, repo, serviceKey, sleep, supabaseUrl, type Person } from "./helpers/roundsFixtures";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { testUsername } from "./helpers/testUsername";

/**
 * Private recovery of the current pending photograph — the REAL server's half: a real Next production build, its real runtime, real local Postgres
 * and a real local Auth service (the isolated loopback stack). Nothing here is a double: the bearer is a genuine access token the Auth service
 * issued, the Gaming Member is resolved from it by the server, and the designated operator and the host token are compared by the database.
 *
 * What it pins: the route answers ONLY the designated operator holding the Session's host token (a restored copy of the credentials, a valid
 * account that is not the operator, another contest's operator and a revoked designation are all refused); every response is private and
 * uncacheable; every refusal AFTER authority is the same bytes as the public route's own "no such photograph" (so the answer is no oracle for
 * a foreign, replaced, hidden, withdrawn, decided or closed candidacy); the public photograph route keeps refusing pending photographs; and the
 * audit trail records each attempt without the picture, a contact or a credential. Every identity, photograph and time is synthetic.
 */
requireLocalSupabase(supabaseUrl);
const anonKey = process.env.SUPABASE_ANON_KEY;
if (!anonKey) throw new Error("SUPABASE_ANON_KEY is required.");
vi.setConfig({ testTimeout: 240_000, hookTimeout: 1_200_000 });

const ROOT = process.cwd();
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const BUILD_ID = path.join(ROOT, ".next", "BUILD_ID");
const service = createClient(supabaseUrl, serviceKey as string, { auth: { persistSession: false, autoRefreshToken: false } });
const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });

// ---------------------------------------------------------------- the production build and server (the same recipe as the runtime contract)

const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: process.env.HOME, NEXT_TELEMETRY_DISABLED: "1", ...extra }) as unknown as NodeJS.ProcessEnv;

function newestSourceMtime(): number {
  let newest = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else newest = Math.max(newest, statSync(full).mtimeMs);
    }
  };
  for (const dir of ["lib", "app"]) walk(path.join(ROOT, dir));
  for (const file of ["package.json", "next.config.mjs", "next.config.cjs", "tsconfig.json"]) if (existsSync(path.join(ROOT, file))) newest = Math.max(newest, statSync(path.join(ROOT, file)).mtimeMs);
  return newest;
}
function ensureProductionBuild() {
  if (existsSync(BUILD_ID) && statSync(BUILD_ID).mtimeMs >= newestSourceMtime()) return;
  const built = spawnSync(process.execPath, [NEXT_BIN, "build"], { cwd: ROOT, env: cleanEnv(), encoding: "utf8", timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
  if (built.status !== 0) throw new Error(`next build failed (exit ${built.status}): ${String(built.stdout).split("\n").slice(-12).join("\n")}\n${String(built.stderr).slice(-600)}`);
}
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
let child: ChildProcess | null = null;
let base = "";
async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: cleanEnv({ SUPABASE_URL: supabaseUrl as string, SUPABASE_SERVICE_ROLE_KEY: serviceKey as string, SUPABASE_ANON_KEY: anonKey as string }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(`${base}/api/gaming/config`)).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error("the production server did not start");
}
beforeAll(async () => {
  ensureProductionBuild();
  await startServer();
});
afterAll(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise<void>((resolve) => child!.once("exit", () => resolve()));
    child.kill("SIGTERM");
    await Promise.race([exited, sleep(10_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await pool.end();
});

// ---------------------------------------------------------------- real accounts

interface Real extends Person {
  token: string;
}
/** A real local Auth user with a confirmed email, a genuine access token and (unless asked otherwise) a Gaming Member. */
async function realPerson(opts: { member?: boolean } = {}): Promise<Real> {
  const password = `Pw-${randomUUID()}`;
  const email = `recovery-${randomUUID()}@example.invalid`;
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("user not created");
  const signedIn = await anon.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("sign-in failed");
  let gamingMemberId: string | null = null;
  if (opts.member !== false) {
    const [row] = await q<{ gaming_member_id: string }>("insert into gaming_members (auth_user_id, display_name) values ($1, $2) returning gaming_member_id", [created.data.user.id, testUsername("Synthetic")]);
    gamingMemberId = row.gaming_member_id;
  }
  return { authUserId: created.data.user.id, gamingMemberId, token: signedIn.data.session.access_token };
}

// ---------------------------------------------------------------- the world and the calls

let seed = 191_000;
const thumbOf = (s: number) => jpeg(s + 1000, 200);
const route = (instanceId: string, tail: string) => `/api/gaming/community-voting/rounds/${instanceId}${tail}`;
async function pending(r: CatRound) {
  const entry = await repo.createRoundEntry(r.ctx);
  const s = seed++;
  const photo = await repo.uploadEntryPhoto({ ...r.ctx, entryId: entry.entryId, ...photoArgs(s) });
  return { entry, entryId: entry.entryId, photoId: photo.photoId, seed: s };
}
const aliasOf = async (entryId: string) => String((await q<{ label: string }>("select label from community_voting_entries where entry_id = $1", [entryId]))[0].label).replace(/^#/, "");

interface Who {
  token?: string | null;
  hostToken?: string | null;
}
interface Answer {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}
async function recover(r: CatRound, entryId: string, body: unknown, who: Who): Promise<Answer> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (who.token) headers.authorization = `Bearer ${who.token}`;
  if (who.hostToken) headers["x-host-token"] = who.hostToken;
  const res = await fetch(`${base}${route(r.instanceId, `/operator/entries/${entryId}/photo/recovery`)}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, text, json };
}
const publicPhoto = async (instanceId: string, alias: string, variant: string) => {
  const res = await fetch(`${base}${route(instanceId, `/photos/${alias}?v=${variant}`)}`);
  return { status: res.status, text: Buffer.from(await res.arrayBuffer()).toString("utf8"), headers: res.headers };
};
const auditCount = async (instanceId: string) => Number((await q<{ n: string }>("select count(*) n from community_voting_operator_actions where instance_id = $1 and action = 'READ_PENDING_PHOTO'", [instanceId]))[0].n);
const asOperator = (op: Real, r: CatRound): Who => ({ token: op.token, hostToken: r.ctx.hostToken });
const sameBytes = (a: Answer, b: Answer) => a.status === b.status && a.text === b.text && ["cache-control", "content-type", "x-content-type-options", "content-length"].every((h) => a.headers.get(h) === b.headers.get(h));

async function adminTransaction(statements: Array<[string, unknown[]?]>, tables: string[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    for (const t of tables) await c.query(`alter table ${t} disable trigger user`);
    for (const [sql, params] of statements) await c.query(sql, params ?? []);
    for (const t of tables) await c.query(`alter table ${t} enable trigger user`);
    await c.query("commit");
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------- the pins

describe("a real server answers the designated operator, privately, with the thumbnail of the current pending photograph", () => {
  it("serves exactly the thumbnail in PENDING_CONSENT and PENDING_REVIEW, with a private, uncacheable, headerless-of-identity response", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.MOST_ELABORATE;
    const consentPending = await pending(r);
    const reviewPending = await pending(r);
    await repo.recordEntryConsent({ ...r.ctx, entryId: reviewPending.entryId, photoId: reviewPending.photoId, ...consent });

    for (const cand of [consentPending, reviewPending]) {
      const res = await recover(r, cand.entryId, { photoId: cand.photoId }, asOperator(operator, r));
      expect(res.status).toBe(200);
      expect(Object.keys(res.json).sort()).toEqual(["contentType", "photoId", "thumbnailBase64"]);
      expect(res.json.photoId).toBe(cand.photoId);
      expect(res.json.contentType).toBe("image/jpeg");
      expect(Buffer.from(res.json.thumbnailBase64, "base64").equals(thumbOf(cand.seed))).toBe(true);
      expect(res.json.thumbnailBase64).not.toMatch(/\s/);
      // private and uncacheable, nothing that identifies or re-serves it
      const cacheControl = res.headers.get("cache-control") ?? "";
      expect(cacheControl).toContain("no-store");
      expect(cacheControl).toContain("private");
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      for (const h of ["etag", "last-modified", "set-cookie", "location", "content-disposition", "access-control-allow-origin", "link"]) expect(res.headers.get(h), h).toBeNull();
      // never the original, a credential or an id of the operator in the answer
      expect(res.text).not.toContain(jpeg(cand.seed, 2000).toString("base64").slice(1500, 1564)); // deep inside the original's body: the headers of the synthetic JPEGs are shared
      expect(res.text).not.toContain(r.ctx.hostToken);
      expect(res.text).not.toContain(String(operator.gamingMemberId));
    }
  });

  it("is POST only: the same address read with GET is refused and serves nothing", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.SEXIEST;
    const cand = await pending(r);
    const res = await fetch(`${base}${route(r.instanceId, `/operator/entries/${cand.entryId}/photo/recovery`)}?photoId=${cand.photoId}`, {
      headers: { authorization: `Bearer ${operator.token}`, "x-host-token": r.ctx.hostToken },
    });
    expect(res.status).toBe(405);
    expect(await res.text()).not.toContain(thumbOf(cand.seed).toString("base64").slice(0, 32));
  });

  it("follows the database at once, with no restart and no cache: a replacement or a decision closes the old answer immediately", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.FUNNIEST;
    const cand = await pending(r);
    const who = asOperator(operator, r);
    expect((await recover(r, cand.entryId, { photoId: cand.photoId }, who)).status).toBe(200);
    const s2 = seed++;
    const second = await repo.uploadEntryPhoto({ ...r.ctx, entryId: cand.entryId, ...photoArgs(s2) });
    const stale = await recover(r, cand.entryId, { photoId: cand.photoId }, who);
    expect(stale.status).toBe(404);
    const fresh = await recover(r, cand.entryId, { photoId: second.photoId }, who);
    expect(fresh.status).toBe(200);
    expect(Buffer.from(fresh.json.thumbnailBase64, "base64").equals(thumbOf(s2))).toBe(true);
    await repo.recordEntryConsent({ ...r.ctx, entryId: cand.entryId, photoId: second.photoId, ...consent });
    await repo.decideEntryPhoto({ ...r.ctx, entryId: cand.entryId, photoId: second.photoId, decision: "APPROVED" });
    expect((await recover(r, cand.entryId, { photoId: second.photoId }, who)).status).toBe(404);
  });
});

describe("authority — the session, the CURRENT designation of this category and the host credential, all three, at the server", () => {
  it("refuses each missing or wrong element with the status it always had, and says nothing about the candidacy", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.MOST_ELABORATE;
    const cand = await pending(r);
    const stranger = await realPerson(); // a valid account and a Gaming Member — just not this contest's operator
    const noProfile = await realPerson({ member: false }); // a valid account with no Gaming Member at all
    const elsewhere = await realPerson();
    const otherRound = (await newContest({ operator: elsewhere })).rounds.MOST_ELABORATE;
    const logged = await auditCount(r.instanceId);
    const body = { photoId: cand.photoId };

    const refusals: Array<[string, Answer, number, string]> = [
      ["no bearer", await recover(r, cand.entryId, body, { hostToken: r.ctx.hostToken }), 401, "AUTHENTICATION_REQUIRED"],
      ["a forged bearer", await recover(r, cand.entryId, body, { token: `${operator.token.slice(0, -4)}AAAA`, hostToken: r.ctx.hostToken }), 401, "AUTHENTICATION_REQUIRED"],
      ["a garbage bearer", await recover(r, cand.entryId, body, { token: "not-a-token", hostToken: r.ctx.hostToken }), 401, "AUTHENTICATION_REQUIRED"],
      ["no host token", await recover(r, cand.entryId, body, { token: operator.token }), 401, "AUTHENTICATION_REQUIRED"],
      ["the operator with a wrong host token", await recover(r, cand.entryId, body, { token: operator.token, hostToken: "not-the-host-token" }), 403, "HOST_TOKEN_MISMATCH"],
      ["a valid account with a restored COPY of the host token", await recover(r, cand.entryId, body, { token: stranger.token, hostToken: r.ctx.hostToken }), 403, "OPERATOR_REQUIRED"],
      ["a valid account with no Gaming Member, with the host token", await recover(r, cand.entryId, body, { token: noProfile.token, hostToken: r.ctx.hostToken }), 403, "OPERATOR_REQUIRED"],
      ["another contest's operator with their own credentials", await recover(r, cand.entryId, body, { token: elsewhere.token, hostToken: otherRound.ctx.hostToken }), 403, "HOST_TOKEN_MISMATCH"],
      ["another contest's operator with this category's host token", await recover(r, cand.entryId, body, { token: elsewhere.token, hostToken: r.ctx.hostToken }), 403, "OPERATOR_REQUIRED"],
    ];
    for (const [label, res, status, code] of refusals) {
      expect(res.status, label).toBe(status);
      expect(res.json?.code, label).toBe(code);
      expect(res.headers.get("cache-control"), label).toContain("no-store");
      // the refusal carries no photograph, no candidacy detail and no credential
      expect(res.text, label).not.toContain(thumbOf(cand.seed).toString("base64").slice(0, 32));
      expect(res.text, label).not.toContain(cand.entryId);
      expect(res.text, label).not.toContain(cand.photoId);
      expect(res.text, label).not.toContain(r.ctx.hostToken);
    }
    // refused before anything is recorded, and the designated operator is served — so the refusals are about authority, not about the data
    expect(await auditCount(r.instanceId)).toBe(logged);
    expect((await recover(r, cand.entryId, body, asOperator(operator, r))).status).toBe(200);
  });

  it("follows the current designation: a revoked operator is refused at once, even with a valid bearer and the host token in hand", async () => {
    const operator = await realPerson();
    const successor = await realPerson();
    const c = await newContest({ operator });
    const r = c.rounds.MOST_ELABORATE;
    const cand = await pending(r);
    const body = { photoId: cand.photoId };
    expect((await recover(r, cand.entryId, body, asOperator(operator, r))).status).toBe(200);

    await adminTransaction([["update community_voting_instances set operator_gaming_member_id = $2 where instance_id = $1", [r.instanceId, successor.gamingMemberId]]], ["community_voting_instances"]);

    const revoked = await recover(r, cand.entryId, body, asOperator(operator, r));
    expect(revoked.status).toBe(403);
    expect(revoked.json.code).toBe("OPERATOR_REQUIRED");
    expect(revoked.text).not.toContain(thumbOf(cand.seed).toString("base64").slice(0, 32));
    expect((await recover(r, cand.entryId, body, asOperator(successor, r))).status).toBe(200);
    // the other categories of the same contest were not touched: the former operator is still the designated one there
    const other = c.rounds.SEXIEST;
    const otherCand = await pending(other);
    expect((await recover(other, otherCand.entryId, { photoId: otherCand.photoId }, asOperator(operator, other))).status).toBe(200);
  });
});

describe("one refusal for everything that is not an eligible current pending photograph — it is not an oracle", () => {
  it("answers the very bytes of the public route's own 'no such photograph' for foreign, withdrawn, hidden, replaced, decided and unknown candidacies", async () => {
    const operator = await realPerson();
    const c = await newContest({ operator });
    const r = c.rounds.MOST_ELABORATE;
    const who = asOperator(operator, r);
    const foreignCategory = await pending(c.rounds.SEXIEST);
    const elsewhere = await realPerson();
    const foreignContest = await pending((await newContest({ operator: elsewhere })).rounds.MOST_ELABORATE);

    const withdrawn = await pending(r);
    await repo.withdrawRoundCandidature({ ...r.ctx, entryId: withdrawn.entryId, reason: "synthetic", hidePhoto: false });
    const hidden = await pending(r);
    await repo.hideRoundPhoto({ ...r.ctx, entryId: hidden.entryId, reason: "synthetic" });
    const replaced = await pending(r);
    await repo.uploadEntryPhoto({ ...r.ctx, entryId: replaced.entryId, ...photoArgs(seed++) });
    const approved = await pending(r);
    await repo.recordEntryConsent({ ...r.ctx, entryId: approved.entryId, photoId: approved.photoId, ...consent });
    await repo.decideEntryPhoto({ ...r.ctx, entryId: approved.entryId, photoId: approved.photoId, decision: "APPROVED" });
    const rejected = await pending(r);
    await repo.recordEntryConsent({ ...r.ctx, entryId: rejected.entryId, photoId: rejected.photoId, ...consent });
    await repo.decideEntryPhoto({ ...r.ctx, entryId: rejected.entryId, photoId: rejected.photoId, decision: "REJECTED" });
    const group = await createGroup(c.rounds.BEST_GROUP);
    const member = await createMember(c.rounds.BEST_GROUP, group.entryId);
    const live = await pending(r);
    expect((await recover(r, live.entryId, { photoId: live.photoId }, who)).status).toBe(200); // the control

    const unknown = "00000000-0000-4000-8000-0000000000e1";
    const cases: Array<[string, string, string]> = [
      ["withdrawn", withdrawn.entryId, withdrawn.photoId],
      ["hidden", hidden.entryId, hidden.photoId],
      ["replaced (the old id)", replaced.entryId, replaced.photoId],
      ["approved", approved.entryId, approved.photoId],
      ["rejected (bytes erased)", rejected.entryId, rejected.photoId],
      ["another category of this contest", foreignCategory.entryId, foreignCategory.photoId],
      ["another contest", foreignContest.entryId, foreignContest.photoId],
      ["a group member's entry", member.entryId, live.photoId],
      ["an entry nobody has", unknown, live.photoId],
      ["a photograph nobody has", live.entryId, unknown],
      ["this entry with another entry's photograph", live.entryId, withdrawn.photoId],
      ["a malformed entry id", "not-a-uuid", live.photoId],
    ];
    const publicDenial = await publicPhoto(r.instanceId, "ZZZ0", "thumb");
    expect(publicDenial.status).toBe(404);
    const answers: Answer[] = [];
    for (const [label, entryId, photoId] of cases) {
      const res = await recover(r, entryId, { photoId }, who);
      expect(res.status, label).toBe(404);
      expect(res.json, label).toEqual({ error: "No such photograph.", code: "PHOTO_NOT_FOUND" });
      expect(res.text, label).toBe(publicDenial.text); // the same bytes as the public route's own refusal
      expect(res.headers.get("cache-control"), label).toContain("no-store");
      answers.push(res);
    }
    for (const a of answers) expect(sameBytes(a, answers[0])).toBe(true);
  });

  it("refuses a closed category the same way, whatever bytes remain — a retention exception keeps bytes, it never reopens the station", async () => {
    const operator = await realPerson();
    const c = await newContest({ operator });
    const r = c.rounds.MOST_ELABORATE;
    const who = asOperator(operator, r);
    const cand = await pending(r);
    const body = { photoId: cand.photoId };
    const open = await recover(r, cand.entryId, body, who);
    expect(open.status).toBe(200);

    await q(
      "update community_voting_schedules set registration_opens_at=now()-interval '10 days',contestant_cutoff_at=now()-interval '9 days',voting_opens_at=now()-interval '9 days',voting_closes_at=now()-interval '8 days' where instance_id = any($1::uuid[])",
      [Object.values(c.rounds).map((x) => x.instanceId)]
    );
    // every category closed more than seven days ago and the cleanup has not run: the bytes are still there
    expect(Number((await q<{ n: string }>("select count(*) n from community_voting_entry_photos where photo_id = $1 and thumb_bytes is not null", [cand.photoId]))[0].n)).toBe(1);
    const closed = await recover(r, cand.entryId, body, who);
    expect(closed.status).toBe(404);
    expect(closed.text).toBe((await publicPhoto(r.instanceId, "ZZZ0", "thumb")).text);
    await q("select * from erase_expired_community_voting_media()");
    expect((await recover(r, cand.entryId, body, who)).status).toBe(404);
  });

  it("checks the shape of the request before touching the database: malformed photograph id, body or extra fields are 400, never 'found'", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.SEXIEST;
    const cand = await pending(r);
    const who = asOperator(operator, r);
    const logged = await auditCount(r.instanceId);
    for (const body of [{ photoId: "nope" }, { photoId: 7 }, {}, [], "not json{", { photoId: cand.photoId, hostToken: "x" }, { photoId: cand.photoId, operatorMemberId: operator.gamingMemberId }]) {
      const res = await recover(r, cand.entryId, body, who);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json?.code).toBe("INVALID_REQUEST");
    }
    expect(await auditCount(r.instanceId)).toBe(logged);
  });
});

describe("the public path keeps refusing pending photographs, and the audit trail records each attempt without the picture", () => {
  it("serves a pending photograph on no public address — thumbnail or original — while the same photograph is recoverable privately", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.MOST_ELABORATE;
    const cand = await pending(r);
    await repo.recordEntryConsent({ ...r.ctx, entryId: cand.entryId, photoId: cand.photoId, ...consent });
    const alias = await aliasOf(cand.entryId);
    for (const variant of ["thumb", "full"]) {
      const res = await publicPhoto(r.instanceId, alias, variant);
      expect(res.status, variant).toBe(404);
      expect(res.text).toContain("PHOTO_NOT_FOUND");
    }
    expect((await recover(r, cand.entryId, { photoId: cand.photoId }, asOperator(operator, r))).status).toBe(200);
    // recovering is only looking: afterwards the public address still refuses the very same photograph
    for (const variant of ["thumb", "full"]) expect((await publicPhoto(r.instanceId, alias, variant)).status, variant).toBe(404);
  });

  it("audits served and denied attempts through the real server: the real operator, the internal object, the instant, the purpose and the result", async () => {
    const operator = await realPerson();
    const r = (await newContest({ operator })).rounds.FUNNIEST;
    const cand = await pending(r);
    const who = asOperator(operator, r);
    const t0 = Date.now();
    await recover(r, cand.entryId, { photoId: cand.photoId }, who);
    await recover(r, cand.entryId, { photoId: "00000000-0000-4000-8000-0000000000f7" }, who);
    const rows = await q<{ operator_member_id: string; entry_id: string | null; detail: Record<string, unknown>; occurred_at: string }>(
      "select operator_member_id, entry_id, detail, occurred_at from community_voting_operator_actions where instance_id = $1 and action = 'READ_PENDING_PHOTO' order by occurred_at, action_id",
      [r.instanceId]
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.operator_member_id).toBe(operator.gamingMemberId);
      expect(row.entry_id).toBe(cand.entryId);
      expect(row.detail.purpose).toBe("IN_PERSON_REVIEW");
      expect(Math.abs(new Date(row.occurred_at).getTime() - t0)).toBeLessThan(120_000);
    }
    expect(rows.map((x) => x.detail.result)).toEqual(["SERVED", "DENIED"]);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(r.ctx.hostToken);
    expect(dump).not.toContain(operator.token.slice(0, 40));
    expect(dump).not.toContain(thumbOf(cand.seed).toString("base64").slice(0, 32));
    expect(dump).not.toMatch(/whatsapp|\+504|base64|thumb|bytes/i);
  });
});
