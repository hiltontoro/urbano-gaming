/**
 * «Mi historial»: a signed-in member's OWN Poker history, and the host's switch that opens a table with history.
 *
 * Covers the domain (getMemberHistory) on the in-memory repository, the GET route, the calls the Supabase repository makes, the
 * host page's new checkbox. (The page that shows the history is the profile's «Mis participaciones» → Póker: profilePokerHistory.test.ts.)
 *
 * What is pinned: a person without an account is REFUSED (never given an empty list); only the caller's own seats are read, and
 * nothing about anybody else but how many sat down leaves the server; a place counts only once its table is over; the list is
 * newest first and capped; an ordinary table is created exactly as before.
 */
import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { InMemoryGamingRepository } from "../lib/gaming/db/inMemoryGamingRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getMemberHistory, POKER_HISTORY_LIMIT } from "../lib/gaming/poker/getMemberHistory";
import { PokerAccountRequiredError, PokerProfileIncompleteError } from "../lib/gaming/poker/types";
import type { PokerMemberIdentity } from "../lib/gaming/poker/types";
import { GET as historyRoute } from "../app/api/gaming/poker/history/route";

const world = vi.hoisted(() => ({ repo: null as unknown, members: null as unknown }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({
  SupabaseGamingRepository: function () {
    return world.members;
  },
}));
vi.mock("@/lib/gaming/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/gaming/auth")>()),
  SupabaseAuthUserVerifier: function () {
    return {
      verifyAccessToken: async (token: string) => (token.startsWith("account-") ? { authUserId: token.slice(8) } : null),
    };
  },
}));

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const member = (id: string, name: string): PokerMemberIdentity => ({ status: "member", gamingMemberId: id, displayName: name });
const asMember = (id: string, name: string) => async (): Promise<PokerMemberIdentity> => member(id, name);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-for-tests");
});
afterEach(() => {
  vi.useRealTimers();
});

/** A table with history with the given members seated (ids and names), room code back. */
async function tableWith(repo: InMemoryPokerRepository, people: Array<[string, string]>) {
  const table = await createTable(repo, { recordsHistory: true });
  for (const [id, name] of people) await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember(id, name));
  return table;
}

