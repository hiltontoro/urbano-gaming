import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { drawFifaTournament, createFifaTournament, listFifaTournaments, registerForFifaTournament, saveFifaGamertag, viewFifaTournament, fifaAgenda } from "../lib/gaming/fifa/commands";
import { InMemoryFifaRepository } from "../lib/gaming/fifa/inMemoryRepository";
import { organizerAction, organizerOverview, type OrganizerAdminDeps } from "../lib/gaming/organizers/admin";
import { approveOwnEarlyStart, requestEarlyStart, withStart } from "../lib/gaming/organizers/commands";
import { InMemoryOrganizerRepository } from "../lib/gaming/organizers/inMemoryRepository";
import { readStart } from "../lib/gaming/organizers/start";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const hours = (n: number) => new Date(NOW + n * 3600_000).toISOString();
const ME = "11111111-1111-4111-8111-111111111111";
const URBANO = "22222222-2222-4222-8222-222222222222";

describe("when a tournament may start", () => {
  it("is between now and two weeks ahead, and early under 24 hours", () => {
    expect(readStart(hours(24), NOW)).toEqual({ startsAt: hours(24), early: false });
    expect(readStart(hours(23), NOW).early).toBe(true);
    expect(readStart(hours(14 * 24), NOW).early).toBe(false);
    for (const bad of [hours(0), hours(-1), hours(14 * 24 + 1), "2027-01-03T12:00", "2027-01-03", "", 5, null, undefined]) {
      expect(() => readStart(bad, NOW), String(bad)).toThrow();
    }
  });
});

describe("starting sooner than 24 hours", () => {
  it("needs a request URBANO approved, used once, and given back if the creation fails", async () => {
    const repo = new InMemoryOrganizerRepository();
    const create = vi.fn().mockResolvedValue("made");
    const go = (startsAt: string) => withStart(repo, ME, "VIRTUAL", startsAt, create, NOW);
    await expect(go(hours(3))).rejects.toThrow("at least 24 hours");
    await expect(requestEarlyStart(repo, ME, { kind: "VIRTUAL", name: "Copa", startsAt: hours(3) }, NOW)).rejects.toThrow("permission");
    await repo.grant({ gamingMemberId: ME, kind: "VIRTUAL" });
    await expect(requestEarlyStart(repo, ME, { kind: "VIRTUAL", name: "Copa", startsAt: hours(30) }, NOW)).rejects.toThrow("create it now");
    await requestEarlyStart(repo, ME, { kind: "VIRTUAL", name: "Copa", startsAt: hours(3) }, NOW);
    await expect(go(hours(3))).rejects.toThrow("at least 24 hours"); // still waiting
    const [pending] = await repo.listRequests({ status: "PENDING" });
    await repo.decideRequest({ requestId: pending.requestId, accept: true, decidedBy: URBANO } as never);
    await expect(go(hours(2))).rejects.toThrow("at least 24 hours"); // sooner than approved
    create.mockRejectedValueOnce(new Error("database"));
    await expect(go(hours(3))).rejects.toThrow("database");
    expect(await go(hours(4))).toBe("made");
    await expect(go(hours(4))).rejects.toThrow("at least 24 hours");
  });
});

describe("URBANO creating its own tournament", () => {
  const input = { gamingMemberId: URBANO, kind: "VIRTUAL" as const, name: "Copa", startsAt: hours(3) };

  it("starts sooner than 24 hours with no approval to wait for, leaving a record", async () => {
    const repo = new InMemoryOrganizerRepository();
    await approveOwnEarlyStart(repo, input, async () => true, NOW);
    expect(await withStart(repo, URBANO, "VIRTUAL", hours(3), async () => "made", NOW)).toBe("made");
    expect((await repo.listRequests({ gamingMemberId: URBANO })).map((r) => r.status)).toEqual(["USED"]);
  });

  it("gives nobody else that, and records nothing for a start a day or more away", async () => {
    const repo = new InMemoryOrganizerRepository();
    await approveOwnEarlyStart(repo, input, async () => false, NOW);
    await expect(withStart(repo, URBANO, "VIRTUAL", hours(3), async () => "made", NOW)).rejects.toThrow("at least 24 hours");
    await approveOwnEarlyStart(repo, { ...input, startsAt: hours(30) }, async () => true, NOW);
    expect(await repo.listRequests({ gamingMemberId: URBANO })).toEqual([]);
  });
});

