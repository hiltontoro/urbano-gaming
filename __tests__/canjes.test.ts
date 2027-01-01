import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";

import { fixture, ACTOR, type Fixture } from "./helpers/redemptionStationFixtures";
import { buildLadderWorld, type LadderEnv, type LadderWorld } from "./helpers/progressiveLadderScenarios";
import { InMemoryCanjeRepository, type CanjeLedger } from "../lib/gaming/canjes/db/inMemoryCanjeRepository";
import * as service from "../lib/gaming/canjes/service";
import * as canjeHttp from "../lib/gaming/canjes/http";
import * as httpAuth from "../lib/gaming/predictions/httpAuth";
import { prizePublicCode } from "../lib/gaming/redemption-station/publicCode";
import { GET as portalGET } from "../app/api/gaming/canjes/route";
import { POST as redeemPOST } from "../app/api/gaming/canjes/redeem/route";
import { GET as adminGET, POST as adminPOST } from "../app/api/gaming/canjes/admin/route";

/**
 * THE REDEMPTION PORTAL: URBANO gives a business's employee access; the employee sees only that business, delivers its prizes and
 * changes what it offers on a match until the first participation. Real in-memory prize repository; no network, database or credentials.
 */

vi.mock("@/lib/gaming/canjes/http", async () => {
  const actual = await vi.importActual<typeof import("../lib/gaming/canjes/http")>("../lib/gaming/canjes/http");
  return { ...actual, buildCanjeDeps: vi.fn() };
});
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const actual = await vi.importActual<typeof import("../lib/gaming/predictions/httpAuth")>("../lib/gaming/predictions/httpAuth");
  return { ...actual, getSupabaseCredentials: vi.fn(), requireGamingMember: vi.fn(), requirePlatformAuthorityHttp: vi.fn() };
});

const URBANO = "operator-of-urbano";
const EMPLOYEE = "employee-of-the-bar";
const OTHER = "employee-of-another-bar";

let f: Fixture;
let deps: service.CanjeDeps;
let venueId: string;
let otherVenueId: string;
let env: LadderEnv;
let open: LadderWorld; // an upcoming match nobody has predicted yet
let openVenueId: string;

interface Internals {
  qualifications: Fixture["qualifications"];
  evaluations: Map<string, { predictionContract: string; ladderLevel: number | null }>;
  predictions: Map<string, { venueActivationId: string }>;
  activations: Map<string, { venueActivationId: string; matchId: string; venueId: string }>;
  matches: Map<string, { kickoffAt: string; cancelledAt: string | null }>;
  prizeTiers: Map<string, { prizeTierId: string; venueActivationId: string; ladderLevel: number | null; prizeLabel: string }>;
  venues: Map<string, unknown>;
}

function ledger(): CanjeLedger {
  const repo = f.repo as unknown as Internals;
  return {
    isOperator: (id) => id === URBANO,
    venueExists: (id) => repo.venues.has(id),
    memberByEmail: (email) => ({ "empleado@bar.test": EMPLOYEE, "otro@bar.test": OTHER })[email] ?? null,
    activation: (id) => {
      const a = repo.activations.get(id);
      if (!a) return null;
      const match = repo.matches.get(a.matchId)!;
      return {
        venueId: a.venueId,
        started: Date.now() >= new Date(match.kickoffAt).getTime(),
        cancelled: match.cancelledAt !== null,
        maxLevel: 4,
        hasPredictions: [...repo.predictions.values()].some((p) => p.venueActivationId === id),
      };
    },
    writePrizes: (id, labels) => {
      const kept = [...repo.prizeTiers.values()].filter((t) => t.venueActivationId === id);
      kept.forEach((t) => repo.prizeTiers.delete(t.prizeTierId));
      labels.forEach((prizeLabel, i) => {
        const prizeTierId = kept[i]?.prizeTierId ?? `${id}-${i}`;
        repo.prizeTiers.set(prizeTierId, { ...(kept[i] ?? {}), prizeTierId, venueActivationId: id, ladderLevel: i + 1, prizeLabel } as never);
      });
    },
    prize: (id) => {
      const q = repo.qualifications.get(id);
      if (!q) return null;
      const evaluation = repo.evaluations.get(q.evaluationId);
      return {
        venueId: repo.activations.get(q.venueActivationId)!.venueId,
        gamingMemberId: q.gamingMemberId,
        raffleEntry: evaluation?.predictionContract === "SCORE_SCORER_MINUTE_V1" && evaluation.ladderLevel === 1,
        redeemedAt: q.redeemedAt,
        supersededAt: q.supersededAt,
        fulfilled: q.fulfilledByPrizeQualificationId !== null,
        held: q.heldAt !== null && q.releasedAt === null,
      };
    },
    markRedeemed: (id, by, at) => {
      const q = repo.qualifications.get(id)!;
      repo.qualifications.set(id, { ...q, redeemedAt: at, redeemedByGamingMemberId: by });
    },
  };
}

