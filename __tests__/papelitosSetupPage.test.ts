import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import {
  closePages,
  GAME_JS,
  guestJoins,
  hostWithRoom,
  open,
  ROOM,
  SALA_HTML,
  server,
  tick,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/**
 * URBANO Papelitos before the game (S4): settings, slips, teams and start, on several phones at once.
 * See helpers/salaHarness.ts for what is real here.
 */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const visible = (page: Page, id: string) => {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
};
/** What a person reads there: nothing when it is not on screen. */
const text = (page: Page, id: string) => (visible(page, id) ? page.$(id).textContent!.trim() : "");
const inputs = (page: Page) => [...page.$("pp-slip-inputs").querySelectorAll("input")] as HTMLInputElement[];
const values = (page: Page) => inputs(page).map((f) => f.value);
const players = (page: Page) => [...page.$("pp-players").querySelectorAll(".pp-player")].map((n) => n.textContent);
const states = (page: Page) => [...page.$("pp-players").querySelectorAll(".pp-state")].map((n) => n.textContent);
const teams = (page: Page) =>
  [...page.$("pp-teams").querySelectorAll(".pp-team")].map((team) => ({
    name: team.querySelector("h3")!.textContent,
    members: [...team.querySelectorAll("li")].map((li) => li.textContent),
  }));
const missing = (page: Page) => [...page.$("pp-missing").querySelectorAll("li")].map((li) => li.textContent);
const options = (page: Page, id: string) => [...(page.$(id) as HTMLSelectElement).options].map((o) => o.value);
const commands = (page: Page, name: string) => page.calls.filter((c) => c.method === "POST" && c.path === `/api/party/match/${name}`);

function choose(page: Page, id: string, value: string | number) {
  const select = page.$(id) as HTMLSelectElement;
  select.value = String(value);
  expect(select.value).toBe(String(value));
  select.dispatchEvent(new page.win.Event("change", { bubbles: true }));
}

function typeInto(page: Page, field: HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new page.win.Event("input", { bubbles: true }));
}

const write = (page: Page, texts: string[]) => texts.forEach((value, i) => typeInto(page, inputs(page)[i], value));

async function saveSlips(page: Page, texts: string[]) {
  write(page, texts);
  page.submit("pp-slips-form");
  await until(() => visible(page, "pp-slips-done"), "slips saved");
}

/** Waits until the server answered and the page reacted. */
async function settle() {
  for (let i = 0; i < 8; i++) await tick();
}

async function refresh(...pages: Page[]) {
  for (const page of pages) await page.refresh();
  await settle();
}

interface Setup {
  slips?: number;
  referee?: boolean;
  topic?: string;
}

async function prepare(host: Page, { slips = 2, referee = false, topic }: Setup = {}) {
  host.click("pp-prepare");
  choose(host, "pp-slips", slips);
  if (referee) host.click("pp-role-referee");
  if (topic !== undefined) typeInto(host, host.$("pp-topic") as HTMLInputElement, topic);
  host.submit("pp-config");
  await until(() => visible(host, "pp-match"), "a match");
  await settle();
}

/** A room with a match being set up and everybody already in it. */
async function table(names = ["Ana", "Beto", "Carla", "Dani"], setup: Setup = {}) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0]);
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await refresh(host);
  await prepare(host, setup);
  const pages = [host, ...guests];
  await refresh(...guests, ...pages);
  return { srv, host, guests, pages };
}

/** Everybody writes their slips; `words(i)` are person i's. */
async function everybodyWrites(pages: Page[], words = (i: number) => [`zzqx ${i}a`, `zzqx ${i}b`]) {
  for (let i = 0; i < pages.length; i++) await saveSlips(pages[i], words(i));
  await refresh(...pages);
}

async function match(srv: Server, host: Page) {
  const token = host.seats().seats[ROOM].token;
  return (await srv.env.papelitos.read(token))!;
}

// ---- tests ---------------------------------------------------------------