describe("a FIFA tournament with a start", () => {
  async function setup(startsAt: string) {
    const repo = new InMemoryFifaRepository();
    const { code, tournamentId } = await createFifaTournament(repo, "host", { name: "Copa", playerLimit: 4, entryMode: "DIRECT" }, { startsAt });
    for (const id of ["m1", "m2"]) {
      await saveFifaGamertag(repo, id, { platform: "PS5", gamertag: "Tag_" + id });
      await registerForFifaTournament(repo, code, { gamingMemberId: id, displayName: id });
    }
    return { repo, code, tournamentId };
  }

  it("is not drawn before it starts", async () => {
    const { repo, code } = await setup(hours(24));
    await expect(drawFifaTournament(repo, code, "host", { now: NOW + 3600_000 })).rejects.toThrow("before the tournament starts");
    await drawFifaTournament(repo, code, "host", { now: NOW + 25 * 3600_000 });
  });

  it("takes nothing more once URBANO cancels it, and leaves the lists", async () => {
    const { repo, code, tournamentId } = await setup(hours(24));
    expect(await repo.cancel({ tournamentId, reason: "Sin cupo" })).toBe(true);
    expect(await repo.cancel({ tournamentId, reason: "otra" })).toBe(false);
    await expect(drawFifaTournament(repo, code, "host", { now: NOW + 25 * 3600_000 })).rejects.toThrow("cancelled");
    await expect(registerForFifaTournament(repo, code, { gamingMemberId: "m1", displayName: "m1" })).rejects.toThrow("cancelled");
    const view = await viewFifaTournament(repo, code, { authUserId: "host", gamingMemberId: null });
    expect([view.status, view.cancelReason]).toEqual(["CANCELLED", "Sin cupo"]);
    expect((await listFifaTournaments(repo, { authUserId: "x", gamingMemberId: null })).open).toEqual([]);
    expect(await fifaAgenda(repo, "m1")).toEqual([]);
  });
});