describe("a member's own history", () => {
  it("is refused, not answered with an empty list, for a guest, a bad token and an unfinished profile", async () => {
    const repo = new InMemoryPokerRepository();
    await expect(getMemberHistory(repo, async () => ({ status: "guest" }))).rejects.toBeInstanceOf(PokerAccountRequiredError);
    await expect(getMemberHistory(repo, async () => ({ status: "invalid_token" }))).rejects.toBeInstanceOf(PokerAccountRequiredError);
    await expect(getMemberHistory(repo, async () => ({ status: "profile_incomplete" }))).rejects.toBeInstanceOf(PokerProfileIncompleteError);
  });

  it("is empty, with zero totals, for a member who has played nowhere", async () => {
    const history = await getMemberHistory(new InMemoryPokerRepository(), asMember("m-nobody", "Nobody"));
    expect(history).toEqual({ tables: [], summary: { tablesPlayed: 0, placed: 0, wins: 0, bestPlace: null }, truncated: false });
  });

  it("lists a finished table with where the member finished, how many sat down, and the table's settings", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await tableWith(repo, [["m-ana", "Ana"], ["m-ben", "Ben"], ["m-cy", "Cy"]]);
    await repo.recordStandings({
      pokerTableId: table.pokerTableId,
      standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null }, { seatNumber: 1, finishPlace: 3, bustedHandOrdinal: 2 }, { seatNumber: 2, finishPlace: 2, bustedHandOrdinal: 5 }],
    });
    await closeTable(repo, table.pokerTableId);
    const ben = await getMemberHistory(repo, asMember("m-ben", "Ben"));
    expect(ben.tables).toHaveLength(1);
    expect(ben.tables[0]).toMatchObject({
      roomCode: table.roomCode,
      status: "finished",
      players: 3,
      finishPlace: 3,
      startingStack: 1000,
      smallBlind: 5,
      bigBlind: 10,
    });
    expect(ben.summary).toEqual({ tablesPlayed: 1, placed: 1, wins: 0, bestPlace: 3 });
    const ana = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    expect(ana.summary).toEqual({ tablesPlayed: 1, placed: 1, wins: 1, bestPlace: 1 });
  });

  it("shows an open table as playing and does not count its place yet", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await tableWith(repo, [["m-ana", "Ana"], ["m-ben", "Ben"]]);
    await repo.recordStandings({ pokerTableId: table.pokerTableId, standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null }] });
    const ana = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    expect(ana.tables[0]).toMatchObject({ status: "playing", finishPlace: 1 });
    expect(ana.summary).toEqual({ tablesPlayed: 1, placed: 0, wins: 0, bestPlace: null });
  });

  it("a finished table with no place kept is listed but never counted as a win or a best place", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await tableWith(repo, [["m-ana", "Ana"]]);
    await closeTable(repo, table.pokerTableId);
    const ana = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    expect(ana.tables[0]).toMatchObject({ status: "finished", finishPlace: null });
    expect(ana.summary).toEqual({ tablesPlayed: 1, placed: 0, wins: 0, bestPlace: null });
  });

  it("reads only this member's seats: nobody else's table, and no guest table", async () => {
    const repo = new InMemoryPokerRepository();
    await tableWith(repo, [["m-ben", "Ben"], ["m-cy", "Cy"]]);
    const ordinary = await createTable(repo);
    await joinTable(repo, ordinary.roomCode, "Guest Ana");
    const ana = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    expect(ana.tables).toEqual([]);
  });

  it("says nothing about the other players but how many there were, and nothing secret", async () => {
    const repo = new InMemoryPokerRepository();
    const table = await tableWith(repo, [["m-ana", "Ana"], ["m-ben-secret-id", "Benito Secreto"]]);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    const history = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    const wire = JSON.stringify(history);
    expect(wire).not.toContain("Benito");
    expect(wire).not.toContain("m-ben-secret-id");
    expect(wire).not.toContain("m-ana");
    expect(wire).not.toContain(table.hostToken);
    for (const seat of seats) expect(wire).not.toContain(seat.participantToken);
    expect(history.tables[0].players).toBe(2);
  });

  it("lists the newest table first, and at most the limit, saying that there are older ones", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const repo = new InMemoryPokerRepository();
    const codes: string[] = [];
    for (let i = 0; i < POKER_HISTORY_LIMIT + 1; i++) {
      codes.push((await tableWith(repo, [["m-ana", "Ana"]])).roomCode);
      vi.advanceTimersByTime(60_000);
    }
    const history = await getMemberHistory(repo, asMember("m-ana", "Ana"));
    expect(history.tables).toHaveLength(POKER_HISTORY_LIMIT);
    expect(history.truncated).toBe(true);
    expect(history.tables[0].roomCode).toBe(codes[codes.length - 1]);
    expect(history.tables.map((t) => t.roomCode)).toEqual(codes.slice(1).reverse());
    // Exactly the limit is not "more".
    const exact = new InMemoryPokerRepository();
    for (let i = 0; i < POKER_HISTORY_LIMIT; i++) {
      await tableWith(exact, [["m-ana", "Ana"]]);
      vi.advanceTimersByTime(60_000);
    }
    expect((await getMemberHistory(exact, asMember("m-ana", "Ana"))).truncated).toBe(false);
  });
});