const venueOfActivation = (id: string) => (f.repo as unknown as Internals).activations.get(id)!.venueId;

beforeEach(async () => {
  f = await fixture();
  venueId = venueOfActivation(f.world.activationId);
  otherVenueId = venueOfActivation(f.otherWorld.activationId);
  env = { repo: f.repo, newMember: async (label) => `${label}-x`, finalizerId: ACTOR, operatorId: ACTOR };
  open = await buildLadderWorld(env, { offeredLevels: [1, 2], kickoffAt: new Date(Date.now() + 48 * 3600_000).toISOString() });
  openVenueId = venueOfActivation(open.activationId);
  deps = { canjes: new InMemoryCanjeRepository(ledger()), predictions: f.repo };
  await service.grantAccess(deps, URBANO, venueId, "Empleado@Bar.test");
});

describe("who may use the portal", () => {
  it("only URBANO gives access, only to an existing account", async () => {
    await expect(service.grantAccess(deps, EMPLOYEE, venueId, "otro@bar.test")).rejects.toMatchObject({ status: 403 });
    await expect(service.grantAccess(deps, URBANO, venueId, "nadie@bar.test")).rejects.toMatchObject({ status: 404 });
    await expect(service.grantAccess(deps, URBANO, venueId, "sin-arroba")).rejects.toMatchObject({ status: 400 });
  });

  it("an account with no access sees nothing and delivers nothing", async () => {
    await expect(service.portalFor(deps, OTHER)).rejects.toMatchObject({ status: 403 });
    await expect(service.redeemByCode(deps, OTHER, { code: prizePublicCode(f.prizeIds.bruno), confirm: true })).rejects.toMatchObject({ status: 403 });
  });

  it("an employee sees only their own business, and no e-mail or internal id of any winner", async () => {
    const [venue, ...rest] = await service.portalFor(deps, EMPLOYEE);
    expect(rest).toEqual([]);
    expect(venue!.venueId).toBe(venueId);
    expect(venue!.prizes.map((p) => p.displayName).sort()).toEqual(["Ana", "Ana", "Bruno"]);
    const text = JSON.stringify(venue);
    for (const id of Object.values(f.prizeIds)) expect(text).not.toContain(id);
    expect(text).not.toContain("@");
  });

  it("URBANO's own account sees every business and delivers at any of them, with no access row", async () => {
    const all = await service.portalFor(deps, URBANO);
    expect(all.map((v) => v.venueId)).toEqual(expect.arrayContaining([venueId, otherVenueId]));
    const done = await service.redeemByCode(deps, URBANO, { code: prizePublicCode(f.prizeIds.bruno), confirm: true });
    expect(done.outcome).toBe("REDEEMED");
    expect(await deps.canjes.listActiveStaffForMember(URBANO)).toEqual([]);
  });

  it("removing the access takes effect on the next request", async () => {
    const [staff] = await deps.canjes.listActiveStaffForMember(EMPLOYEE);
    await service.removeAccess(deps, URBANO, venueId, staff!.staffId);
    await expect(service.portalFor(deps, EMPLOYEE)).rejects.toMatchObject({ status: 403 });
  });
});