describe("opening a game", () => {
  it("only the host is offered to prepare one; the others are told who can", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    await refresh(host, guest);
    expect(visible(host, "pp-prepare")).toBe(true);
    expect(visible(host, "pp-wait")).toBe(false);
    expect(visible(guest, "pp-prepare")).toBe(false);
    expect(text(guest, "pp-wait")).toBe("El anfitrión puede preparar una partida.");
    // Without a game, nothing is read about one, and it sits under the people.
    expect(guest.calls.some((c) => c.path === "/api/party/match")).toBe(false);
    expect(host.$("game").nextElementSibling).toBe(host.$("room-actions"));
    expect([...host.errors, ...guest.errors]).toEqual([]);
  });

  it("the host chooses the settings in stages and the server receives exactly those", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    host.click("pp-prepare");
    expect(options(host, "pp-slips")).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(options(host, "pp-seconds")).toEqual(["30", "45", "60", "75", "90", "105", "120"]);
    expect(options(host, "pp-capacity")[0]).toBe("4");
    expect(options(host, "pp-capacity").at(-1)).toBe("20");
    expect((host.$("pp-slips") as HTMLSelectElement).value).toBe("5");
    expect((host.$("pp-seconds") as HTMLSelectElement).value).toBe("60");
    expect((host.$("pp-capacity") as HTMLSelectElement).value).toBe("20");

    choose(host, "pp-slips", 3);
    choose(host, "pp-seconds", 45);
    choose(host, "pp-capacity", 12);
    typeInto(host, host.$("pp-topic") as HTMLInputElement, "  Películas  ");
    // A poll while the host is still choosing changes nothing in the form.
    await refresh(host);
    expect((host.$("pp-slips") as HTMLSelectElement).value).toBe("3");
    expect((host.$("pp-topic") as HTMLInputElement).value).toBe("  Películas  ");

    host.submit("pp-config");
    await until(() => visible(host, "pp-match"), "a match");
    await settle();
    expect(host.calls.find((c) => c.method === "POST" && c.path === "/api/party/match")!.body).toEqual({
      hostPlays: true,
      config: { slipsPerPlayer: 3, turnSeconds: 45, capacity: 12, topic: "Películas" },
    });
    expect(text(host, "pp-topic-line")).toBe("Tema: Películas");
    expect(text(host, "pp-rules-line")).toBe("Papelitos por persona: 3 · Turnos de 45 segundos");
    expect(inputs(host)).toHaveLength(3);
    expect(players(host)).toEqual(["Ana"]);
    expect(visible(host, "pp-config")).toBe(false);
    expect(host.errors).toEqual([]);
  });

  it("the game goes first on the screen and the invitation folds away, one tap from coming back", async () => {
    const { host } = await table(["Ana", "Beto"]);
    expect(host.$("game").nextElementSibling).toBe(host.$("invite-card"));
    expect(visible(host, "room-qr")).toBe(false);
    expect(visible(host, "room-code")).toBe(true);
    expect(text(host, "btn-invite")).toBe("Invitar a más personas");

    host.click("btn-invite");
    expect(visible(host, "room-qr")).toBe(true);
    expect(visible(host, "room-link")).toBe(true);
    expect(text(host, "btn-invite")).toBe("Ocultar la invitación");
    await refresh(host);
    expect(visible(host, "room-qr")).toBe(true); // a poll does not fold it again
    host.click("btn-invite");
    expect(visible(host, "room-qr")).toBe(false);
  });

  it("everybody in the room enters the game by themselves and gets the slips to write", async () => {
    const { pages, guests } = await table();
    for (const page of pages) {
      expect(players(page)).toEqual(["Ana", "Beto", "Carla", "Dani"]);
      expect(inputs(page)).toHaveLength(2);
      expect(visible(page, "pp-slips-form")).toBe(true);
      expect(page.errors).toEqual([]);
    }
    for (const guest of guests) expect(commands(guest, "join")).toHaveLength(1);
    expect(visible(guests[0], "pp-edit-config")).toBe(false);
    expect(visible(guests[0], "pp-cancel-match")).toBe(false);
    expect(visible(guests[0], "pp-teams-host")).toBe(false);
    expect(visible(guests[0], "pp-start")).toBe(false);
  });

  it("a person who arrives while it is being set up enters it too", async () => {
    const { srv, host } = await table(["Ana", "Beto"]);
    const late = await guestJoins(srv, "Elena");
    await until(() => visible(late, "pp-slips-form"), "the slips");
    await refresh(host);
    expect(players(host)).toEqual(["Ana", "Beto", "Elena"]);
  });

  it("a host who only referees writes nothing, and everybody is told", async () => {
    const { host, guests } = await table(["Ana", "Beto", "Carla"], { referee: true });
    expect(text(host, "pp-out-text")).toBe("Vas a arbitrar: no escribís papelitos ni estás en un equipo.");
    expect(visible(host, "pp-slips-form")).toBe(false);
    expect(players(host)).toEqual(["Beto", "Carla"]);
    expect(text(guests[0], "pp-referee")).toBe("Ana arbitra y no juega.");

    // Changing their mind is one tap.
    host.click("pp-join");
    await until(() => visible(host, "pp-slips-form"), "the slips");
    await refresh(guests[0]);
    expect(players(guests[0])).toEqual(["Beto", "Carla", "Ana"]);
    expect(visible(guests[0], "pp-referee")).toBe(false);
  });

  it("a phone that refuses to store anything still does not walk a former referee into the game", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    host.win.localStorage.setItem = () => {
      throw new Error("blocked");
    };
    await refresh(host);
    await prepare(host, { referee: true });
    host.action("Beto", "host");
    host.click("dialog-confirm");
    await until(() => !visible(host, "pp-cancel-match"), "the controls left");
    await refresh(host, host);
    expect(commands(host, "join")).toHaveLength(0);
    expect(text(host, "pp-out-text")).toBe("No estás jugando esta partida.");
  });

  it("a full game says so instead of trying to get in", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    host.click("pp-prepare");
    choose(host, "pp-capacity", 4);
    host.submit("pp-config");
    await until(() => visible(host, "pp-match"), "a match");
    const guests: Page[] = [];
    for (const name of ["Beto", "Carla", "Dani", "Elena"]) {
      guests.push(await guestJoins(srv, name));
      await refresh(guests.at(-1)!);
    }
    const out = guests[3];
    expect(text(out, "pp-out-text")).toBe("La partida está llena.");
    expect(visible(out, "pp-join")).toBe(false);
    await refresh(out, out);
    expect(commands(out, "join")).toHaveLength(0);
  });

  it("a refused automatic entry is not repeated over and over", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await prepare(host);
    srv.env.papelitos.join = async () => {
      throw new Error("boom");
    };
    const guest = await guestJoins(srv, "Beto");
    await refresh(guest, guest, guest);
    expect(commands(guest, "join")).toHaveLength(1);
    expect(text(guest, "pp-error-mine")).toBe("Algo salió mal. Probá de nuevo.");
    expect(visible(guest, "pp-join")).toBe(true);
  });

  it("an automatic entry lost to a bad connection is tried again", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await prepare(host);
    const guest = open(srv, { url: `/sala.html?sala=${ROOM}` });
    await until(() => guest.view() === "entry", "entry");
    // The connection drops exactly on the way into the game, once.
    const send = guest.win.fetch;
    let lost = 0;
    guest.win.fetch = async (url: string, init: any) => {
      if (url === "/api/party/match/join" && lost === 0) {
        lost += 1;
        throw new TypeError("offline");
      }
      return send(url, init);
    };
    guest.type("join-name", "Beto");
    guest.submit("form-join");
    await until(() => text(guest, "pp-error-mine") === "Sin conexión. Probá de nuevo.", "the lost entry");
    expect(visible(guest, "pp-slips-form")).toBe(false);
    await refresh(guest);
    expect(visible(guest, "pp-slips-form")).toBe(true);
    expect(text(guest, "pp-error-mine")).toBe("");
  });
});