describe("GET /api/gaming/poker/history", () => {
  let members: InMemoryGamingRepository;
  let repo: InMemoryPokerRepository;

  async function signUp(name: string): Promise<{ token: string; gamingMemberId: string }> {
    const authUserId = randomUUID();
    const record = await members.createGamingMember(authUserId, name);
    return { token: `account-${authUserId}`, gamingMemberId: record.gamingMemberId };
  }
  const get = (token?: string) =>
    historyRoute(new Request("http://localhost/api/gaming/poker/history", { headers: token ? { authorization: `Bearer ${token}` } : {} }));

  beforeEach(() => {
    members = new InMemoryGamingRepository();
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = members;
  });

  it("refuses with 401 without a token or with a bad one, and with 403 for an unfinished profile", async () => {
    const none = await get();
    expect(none.status).toBe(401);
    expect(await none.json()).toMatchObject({ code: "POKER_ACCOUNT_REQUIRED", error: "Sign in with your URBANO Gaming account to see your poker history." });
    expect((await get("garbage")).status).toBe(401);
    const unfinished = await get(`account-${randomUUID()}`);
    expect(unfinished.status).toBe(403);
    expect(await unfinished.json()).toMatchObject({ code: "POKER_PROFILE_INCOMPLETE" });
  });

  it("answers a member with their own tables only, and tells caches not to keep it", async () => {
    const ana = await signUp("Ana");
    const ben = await signUp("Ben");
    const shared = await tableWith(repo, [[ana.gamingMemberId, "Ana"], [ben.gamingMemberId, "Ben"]]);
    await tableWith(repo, [[ben.gamingMemberId, "Ben"]]);
    await repo.recordStandings({ pokerTableId: shared.pokerTableId, standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null }] });
    await closeTable(repo, shared.pokerTableId);

    const res = await get(ana.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.tables).toHaveLength(1);
    expect(body.tables[0]).toMatchObject({ roomCode: shared.roomCode, finishPlace: 1, status: "finished", players: 2 });
    expect(body.summary).toMatchObject({ tablesPlayed: 1, wins: 1, bestPlace: 1 });
    expect(JSON.stringify(body)).not.toContain(ben.gamingMemberId);
    expect(JSON.stringify(body)).not.toContain(ana.gamingMemberId);
    expect((await (await get(ben.token)).json()).summary.tablesPlayed).toBe(2);
  });

  it("takes no input but the caller's token: a member id in the query asks for nothing else", async () => {
    const ana = await signUp("Ana");
    const ben = await signUp("Ben");
    await tableWith(repo, [[ben.gamingMemberId, "Ben"]]);
    const res = await historyRoute(
      new Request(`http://localhost/api/gaming/poker/history?gamingMemberId=${ben.gamingMemberId}&member=${ben.gamingMemberId}`, {
        headers: { authorization: `Bearer ${ana.token}` },
      })
    );
    expect((await res.json()).tables).toEqual([]);
  });
});