describe("delivering a prize", () => {
  it("delivers once; a second time says it was already delivered", async () => {
    const code = prizePublicCode(f.prizeIds.bruno);
    const first = await service.redeemByCode(deps, EMPLOYEE, { code: code.slice(3).toLowerCase(), confirm: true });
    expect(first.outcome).toBe("REDEEMED");
    expect(f.qualifications.get(f.prizeIds.bruno)!.redeemedByGamingMemberId).toBe(EMPLOYEE);
    const again = await service.redeemByCode(deps, EMPLOYEE, { code, confirm: true });
    expect(again.outcome).toBe("ALREADY_REDEEMED");
    expect(again.prize.redeemedAt).toBe(first.prize.redeemedAt);
  });

  it("needs the confirmation, and a code of this business", async () => {
    await expect(service.redeemByCode(deps, EMPLOYEE, { code: prizePublicCode(f.prizeIds.bruno), confirm: false })).rejects.toMatchObject({ status: 400 });
    await expect(service.redeemByCode(deps, EMPLOYEE, { code: prizePublicCode(f.otherPrizeId), confirm: true })).rejects.toMatchObject({ status: 404 });
    await expect(service.redeemByCode(deps, EMPLOYEE, { code: "hola", confirm: true })).rejects.toMatchObject({ status: 404 });
    expect(f.qualifications.get(f.otherPrizeId)!.redeemedAt).toBeNull();
  });

  it("refuses the employee's own prize and a prize that no longer stands", async () => {
    const mine = f.qualifications.get(f.prizeIds.ana1)!;
    f.qualifications.set(mine.prizeQualificationId, { ...mine, gamingMemberId: EMPLOYEE });
    await expect(service.redeemByCode(deps, EMPLOYEE, { code: prizePublicCode(f.prizeIds.ana1), confirm: true })).rejects.toMatchObject({ status: 409 });
    const gone = f.qualifications.get(f.prizeIds.ana2)!;
    f.qualifications.set(gone.prizeQualificationId, { ...gone, supersededAt: new Date().toISOString() });
    await expect(service.redeemByCode(deps, EMPLOYEE, { code: prizePublicCode(f.prizeIds.ana2), confirm: true })).rejects.toMatchObject({ status: 409 });
  });
});

describe("the prizes of a match", () => {
  it("adds the business to a match with its usual prizes", async () => {
    await expect(service.addVenueToMatch(deps, URBANO, venueId, open.matchId)).rejects.toMatchObject({ status: 409 });
    await service.setDefaults(deps, venueId, ["Una cerveza", "Dos cervezas", "Un balde"]);
    await service.addVenueToMatch(deps, URBANO, venueId, open.matchId);
    const [venue] = await service.portalFor(deps, EMPLOYEE);
    const added = venue!.matches.find((m) => m.labels[0] === "Una cerveza")!;
    expect(added.labels).toEqual(["Una cerveza", "Dos cervezas", "Un balde"]);
    expect(added.locked).toBe(false);
    await expect(service.addVenueToMatch(deps, URBANO, venueId, open.matchId)).rejects.toMatchObject({ status: 409 });
  });

  it("the employee changes them until the first participation, and only for their business", async () => {
    await service.grantAccess(deps, URBANO, openVenueId, "empleado@bar.test");
    await service.setMatchPrizes(deps, EMPLOYEE, { venueActivationId: open.activationId, labels: [" Un balde grande ", "", ""] });
    const venue = (await service.portalFor(deps, EMPLOYEE)).find((v) => v.venueId === openVenueId)!;
    expect(venue.matches[0]!.labels).toEqual(["Un balde grande"]);
    await expect(service.setMatchPrizes(deps, OTHER, { venueActivationId: open.activationId, labels: ["x"] })).rejects.toMatchObject({ status: 403 });
    await expect(service.setMatchPrizes(deps, EMPLOYEE, { venueActivationId: open.activationId, labels: ["x", "", "z"] })).rejects.toMatchObject({ status: 400 });
    (f.repo as unknown as Internals).predictions.set("first", { venueActivationId: open.activationId });
    await expect(service.setMatchPrizes(deps, EMPLOYEE, { venueActivationId: open.activationId, labels: ["Menos"] })).rejects.toMatchObject({ status: 409 });
    await expect(service.setMatchPrizes(deps, URBANO, { venueActivationId: open.activationId, labels: ["Menos"] })).rejects.toMatchObject({ status: 409 });
  });

  it("takes a business off a match nobody has played, and brings it back with its usual prizes", async () => {
    await service.setDefaults(deps, venueId, ["Una cerveza"]);
    await service.addVenueToMatch(deps, URBANO, venueId, open.matchId);
    const mine = async () => (await service.portalFor(deps, EMPLOYEE))[0]!.matches.find((m) => m.labels[0] === "Una cerveza");
    const id = (await mine())!.venueActivationId;
    await service.removeVenueFromMatch(deps, id);
    expect(await mine()).toBeUndefined();
    await service.addVenueToMatch(deps, URBANO, venueId, open.matchId);
    expect((await mine())!.venueActivationId).toBe(id);
    (f.repo as unknown as Internals).predictions.set("first", { venueActivationId: id });
    await expect(service.removeVenueFromMatch(deps, id)).rejects.toMatchObject({ status: 409 });
    await expect(service.removeVenueFromMatch(deps, "nada")).rejects.toMatchObject({ status: 404 });
  });

  it("a match that already started cannot change", async () => {
    (f.repo as unknown as Internals).matches.get(open.matchId)!.kickoffAt = new Date(Date.now() - 1000).toISOString();
    await expect(service.setMatchPrizes(deps, URBANO, { venueActivationId: open.activationId, labels: ["x"] })).rejects.toMatchObject({ status: 409 });
  });
});