describe("writing slips", () => {
  it("nothing is sent with a slip missing, and a repeated one is refused by the server", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    write(guest, ["Cristiano Ronaldo", "   "]);
    guest.submit("pp-slips-form");
    await settle();
    expect(text(guest, "pp-error-mine")).toBe("Completá todos los papelitos.");
    expect(commands(guest, "slips")).toHaveLength(0);

    write(guest, ["Avengers", "AVENGERS"]);
    guest.submit("pp-slips-form");
    await until(() => text(guest, "pp-error-mine") === "Escribiste el mismo papelito dos veces.", "the refusal");
    expect(values(guest)).toEqual(["Avengers", "AVENGERS"]); // nothing is lost
  });

  it("once saved the words leave the screen, and come back only when asked", async () => {
    const { host, guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    await saveSlips(guest, ["Cristiano Ronaldo", "Avengers"]);
    expect(commands(guest, "slips")[0].body.slips).toEqual(["Cristiano Ronaldo", "Avengers"]);
    expect(inputs(guest)).toHaveLength(0);
    expect(guest.doc.body.innerHTML).not.toContain("Cristiano");
    expect([...guest.phone.tab.values(), ...guest.phone.storage.values()].join()).not.toContain("Cristiano");
    expect(text(guest, "pp-slips-done")).toContain("Tus papelitos están listos");

    // Others learn that Beto is ready, never what Beto wrote.
    await refresh(host);
    expect(states(host)).toEqual(["Escribiendo", "Listo"]);
    expect(host.doc.body.innerHTML).not.toContain("Cristiano");
    expect(values(host)).toEqual(["", ""]);

    guest.click("pp-slips-edit");
    expect(values(guest)).toEqual(["Cristiano Ronaldo", "Avengers"]);
    await saveSlips(guest, ["Shakira", "Avengers"]);
    guest.click("pp-slips-edit");
    expect(values(guest)).toEqual(["Shakira", "Avengers"]);
  });

  it("polling never erases what is being typed, and a reload of the tab brings it back", async () => {
    const { srv, guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    typeInto(guest, inputs(guest)[0], "a medio escri");
    inputs(guest)[0].focus();
    const field = inputs(guest)[0];
    await guestJoins(srv, "Carla"); // something changes in the room
    await refresh(guest, guest);
    expect(inputs(guest)[0]).toBe(field);
    expect(field.value).toBe("a medio escri");
    expect(guest.doc.activeElement).toBe(field);

    const reloaded = open(srv, { url: `/sala.html?sala=${ROOM}`, phone: guest.phone, sameTab: true });
    await until(() => inputs(reloaded).length === 2, "the slips again");
    expect(values(reloaded)).toEqual(["a medio escri", ""]);
  });

  it("an older read arriving late does not bring the form back after saving", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    // Hold the match read, not the room read before it.
    const realRead = guest.win.fetch;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holding = true;
    guest.win.fetch = async (url: string, init: any) => {
      const response = await realRead(url, init);
      if (holding && url === "/api/party/match" && init.method === "GET") {
        holding = false;
        await held;
      }
      return response;
    };
    const stale = guest.win.UrbanoSala.refresh();
    await settle();
    await saveSlips(guest, ["uno", "dos"]);
    release();
    await stale;
    await settle();
    expect(visible(guest, "pp-slips-done")).toBe(true);
    expect(visible(guest, "pp-slips-form")).toBe(false);
  });

  it("without connection it says so and keeps the words", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    write(guest, ["uno", "dos"]);
    guest.network.online = false;
    guest.submit("pp-slips-form");
    await until(() => text(guest, "pp-error-mine") === "Sin conexión. Probá de nuevo.", "the notice");
    expect(values(guest)).toEqual(["uno", "dos"]);
    guest.network.online = true;
    guest.submit("pp-slips-form");
    await until(() => visible(guest, "pp-slips-done"), "saved");
    expect(text(guest, "pp-error-mine")).toBe("");
  });

  it("a seat recovered on another phone starts with empty slips", async () => {
    const { srv, host, guests } = await table(["Ana", "Beto"]);
    await saveSlips(guests[0], ["secreto uno", "secreto dos"]);
    await refresh(host);
    host.action("Beto", "recover");
    await until(() => !host.$("dialog").hidden, "the link");
    const link = text(host, "dialog-link");
    host.click("dialog-cancel");

    const other = open(srv, { url: link.replace("http://localhost", "") });
    other.click("btn-claim");
    await until(() => inputs(other).length === 2, "the slips");
    expect(values(other)).toEqual(["", ""]);
    expect(other.doc.body.innerHTML).not.toContain("secreto");
    expect(players(other)).toEqual(["Ana", "Beto"]);
  });
});