describe("the Supabase repository's history read", () => {
  async function realRepo(client: unknown) {
    const actual = await vi.importActual<typeof import("../lib/gaming/poker/db/supabasePokerRepository")>(
      "../lib/gaming/poker/db/supabasePokerRepository"
    );
    const repo = new actual.SupabasePokerRepository("http://127.0.0.1:1", "synthetic-service-key");
    (repo as unknown as { client: unknown }).client = client;
    return repo;
  }

  /** A fake client: every query is recorded; each table answers what the test hands it. */
  function fakeClient(answers: Record<string, { data?: unknown; error?: { code?: string; message: string } | null }>) {
    const queries: Array<{ table: string; select: string; filters: Array<[string, string, unknown]>; order?: unknown; limit?: number }> = [];
    return {
      queries,
      client: {
        from: (table: string) => {
          const entry = { table, select: "", filters: [] as Array<[string, string, unknown]>, order: undefined as unknown, limit: undefined as number | undefined };
          // The first query on poker_seats is the member's own; the second counts players.
          const seatQuery = queries.filter((q) => q.table === "poker_seats").length;
          queries.push(entry);
          const answer = table === "poker_seats" ? answers[`poker_seats#${seatQuery}`] : answers[table];
          const chain: Record<string, unknown> = {
            select: (columns: string) => ((entry.select = columns), chain),
            eq: (c: string, v: unknown) => (entry.filters.push(["eq", c, v]), chain),
            in: (c: string, v: unknown) => (entry.filters.push(["in", c, v]), chain),
            order: (c: string, o: unknown) => ((entry.order = [c, o]), chain),
            limit: (n: number) => ((entry.limit = n), chain),
            then: (resolve: (v: unknown) => unknown) => resolve({ data: answer?.data ?? null, error: answer?.error ?? null }),
          };
          return chain;
        },
      },
    };
  }

  it("asks only for the member's own seats, newest first, and counts players by table without reading anyone's name or token", async () => {
    const { client, queries } = fakeClient({
      "poker_seats#0": { data: [{ poker_table_id: "t1", joined_at: "2026-12-22T20:00:00Z", stack: 0, finish_place: 3 }] },
      poker_tables: { data: [{ poker_table_id: "t1", room_code: "ABC234", max_seats: 6, closed_at: "2026-12-22T22:00:00Z", starting_stack: 1000, small_blind: 5, big_blind: 10 }] },
      "poker_seats#1": { data: [{ poker_table_id: "t1" }, { poker_table_id: "t1" }, { poker_table_id: "t1" }] },
    });
    const repo = await realRepo(client);
    const rows = await repo.listMemberHistory("member-1", 51);
    expect(rows).toEqual([
      {
        roomCode: "ABC234",
        joinedAt: "2026-12-22T20:00:00Z",
        closedAt: "2026-12-22T22:00:00Z",
        maxSeats: 6,
        startingStack: 1000,
        smallBlind: 5,
        bigBlind: 10,
        playersAtTable: 3,
        stack: 0,
        finishPlace: 3,
      },
    ]);
    expect(queries[0].filters).toContainEqual(["eq", "gaming_member_id", "member-1"]);
    expect(queries[0].order).toEqual(["joined_at", { ascending: false }]);
    expect(queries[0].limit).toBe(51);
    // The count reads nothing but the table id of each seat.
    expect(queries[2].select).toBe("poker_table_id");
    const all = queries.map((q) => q.select).join(" ");
    for (const secret of ["participant_token", "display_name", "host_token", "gaming_member_id,"]) expect(all).not.toContain(secret);
  });

  it("answers [] when the database does not have the member column yet, and raises any other failure", async () => {
    const missing = fakeClient({ "poker_seats#0": { error: { code: "42703", message: "column poker_seats.gaming_member_id does not exist" } } });
    expect(await (await realRepo(missing.client)).listMemberHistory("member-1", 51)).toEqual([]);
    const broken = fakeClient({ "poker_seats#0": { error: { code: "XX000", message: "database unavailable" } } });
    await expect((await realRepo(broken.client)).listMemberHistory("member-1", 51)).rejects.toMatchObject({ message: "database unavailable" });
  });

  it("asks for nothing more when the member has no seat", async () => {
    const { client, queries } = fakeClient({ "poker_seats#0": { data: [] } });
    expect(await (await realRepo(client)).listMemberHistory("member-1", 51)).toEqual([]);
    expect(queries).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------------------
// The page that shows the history is the member's profile («Mis participaciones» → Póker): its tests are in profilePokerHistory.test.ts.
// ------------------------------------------------------------------------------------------------------------------------------

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const openWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop()!.close();
});


// ------------------------------------------------------------------------------------------------------------------------------
// The host's switch
// ------------------------------------------------------------------------------------------------------------------------------

describe("the host page's «Keep each player's history» switch", () => {
  const HOST_HTML = read("public/host.html");

  async function openHost() {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const virtualConsole = new VirtualConsole();
    // host.html leaves for another page in some states; jsdom cannot navigate and says so. That is not a failure of the page.
    virtualConsole.on("jsdomError", (error) => {
      if ((error as { type?: string }).type !== "not-implemented") console.error(error);
    });
    const dom = new JSDOM(HOST_HTML, {
      url: "http://localhost/host.html",
      runScripts: "dangerously",
      pretendToBeVisual: true,
      virtualConsole,
      beforeParse(window) {
        const w = window as any;
        w.eval(read("public/sessionSync.js")); // the real shared polling factory, as /sessionSync.js would define it
        w.fetch = async (url: string, init: any = {}) => {
          if (init.method === "POST" && String(url) === "/api/gaming/poker/tables") {
            posts.push({ url: String(url), body: JSON.parse(init.body) });
            return { status: 400, json: async () => ({ error: "stop here" }) }; // the test only reads what was asked for
          }
          return { status: 404, json: async () => ({}) };
        };
        w.confirm = () => true;
      },
    });
    openWindows.push(dom.window);
    const win = dom.window as any;
    await tick(20);
    win.selectGame("poker");
    return { win, doc: win.document as Document, posts };
  }

  it("is there, off by default, with its explanation", async () => {
    const { doc } = await openHost();
    const box = doc.getElementById("cfg-poker-history") as HTMLInputElement;
    expect(box).not.toBeNull();
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(false);
    expect(box.closest("label")!.textContent).toContain("Keep each player's history");
    expect((box.closest("#pokerConfigFields") as HTMLElement).textContent).toContain("Nobody new can sit once the first hand is dealt.");
  });

  it("an ordinary table is asked for exactly as before: no history field at all", async () => {
    const { win, posts } = await openHost();
    await win.createPokerTable();
    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0].body).sort()).toEqual(["bigBlind", "smallBlind", "startingStack"]);
  });

  it("ticked, the table is asked for with history", async () => {
    const { win, doc, posts } = await openHost();
    (doc.getElementById("cfg-poker-history") as HTMLInputElement).checked = true;
    await win.createPokerTable();
    expect(posts[0].body).toMatchObject({ startingStack: 1000, smallBlind: 5, bigBlind: 10, recordsHistory: true });
  });
});