describe("the routes", () => {
  const post = (url: string, body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body) });
  const as = (member: string, operator: boolean) => {
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://127.0.0.1:1", serviceKey: "x" });
    vi.mocked(canjeHttp.buildCanjeDeps).mockReturnValue(deps);
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: member });
    vi.mocked(httpAuth.requirePlatformAuthorityHttp).mockResolvedValue(
      operator ? { gamingMemberId: member } : { errorResponse: NextResponse.json({ error: "no" }, { status: 403 }) }
    );
  };

  it("an employee reads and delivers, and the answers are never cached", async () => {
    as(EMPLOYEE, false);
    const read = await portalGET(new Request("http://x/api/gaming/canjes"));
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    const done = await redeemPOST(post("http://x/api/gaming/canjes/redeem", { code: prizePublicCode(f.prizeIds.bruno), confirm: true }));
    expect((await done.json()).outcome).toBe("REDEEMED");
  });

  it("the admin surface is closed to anyone without OPERATIONAL", async () => {
    as(EMPLOYEE, false);
    expect((await adminGET(new Request("http://x/a"))).status).toBe(403);
    expect((await adminPOST(post("http://x/a", { action: "grant", venueId, email: "otro@bar.test" }))).status).toBe(403);
    expect(await deps.canjes.listActiveStaffForMember(OTHER)).toEqual([]);
  });
});