describe("URBANO's tab", () => {
  async function deps() {
    const fifa = new InMemoryFifaRepository();
    const organizers = new InMemoryOrganizerRepository();
    const cancelCompetition = vi.fn();
    const value: OrganizerAdminDeps = {
      organizers,
      fifa,
      listCompetitions: async () => [],
      cancelCompetition,
      findMember: async (name) => (name === "beto" ? { gamingMemberId: ME, displayName: "Beto" } : null),
      nameOf: async () => "Beto",
      nameOfAccount: async () => null,
    };
    return { value, organizers, fifa, cancelCompetition };
  }

  it("gives and takes the two permissions by username", async () => {
    const { value, organizers } = await deps();
    await organizerAction(value, URBANO, { action: "GRANT", kind: "VIRTUAL", username: " beto " });
    await organizerAction(value, URBANO, { action: "GRANT", kind: "IN_PERSON", username: "beto" });
    await organizerAction(value, URBANO, { action: "REVOKE", kind: "VIRTUAL", username: "beto" });
    expect(await organizers.kindsOf(ME)).toEqual(["IN_PERSON"]);
    expect((await organizerOverview(value)).organizers).toEqual([{ username: "Beto", kinds: ["IN_PERSON"] }]);
    await expect(organizerAction(value, URBANO, { action: "GRANT", kind: "VIRTUAL", username: "nadie" })).rejects.toThrow("no account");
    await expect(organizerAction(value, URBANO, { action: "GRANT", kind: "OTHER", username: "beto" })).rejects.toThrow("virtual or in person");
  });

  it("cancels only with a reason, and sends soccer to the database step", async () => {
    const { value, fifa, cancelCompetition } = await deps();
    const { tournamentId } = await createFifaTournament(fifa, "host", { name: "Copa", playerLimit: 4 });
    await expect(organizerAction(value, URBANO, { action: "CANCEL", type: "FIFA", id: tournamentId, reason: " " })).rejects.toThrow("reason");
    await organizerAction(value, URBANO, { action: "CANCEL", type: "FIFA", id: tournamentId, reason: "Duplicado" });
    expect((await organizerOverview(value)).tournaments).toEqual([]);
    await organizerAction(value, URBANO, { action: "CANCEL", type: "SOCCER", id: ME, reason: "Duplicado" });
    expect(cancelCompetition).toHaveBeenCalledWith({ competitionId: ME, actorId: URBANO, reason: "Duplicado" });
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const read = (file: string) => readFileSync(path.join(__dirname, "..", "public", file), "utf8");

describe("the start field on the create form", () => {
  it("offers only the permitted types and asks for immediate access under 24 hours", async () => {
    const dom = new JSDOM(
      '<html lang="es"><body><div id="create-section" hidden><div class="row"><select id="c-type"><option value="SOCCER">Fútbol</option><option value="FIFA">FIFA</option></select><input id="c-name" /><button id="btn-create-competition">Create</button></div></div></body></html>',
      { url: "https://gaming.urbanohn.com/competitions-admin.html", runScripts: "outside-only" }
    );
    const w = dom.window as any;
    const posts: unknown[] = [];
    w.fetch = async (_: string, options: any) => {
      if (options.method === "POST") posts.push(JSON.parse(options.body));
      return { status: options.method === "POST" ? 201 : 200, json: async () => ({ kinds: ["VIRTUAL"], requests: [] }) };
    };
    w.eval('const UrbanoAuth = { getAccessToken: async () => "t" };\n' + read("organizerStart.js"));
    const d = w.document;
    const section = d.getElementById("create-section");
    section.setAttribute("data-soccer", "no");
    section.setAttribute("data-virtual", "yes");
    section.hidden = false;
    await settle();
    expect(d.getElementById("c-type").value).toBe("FIFA");
    expect(d.querySelector('option[value="SOCCER"]').disabled).toBe(true);

    const start = d.getElementById("c-start");
    expect(w.OrganizerStart.value()).toBeNull();
    const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    start.value = local(Date.now() + 48 * 3600_000);
    start.dispatchEvent(new w.Event("input"));
    expect(d.getElementById("c-early").hidden).toBe(true);
    start.value = local(Date.now() + 3 * 3600_000);
    start.dispatchEvent(new w.Event("input"));
    expect(d.getElementById("c-early").hidden).toBe(false);
    d.getElementById("c-name").value = "Copa";
    d.getElementById("btn-early").click();
    await settle();
    expect(posts).toEqual([{ kind: "VIRTUAL", name: "Copa", startsAt: w.OrganizerStart.value() }]);
  });
});

describe("the Organizadores tab", () => {
  it("shows names as text and cancels only after a reason", async () => {
    const dom = new JSDOM('<html lang="es"><body></body></html>', { url: "https://gaming.urbanohn.com/admin.html", runScripts: "outside-only" });
    const w = dom.window as any;
    w.eval(read("organizersAdmin.js"));
    const NASTY = '<img src=x onerror="window.pwned=1">';
    const overview = {
      requests: [{ requestId: "r1", who: NASTY, kind: "VIRTUAL", name: NASTY, startsAt: hours(3) }],
      organizers: [{ username: NASTY, kinds: ["VIRTUAL"] }],
      tournaments: [{ type: "FIFA", id: "t1", name: NASTY, who: NASTY, startsAt: null }],
    };
    const writes: unknown[] = [];
    const tab = w.OrganizersAdmin.mount({
      read: async () => ({ status: 200, body: overview }),
      write: async (payload: unknown) => (writes.push(payload), { status: 200, body: overview }),
    });
    w.document.body.appendChild(tab.box);
    await tab.load();
    expect(tab.box.querySelector("img")).toBeNull();
    const press = (label: string) => [...tab.box.querySelectorAll("button")].find((b: any) => b.textContent === label)!.dispatchEvent(new w.Event("click"));
    press("Cancelar torneo");
    press("Confirmar cancelación");
    expect(writes).toEqual([]);
    tab.box.querySelector('[aria-label="Motivo"]').value = "Duplicado";
    press("Confirmar cancelación");
    await settle();
    expect(writes).toEqual([{ action: "CANCEL", type: "FIFA", id: "t1", reason: "Duplicado" }]);
  });
});