describe("who plays", () => {
  it("the host can take someone out; that person is not put back in until they ask", async () => {
    const { host, guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    (host.$("pp-players").querySelector('[aria-label="Opciones de Beto en la partida"]') as HTMLElement).click();
    host.click(host.$("pp-players").querySelector(".pp-remove")!);
    expect(text(host, "dialog-title")).toBe("¿Sacar a Beto de la partida?");
    await settle();
    expect(commands(host, "remove-player")).toHaveLength(0); // nothing before the confirmation
    host.click("dialog-confirm");
    await until(() => players(host).length === 1, "taken out");

    await refresh(guest, guest);
    expect(text(guest, "pp-out-text")).toBe("No estás jugando esta partida.");
    expect(commands(guest, "join")).toHaveLength(1); // the one from the beginning
    expect(guest.names()).toEqual(["Ana", "Beto"]); // still in the room

    guest.click("pp-join");
    await until(() => visible(guest, "pp-slips-form"), "back in");
    await refresh(host);
    expect(players(host)).toEqual(["Ana", "Beto"]);
  });

  it("leaving asks first when slips would be lost, and holds after a reload", async () => {
    const { srv, host, guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    await saveSlips(guest, ["uno", "dos"]);
    guest.click("pp-leave");
    expect(text(guest, "dialog-title")).toBe("¿No vas a jugar?");
    guest.click("dialog-confirm");
    await until(() => visible(guest, "pp-join"), "out");

    const reloaded = open(srv, { url: `/sala.html?sala=${ROOM}`, phone: guest.phone });
    await until(() => visible(reloaded, "pp-join"), "still out");
    await refresh(reloaded, host);
    expect(commands(reloaded, "join")).toHaveLength(0);
    expect(players(host)).toEqual(["Ana"]);
  });

  it("with nothing written, leaving is a single tap", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    guests[0].click("pp-leave");
    await until(() => visible(guests[0], "pp-join"), "out");
    expect(guests[0].$("dialog").hidden).toBe(true);
  });

  it("a new host takes over the controls, and a referee who hands over is not made to play", async () => {
    const { host, guests } = await table(["Ana", "Beto", "Carla"], { referee: true });
    host.action("Beto", "host");
    host.click("dialog-confirm");
    await until(() => !visible(host, "pp-cancel-match"), "the controls left");
    await refresh(guests[0], host, host);
    expect(visible(guests[0], "pp-cancel-match")).toBe(true);
    expect(visible(guests[0], "pp-edit-config")).toBe(true);
    expect(commands(host, "join")).toHaveLength(0);
    expect(players(host)).toEqual(["Beto", "Carla"]);
  });
});

describe("teams", () => {
  it("need four people", async () => {
    const { host } = await table(["Ana", "Beto", "Carla"]);
    expect(visible(host, "pp-teams-few")).toBe(true);
    expect(visible(host, "pp-teams-host")).toBe(false);
  });

  it("can be drawn, in as many as the players allow, and everybody sees them", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto", "Carla", "Dani", "Elena"]);
    expect(options(host, "pp-team-count")).toEqual(["2"]);
    host.click("pp-random");
    await until(() => teams(host).length === 2, "two teams");
    await refresh(...pages);
    expect(teams(guests[2])).toEqual(teams(host));
    expect(teams(host).map((t) => t.name)).toEqual(["Equipo 1", "Equipo 2"]);
    expect(teams(host).flatMap((t) => t.members).sort()).toEqual(["Ana", "Beto", "Carla", "Dani", "Elena"]);
    expect(commands(host, "teams-random")[0].body.teamCount).toBe(2);
  });

  it("offers more teams when there are enough people", async () => {
    const { host } = await table(["Ana", "Beto", "Carla", "Dani", "Elena", "Fede"]);
    expect(options(host, "pp-team-count")).toEqual(["2", "3"]);
    choose(host, "pp-team-count", 3);
    await refresh(host);
    expect((host.$("pp-team-count") as HTMLSelectElement).value).toBe("3"); // a poll does not undo the choice
    host.click("pp-random");
    await until(() => teams(host).length === 3, "three teams");
  });

  const pool = (page: Page) => [...page.$("pp-manual-pool").querySelectorAll("button")].map((b) => b.textContent);
  const block = (page: Page, index: number) => page.$("pp-manual-teams").children[index] as HTMLElement;
  const inTeam = (page: Page, index: number) => [...block(page, index).querySelectorAll(".pp-chip")].map((b) => b.textContent);
  const tapPool = (page: Page, name: string) =>
    page.click([...page.$("pp-manual-pool").querySelectorAll("button")].find((b) => b.textContent === name)!);

  it("can be made by hand, keeping the order of the taps and the names", async () => {
    const { srv, host, guests, pages } = await table(["Ana", "Beto", "Carla", "Dani"]);
    host.click("pp-manual-open");
    expect(pool(host)).toEqual(["Ana", "Beto", "Carla", "Dani"]);
    expect((host.$("pp-manual-save") as HTMLButtonElement).disabled).toBe(true);

    tapPool(host, "Carla");
    tapPool(host, "Ana");
    host.click(block(host, 1).querySelector(".pp-pick")!);
    tapPool(host, "Dani");
    expect(inTeam(host, 0)).toEqual(["1. Carla", "2. Ana"]);
    expect(inTeam(host, 1)).toEqual(["1. Dani"]);
    expect(text(host, "pp-manual-missing")).toBe("Falta ubicar a Beto.");
    tapPool(host, "Beto");
    expect((host.$("pp-manual-save") as HTMLButtonElement).disabled).toBe(false);

    // Tapping a name inside a team takes it out; tapping it again puts it at the end.
    host.click(block(host, 0).querySelector(".pp-chip")!);
    expect(inTeam(host, 0)).toEqual(["1. Ana"]);
    expect(text(host, "pp-manual-missing")).toBe("Falta ubicar a Carla.");
    host.click(block(host, 0).querySelector(".pp-pick")!);
    tapPool(host, "Carla");

    const name = block(host, 0).querySelector("input") as HTMLInputElement;
    typeInto(host, name, "Los Cuervos");
    name.focus();
    await refresh(host, host);
    expect(block(host, 0).querySelector("input")).toBe(name);
    expect(name.value).toBe("Los Cuervos");
    expect(host.doc.activeElement).toBe(name);
    expect(inTeam(host, 0)).toEqual(["1. Ana", "2. Carla"]);

    host.click("pp-manual-save");
    await until(() => teams(host).length === 2 && !visible(host, "pp-manual"), "saved");
    const saved = (await match(srv, host)).teams;
    const nameOf = new Map((await match(srv, host)).players.map((p) => [p.memberId, p.displayName]));
    expect(saved.map((t) => [t.name, t.memberIds.map((id) => nameOf.get(id))])).toEqual([
      ["Los Cuervos", ["Ana", "Carla"]],
      [null, ["Dani", "Beto"]],
    ]);
    await refresh(...pages);
    expect(teams(guests[0])).toEqual([
      { name: "Los Cuervos", members: ["Ana", "Carla"] },
      { name: "Equipo 2", members: ["Dani", "Beto"] },
    ]);

    // Opening it again starts from what is saved.
    host.click("pp-manual-open");
    expect(inTeam(host, 0)).toEqual(["1. Ana", "2. Carla"]);
    expect((block(host, 0).querySelector("input") as HTMLInputElement).value).toBe("Los Cuervos");
    expect(pool(host)).toEqual([]);
  });

  it("follows who is really playing while they are being made", async () => {
    const { host, guests } = await table(["Ana", "Beto", "Carla", "Dani", "Elena", "Fede"]);
    host.click("pp-manual-open");
    choose(host, "pp-manual-count", 3);
    for (const [index, names] of [["Ana", "Beto"], ["Carla", "Dani"], ["Elena", "Fede"]].entries()) {
      host.click(block(host, index).querySelector(".pp-pick")!);
      names.forEach((name) => tapPool(host, name));
    }
    guests[0].click("pp-leave"); // Beto
    await until(() => visible(guests[0], "pp-join"), "left");
    await refresh(host);
    expect(inTeam(host, 0)).toEqual(["1. Ana"]);
    expect(host.$("pp-manual-teams").children).toHaveLength(2); // five people no longer make three teams
    expect(pool(host)).toEqual(["Elena", "Fede"]);
    expect((host.$("pp-manual-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("are dropped when someone else comes in, and the screen says what is missing", async () => {
    const { srv, host, pages } = await table();
    host.click("pp-random");
    await until(() => teams(host).length === 2, "teams");
    const late = await guestJoins(srv, "Elena");
    await until(() => inputs(late).length === 2, "in");
    await refresh(...pages);
    expect(teams(host)).toEqual([]);
    expect(visible(host, "pp-no-teams")).toBe(true);
    expect(missing(host)).toContain("Faltan los equipos.");
  });
});

describe("starting", () => {
  it("says what is missing and only opens the button when nothing is", async () => {
    const { host, guests, pages } = await table();
    const start = () => host.$("pp-start") as HTMLButtonElement;
    expect(start().disabled).toBe(true);
    expect(missing(host)).toEqual(["Falta que escriban: Ana, Beto, Carla, Dani.", "Faltan los equipos."]);

    await everybodyWrites(pages);
    expect(missing(host)).toEqual(["Faltan los equipos."]);
    expect(start().disabled).toBe(true);

    host.click("pp-random");
    await until(() => teams(host).length === 2, "teams");
    expect(missing(host)).toEqual(["Todo listo: 4 jugadores en 2 equipos."]);
    expect(start().disabled).toBe(false);
    await refresh(guests[0]);
    expect(text(guests[0], "pp-start-wait")).toBe("El anfitrión empieza cuando esté todo listo.");
  });

  it("asks first, then locks every phone into the game and takes the slips off every screen", async () => {
    const { host, guests, pages } = await table();
    await everybodyWrites(pages);
    host.click("pp-random");
    await until(() => teams(host).length === 2, "teams");
    guests[0].click("pp-slips-edit"); // someone is looking at their slips again
    expect(values(guests[0])).toEqual(["zzqx 1a", "zzqx 1b"]);

    host.click("pp-start");
    expect(text(host, "dialog-title")).toBe("¿Empezar la partida?");
    await settle();
    expect(commands(host, "start")).toHaveLength(0);
    host.click("dialog-confirm");
    await until(() => visible(host, "pp-playing"), "playing");
    await refresh(...pages);

    for (const page of pages) {
      expect(visible(page, "pp-playing")).toBe(true);
      expect(visible(page, "pp-mine")).toBe(false);
      expect(visible(page, "pp-start-card")).toBe(false);
      expect(visible(page, "invite-card")).toBe(false); // nobody joins a started game
      expect(teams(page)).toHaveLength(2);
      expect(page.doc.body.innerHTML).not.toContain("zzqx");
      expect(inputs(page)).toHaveLength(0);
      expect([...page.phone.tab.values()].join()).not.toContain("zzqx");
      expect(page.errors).toEqual([]);
    }
    expect(visible(host, "pp-cancel-match")).toBe(true);
    expect(visible(guests[0], "pp-cancel-match")).toBe(false);
  });

  it("shows why the server refused", async () => {
    const { host, guests, pages } = await table();
    await everybodyWrites(pages);
    host.click("pp-random");
    await until(() => teams(host).length === 2, "teams");
    host.click("pp-start");
    guests[2].click("pp-leave"); // someone leaves while the question is on screen
    await until(() => !guests[2].$("dialog").hidden, "asking");
    guests[2].click("dialog-confirm");
    await until(() => visible(guests[2], "pp-join"), "left");
    host.click("dialog-confirm");
    await until(() => text(host, "pp-error-start") !== "", "the refusal");
    expect(text(host, "pp-error-start")).toBe("Faltan jugadores.");
    expect(visible(host, "pp-playing")).toBe(false);
  });

  it("can be cancelled: the room stays and the invitation comes back", async () => {
    const { host, guests, pages } = await table();
    typeInto(guests[0], inputs(guests[0])[0], "no terminé");
    host.click("pp-cancel-match");
    expect(text(host, "dialog-title")).toBe("¿Cancelar la partida?");
    host.click("dialog-confirm");
    await until(() => visible(host, "pp-idle"), "cancelled");
    await refresh(...pages);
    for (const page of pages) {
      expect(visible(page, "pp-idle")).toBe(true);
      expect(visible(page, "pp-match")).toBe(false);
      expect(visible(page, "room-qr")).toBe(true);
      expect(visible(page, "btn-invite")).toBe(false);
      expect(page.$("game").nextElementSibling).toBe(page.$("room-actions"));
      expect(page.names()).toHaveLength(4);
    }
    expect([...guests[0].phone.tab.values()].join()).not.toContain("no terminé");
    expect(guests[0].doc.body.innerHTML).not.toContain("no terminé");
  });
});

describe("changing the settings", () => {
  it("asks before a change that erases written slips, and keeps what is half typed", async () => {
    const { host, guests, pages } = await table(["Ana", "Beto"]);
    await saveSlips(guests[0], ["uno", "dos"]);
    typeInto(host, inputs(host)[0], "a medias");
    await refresh(...pages);

    host.click("pp-edit-config");
    expect(visible(host, "pp-role")).toBe(false);
    expect((host.$("pp-slips") as HTMLSelectElement).value).toBe("2");
    choose(host, "pp-slips", 3);
    host.submit("pp-config");
    expect(text(host, "dialog-title")).toBe("¿Cambiar la cantidad de papelitos?");
    await settle();
    expect(commands(host, "config")).toHaveLength(0);
    host.click("dialog-confirm");
    await until(() => inputs(host).length === 3, "three fields");
    expect(values(host)).toEqual(["a medias", "", ""]);

    await refresh(guests[0]);
    expect(inputs(guests[0])).toHaveLength(3);
    expect(values(guests[0])).toEqual(["", "", ""]);
  });

  it("does not ask when nothing written is lost, and never offers fewer places than players", async () => {
    const { host } = await table(["Ana", "Beto", "Carla", "Dani", "Elena"]);
    host.click("pp-edit-config");
    expect(options(host, "pp-capacity")[0]).toBe("5");
    typeInto(host, host.$("pp-topic") as HTMLInputElement, "Fútbol");
    host.submit("pp-config");
    expect(host.$("dialog").hidden).toBe(true);
    await until(() => text(host, "pp-topic-line") === "Tema: Fútbol", "saved");
    expect(visible(host, "pp-config")).toBe(false);
  });
});

describe("what people type is only ever text (LG-2)", () => {
  it("names, topic, team names and slips never become markup", async () => {
    const evil = '<img src=x onerror="window.pwned=1">';
    const { host, guests, pages } = await table(["Ana", "<b>Beto</b>", "Carla", "Dani"], { topic: evil });
    await everybodyWrites(pages, (i) => [`<i>${i}</i>`, `"><script>window.pwned=1</script>${i}`]);
    host.click("pp-manual-open");
    const names = ["Ana", "<b>Beto</b>"];
    for (const name of names) host.click([...host.$("pp-manual-pool").querySelectorAll("button")].find((b) => b.textContent === name)!);
    host.click(host.$("pp-manual-teams").children[1].querySelector(".pp-pick")!);
    for (const name of ["Carla", "Dani"]) host.click([...host.$("pp-manual-pool").querySelectorAll("button")].find((b) => b.textContent === name)!);
    typeInto(host, host.$("pp-manual-teams").children[0].querySelector("input") as HTMLInputElement, "<u>equipo</u>");
    host.click("pp-manual-save");
    await until(() => teams(host).length === 2 && !visible(host, "pp-manual"), "saved");
    guests[0].click("pp-slips-edit");
    await refresh(...pages);

    for (const page of pages) {
      expect(page.$("game").querySelectorAll("img, b, i, u, script")).toHaveLength(0);
      expect(page.win.pwned).toBeUndefined();
      expect(text(page, "pp-topic-line")).toBe(`Tema: ${evil}`);
      expect(teams(page)[0].name).toBe("<u>equipo</u>");
      expect(players(page)).toContain("<b>Beto</b>");
    }
    expect(values(guests[0])[0]).toBe("<i>1</i>");
  });
});

describe("two languages", () => {
  const strings = () => open(server()).win.UrbanoPapelitos.strings as { es: Record<string, string>; en: Record<string, string> };

  it("both languages have the same words, and every word the screens use exists", () => {
    const { es, en } = strings();
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const doc = new JSDOM(SALA_HTML).window.document;
    const nodes = [...doc.querySelectorAll("[data-pp]")];
    expect(nodes.length).toBeGreaterThan(25);
    for (const node of nodes) expect(node.textContent!.trim(), node.getAttribute("data-pp")!).toBe(es[node.getAttribute("data-pp")!]);

    const code = GAME_JS.slice(GAME_JS.indexOf("function create(api)"));
    const used = new Set<string>();
    for (const m of code.matchAll(/\bt\("([^"]+)"|"(err\.[A-Za-z_]+)"|confirm\("([^"]+)"/g)) {
      if (m[1]) used.add(m[1]);
      if (m[2]) used.add(m[2]);
      if (m[3]) ["title", "body", "ok"].forEach((part) => used.add(`${m[3]}.${part}`));
    }
    for (const m of code.matchAll(/t\([^"()]*\? "([^"]+)" : "([^"]+)"/g)) used.add(m[1]).add(m[2]);
    expect(used.size).toBeGreaterThan(30);
    for (const key of used) expect(es[key], key).toBeDefined();
  });

  it("every refusal the server can give these screens has its own words", () => {
    const { es } = strings();
    const handled = [
      "DUPLICATE_OWN_SLIP", "INVALID_SLIP", "WRONG_SLIP_COUNT", "INVALID_CONFIG", "MATCH_FULL", "INVALID_TEAMS", "NOT_ENOUGH_PLAYERS",
      "SLIPS_MISSING", "TEAMS_NOT_SET", "NOT_HOST", "NOT_IN_SETUP", "NOT_A_PLAYER", "MATCH_ACTIVE", "MATCH_NOT_FOUND", "MATCH_CHANGED",
    ];
    for (const code of handled) expect(es[`err.${code}`], code).toBeDefined();
  });

  it("switching to English translates the screens without touching what is typed", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    typeInto(guest, inputs(guest)[0], "Shakira");
    const field = inputs(guest)[0];
    guest.click(guest.doc.querySelector('[data-lang="en"]')!);
    await settle();
    expect(inputs(guest)[0]).toBe(field);
    expect(field.value).toBe("Shakira");
    expect(field.getAttribute("aria-label")).toBe("Slip 1");
    expect(text(guest, "pp-slips-save")).toBe("Save my slips");
    expect(text(guest, "pp-players-title")).toBe("Players (2 of 20)");
    expect(states(guest)).toEqual(["Writing", "Writing"]);
    expect(text(guest, "btn-invite")).toBe("Invite more people");
  });

  it("a question already on screen changes language too", async () => {
    const { host } = await table(["Ana", "Beto"]);
    host.click("pp-cancel-match");
    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(text(host, "dialog-title")).toBe("Cancel the game?");
    expect(text(host, "dialog-confirm")).toBe("Cancel the game");
  });
});

describe("the phone leaves", () => {
  it("going to another room takes the game and the slips off the page", async () => {
    const { guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    typeInto(guest, inputs(guest)[0], "secreto");
    guest.click("btn-other");
    expect(guest.view()).toBe("entry");
    expect(inputs(guest)).toHaveLength(0);
    expect(guest.doc.body.innerHTML).not.toContain("secreto");
    expect([...guest.phone.storage.values()].join()).not.toContain("secreto");
  });

  it("a game cancelled while this tab was reloading leaves nothing typed behind", async () => {
    const { srv, host, guests } = await table(["Ana", "Beto"]);
    const guest = guests[0];
    typeInto(guest, inputs(guest)[0], "secreto");
    guest.network.online = false; // the page being replaced never learns of the cancellation
    host.click("pp-cancel-match");
    host.click("dialog-confirm");
    await until(() => visible(host, "pp-idle"), "cancelled");
    expect([...guest.phone.tab.values()].join()).toContain("secreto");

    const reloaded = open(srv, { url: `/sala.html?sala=${ROOM}`, phone: guest.phone, sameTab: true });
    await until(() => visible(reloaded, "pp-idle"), "no game");
    expect([...reloaded.phone.tab.values()].join()).not.toContain("secreto");
  });

  it("closing the room erases what was typed for it", async () => {
    const { host } = await table(["Ana", "Beto"]);
    typeInto(host, inputs(host)[0], "secreto");
    host.click("btn-close-room");
    host.click("dialog-confirm");
    await until(() => host.view() === "entry", "closed");
    expect([...host.phone.tab.values(), ...host.phone.storage.values()].join()).not.toContain("secreto");
    expect(host.doc.body.innerHTML).not.toContain("secreto");
    expect(host.errors).toEqual([]);
  });
});