describe("the pages", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  let dom: JSDOM;
  afterEach(() => dom.window.close());

  const view = () => ({
    venueId: "v1",
    name: "The Bar",
    defaults: ["Cerveza"],
    matches: [{ venueActivationId: "a1", title: "A vs B", kickoffAt: new Date().toISOString(), maxLevel: 3, firstLevelIsRaffle: true, labels: ["Uno"], locked: false }],
    prizes: [{ code: "CL-ABC123", displayName: "<img src=x>", prizeLabel: "Balde", match: "A vs B", status: "PENDING", redeemedAt: null }],
    staff: [{ staffId: "s1", email: "empleado@bar.test" }],
  });

  it("the employee page opens the scanned code, asks before delivering and never parses a name as HTML", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    dom = new JSDOM(readFileSync("public/canjes.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), {
      url: "https://gaming.urbanohn.com/canjes.html#c=CL-ABC123",
      runScripts: "outside-only",
      virtualConsole: new VirtualConsole(),
    });
    const w = dom.window as unknown as Record<string, any>;
    w.UrbanoAuth = {
      getState: async () => ({ status: "authenticated", authUserId: "u1" }),
      getAccessToken: async () => "t",
      attachSignInButton: () => {},
      onIdentityReset: () => {},
      onIdentityChange: () => {},
    };
    w.confirm = () => true;
    w.fetch = async (path: string, options: { body?: string }) => {
      calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
      return { status: 200, json: async () => (path === "/api/gaming/canjes" ? { venues: [view()] } : { outcome: "REDEEMED" }) };
    };
    dom.window.eval(readFileSync("public/canjes.js", "utf8"));
    await settle();
    const doc = dom.window.document;
    expect(dom.window.location.hash).toBe("");
    expect(doc.querySelector("#found .name")!.textContent).toBe("<img src=x>");
    expect(doc.querySelector("img[src=x]")).toBeNull();
    (doc.querySelector("#found button") as HTMLButtonElement).click();
    await settle();
    expect(calls.find((c) => c.path === "/api/gaming/canjes/redeem")!.body).toEqual({ code: "CL-ABC123", confirm: true });
    expect(doc.getElementById("redeem-msg")!.textContent).toContain("Entregado");
  });

  it("reads a location from coordinates or a full Maps link, never a short one", () => {
    dom = new JSDOM("<!doctype html>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync("public/canjesAdmin.js", "utf8"));
    const read = (text: string) => {
      const place = (dom.window as unknown as Record<string, any>).CanjesAdmin.readPlace(text);
      return place && [place.latitude, place.longitude];
    };
    expect(read(" 14.101703, -87.188679 ")).toEqual([14.101703, -87.188679]);
    expect(read("https://www.google.com/maps/place/Bar/@14.1,-87.2,17z")).toEqual([14.1, -87.2]);
    expect(read("https://www.google.com/maps/place/x/@14.1,-87.2,17z/data=!3d14.123!4d-87.456")).toEqual([14.123, -87.456]);
    expect(read("https://maps.google.com/?q=14.5,-87.5")).toEqual([14.5, -87.5]);
    expect(read("https://maps.app.goo.gl/AbC123")).toBeNull();
    expect(read("200, 10")).toBeNull();
    expect(read("")).toBeNull();
  });

  it("inside Score, a business is turned on and off for the chosen match, or sent to write its prizes first", async () => {
    dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    dom.window.eval(readFileSync("public/canjesAdmin.js", "utf8"));
    const w = dom.window as unknown as Record<string, any>;
    w.confirm = () => true;
    const playing = { ...view(), matches: [{ ...view().matches[0]!, matchId: "m1" }] };
    const ready = { ...view(), venueId: "v2", name: "Ready", matches: [] };
    const bare = { ...view(), venueId: "v3", name: "Bare", defaults: [], matches: [] };
    const written: unknown[] = [];
    const asked: string[] = [];
    const card = w.CanjesAdmin.mountMatch({
      read: async () => ({ status: 200, body: { venues: [playing, ready, bare], matches: [{ matchId: "m1" }] } }),
      write: async (payload: unknown) => {
        written.push(JSON.parse(JSON.stringify(payload)));
        return { status: 200, body: { saved: true } };
      },
      prizes: (id: string) => asked.push(id),
    });
    dom.window.document.body.appendChild(card.box);
    card.show("m1");
    await settle();
    const button = (label: string) => dom.window.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    button("Quitar The Bar de este partido").click();
    await settle();
    button("Activar Ready").click();
    await settle();
    button("Poner premios a Bare").click();
    expect(written).toEqual([
      { action: "remove_match", venueActivationId: "a1" },
      { action: "add_match", venueId: "v2", matchId: "m1" },
    ]);
    expect(asked).toEqual(["v3"]);
    card.show("started");
    await settle();
    expect(card.box.querySelector("#score-venues-list")!.children).toHaveLength(0);
  });

  it("the admin tab draws a business and sends each change through the portal's own write", async () => {
    dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
    const written: unknown[] = [];
    dom.window.eval(readFileSync("public/canjesAdmin.js", "utf8"));
    const w = dom.window as unknown as Record<string, any>;
    w.confirm = () => true;
    const tab = w.CanjesAdmin.mount({
      read: async () => ({ status: 200, body: { venues: [view()], matches: [] } }),
      write: async (payload: unknown) => {
        written.push(JSON.parse(JSON.stringify(payload)));
        return { status: 200, body: { saved: true } };
      },
    });
    dom.window.document.body.appendChild(tab.box);
    await tab.load();
    const doc = dom.window.document;
    (doc.getElementById("canjes-email") as HTMLInputElement).value = "nuevo@bar.test";
    (doc.getElementById("canjes-grant") as HTMLButtonElement).click();
    await settle();
    (doc.getElementById("canjes-defaults") as HTMLButtonElement).click();
    await settle();
    expect(written).toEqual([
      { action: "grant", venueId: "v1", email: "nuevo@bar.test" },
      { action: "defaults", venueId: "v1", labels: ["Cerveza", "", ""] },
    ]);
  });
});
