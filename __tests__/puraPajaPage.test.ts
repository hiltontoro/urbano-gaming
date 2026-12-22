import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import {
  closePages,
  guestJoins,
  hostWithRoom,
  open,
  ROOM,
  server,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/** URBANO Pura Paja on the Sala screen, on several phones at once. See helpers/salaHarness.ts for what is real here. */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const NAMES = ["Ana", "Beto", "Carla", "Dani"];

function visible(page: Page, id: string) {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
}

const text = (page: Page, id: string) => page.$(id).textContent!;
const value = (page: Page, id: string) => (page.$(id) as HTMLTextAreaElement).value;
const disabled = (page: Page, id: string) => (page.$(id) as HTMLButtonElement).disabled;
const refresh = async (...pages: Page[]) => {
  for (const page of pages) await page.refresh();
};
const header = (page: Page) => [page.$("sala-mark").getAttribute("src"), text(page, "sala-title"), page.doc.title];

async function table(names: string[] = NAMES) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0], { url: "/sala.html?juego=pura-paja" });
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await host.refresh();
  return { srv, host, guests, pages: [host, ...guests] };
}

async function writing(names: string[] = NAMES) {
  const t = await table(names);
  t.host.click("pj-prepare");
  t.host.submit("pj-config");
  await until(() => visible(t.host, "pj-write"), "dealt");
  await refresh(...t.pages);
  return t;
}

const stored = async (srv: Server) => (await srv.repo.getLatestPuraPajaMatch((await srv.repo.getRoomByCode(ROOM))!.id))!.match;

const mine = (name: string) => ({ truth1: `${name} tiene un perro`, truth2: `${name} sabe cocinar`, lie: `${name} voló en globo` });

/** Waits until the command this phone just sent has been answered and the room read again. */
async function sent(page: Page, from: number, command: string) {
  await until(() => {
    const at = page.calls.findIndex((c, i) => i >= from && c.method === "POST" && c.path.endsWith(command));
    return at !== -1 && page.calls.slice(at + 1).some((c) => c.path === "/api/party/room");
  }, `${command} taken`);
}

function fill(page: Page, written: { truth1: string; truth2: string; lie: string }) {
  page.type("pj-truth1", written.truth1);
  page.type("pj-truth2", written.truth2);
  page.type("pj-lie", written.lie);
}

async function write(page: Page, written: { truth1: string; truth2: string; lie: string }) {
  await page.refresh();
  fill(page, written);
  const from = page.calls.length;
  page.submit("pj-form");
  await sent(page, from, "/pura-paja/write");
}

async function started(names: string[] = NAMES, writers: string[] = names) {
  const t = await writing(names);
  for (let i = 0; i < names.length; i++) if (writers.includes(names[i])) await write(t.pages[i], mine(names[i]));
  await refresh(...t.pages);
  t.host.click("pj-start-turns");
  if (writers.length < names.length) t.host.click("dialog-confirm");
  await until(() => visible(t.host, "pj-vote-part"), "turns started");
  await refresh(...t.pages);
  return t;
}

/** Who has the turn, and the phones that vote. */
async function seatsOfTurn(t: Awaited<ReturnType<typeof started>>) {
  const open = (await stored(t.srv)).open!;
  const players = (await stored(t.srv)).players;
  const name = players.find((p) => p.memberId === open.authorId)!.displayName;
  const author = t.pages[NAMES.indexOf(name)];
  return { open, name, author, voters: t.pages.slice(0, players.length).filter((p) => p !== author) };
}

const statements = (page: Page, box: "pj-choices" | "pj-answers" = "pj-choices") =>
  [...page.doc.querySelectorAll<HTMLElement>(`#${box} .pj-statement`)];

async function vote(page: Page, index: number) {
  await page.refresh();
  const from = page.calls.length;
  statements(page)[index].click();
  await sent(page, from, "/pura-paja/vote");
}

async function press(page: Page, id: string, command: string, confirmIt = false) {
  await page.refresh();
  const from = page.calls.length;
  page.click(id);
  if (confirmIt) page.click("dialog-confirm");
  await sent(page, from, command);
}

// ---- tests ---------------------------------------------------------------

describe("choosing the game", () => {
  it("the header follows the link, and the room offers its games with the asked one first", async () => {
    const asked = open(server(), { url: "/sala.html?juego=pura-paja" });
    await until(() => asked.view() === "entry", "entry");
    expect(header(asked)).toEqual(["/purapaja-mark.svg", "URBANO Pura Paja", "Pura Paja — URBANO Gaming"]);
    expect(asked.errors).toEqual([]);

    const { host, guests } = await table(["Ana", "Beto", "Carla"]);
    expect(["pj-idle", "pp-idle", "im-idle", "pz-idle", "cf-idle"].map((id) => visible(host, id))).toEqual([true, true, true, true, true]);
    expect(host.$("games").getAttribute("data-current")).toBe("PURA_PAJA");
    expect([visible(guests[0], "pj-idle"), visible(guests[0], "pj-prepare")]).toEqual([true, false]);
  });

  it("says who plays and asks for at least three", async () => {
    const { host, guests } = await table();
    host.click("pj-prepare");
    expect(text(host, "pj-config-hint")).toBe("4 personas. Cada quien escribe dos verdades y una mentira; después se vota cuál es la paja.");
    expect(visible(guests[0], "pj-config")).toBe(false);
    const boxes = () => [...host.doc.querySelectorAll<HTMLInputElement>("#pj-players input")];
    boxes()[3].click();
    boxes()[2].click();
    expect(text(host, "pj-config-hint")).toBe("Se necesitan al menos 3 personas.");
    expect(disabled(host, "pj-start")).toBe(true);
  });

  it("steps aside while another game's match is on", async () => {
    const { host, pages } = await table(["Ana", "Beto"]);
    host.click("pp-prepare");
    host.submit("pp-config");
    await until(() => visible(host, "pp-match"), "a Papelitos match");
    await refresh(...pages);
    for (const page of pages) {
      expect(visible(page, "pj-idle")).toBe(false);
      expect(page.errors).toEqual([]);
    }
  });
});

describe("writing (PP-3 to PP-6)", () => {
  it("never takes away what somebody is typing, and says whether it is saved", async () => {
    const { pages, host, guests } = await writing();
    const beto = guests[0];
    for (const page of pages) expect(visible(page, "pj-form")).toBe(true);
    expect(beto.doc.querySelectorAll("#pj-themes li")).toHaveLength(10);
    expect(text(beto, "pj-send")).toBe("Listo");
    expect(text(beto, "pj-write-say")).toBe("Los turnos empiezan cuando lo indique quien maneja la sala.");

    beto.type("pj-truth1", "a medio escribir");
    await write(guests[1], mine("Carla"));
    await refresh(beto, beto);
    expect(value(beto, "pj-truth1")).toBe("a medio escribir");
    expect(text(beto, "pj-wrote-count")).toBe("Han escrito 1 de 4.");

    await write(beto, { ...mine("Beto"), truth1: "  Beto   tiene un perro " });
    expect(value(beto, "pj-truth1")).toBe("Beto tiene un perro");
    expect(text(beto, "pj-saved")).toContain("Guardado");
    expect(text(beto, "pj-send")).toBe("Guardar cambios");
    beto.type("pj-lie", "otra paja");
    beto.$("pj-lie").dispatchEvent(new beto.win.Event("input", { bubbles: true }));
    expect(text(beto, "pj-saved")).toBe("Tenés cambios sin guardar.");
    await refresh(beto);
    expect(value(beto, "pj-lie")).toBe("otra paja");

    await refresh(host);
    expect(text(host, "pj-wrote-count")).toBe("Han escrito 2 de 4.");
    expect(disabled(host, "pj-start-turns")).toBe(false);
    for (const page of pages) expect(page.errors).toEqual([]);
  });

  it("asks for three different texts", async () => {
    const { guests } = await writing();
    await write(guests[0], { truth1: "igual", truth2: "igual", lie: "otra" });
    expect(text(guests[0], "pj-error-write")).toBe("Las tres tienen que ser distintas.");
    await write(guests[0], { truth1: "uno", truth2: "", lie: "tres" });
    expect(text(guests[0], "pj-error-write")).toBe("Llená las tres, con hasta 100 letras cada una.");
  });

  it("brings back what you had written after a reload, and keeps it when the language changes", async () => {
    const { srv, guests } = await writing();
    const beto = guests[0];
    await write(beto, mine("Beto"));
    const again = open(srv, { url: "/sala.html", phone: beto.phone, sameTab: true });
    await again.inRoom();
    await until(() => visible(again, "pj-form"), "the form again");
    await again.refresh();
    expect(value(again, "pj-lie")).toBe("Beto voló en globo");

    again.type("pj-lie", "sin guardar todavía");
    again.win.UrbanoI18n.setLang("en");
    await again.refresh();
    expect(value(again, "pj-lie")).toBe("sin guardar todavía");
    expect(text(again, "pj-send")).toBe("Save changes");
    expect(again.doc.querySelector("#pj-themes li")!.textContent).toBe("your childhood");
  });

  it("tells whoever saves too late that the turns had already started", async () => {
    const t = await writing(["Ana", "Beto", "Carla"]);
    await write(t.pages[0], mine("Ana"));
    await write(t.pages[1], mine("Beto"));
    const beto = t.guests[0];
    await refresh(t.host);
    t.host.click("pj-start-turns");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "pj-vote-part"), "turns started");
    beto.type("pj-lie", "otra cosa");
    const from = beto.calls.length;
    beto.submit("pj-form");
    await sent(beto, from, "/pura-paja/write");
    await until(() => visible(beto, "pj-error-play"), "told");
    expect(text(beto, "pj-error-play")).toBe("Ya empezaron los turnos: ya no se puede cambiar.");
  });

  it("warns whoever runs the room before starting without somebody", async () => {
    const t = await writing(["Ana", "Beto", "Carla"]);
    expect(disabled(t.host, "pj-start-turns")).toBe(true);
    expect(text(t.host, "pj-write-say")).toBe("Para empezar tienen que escribir al menos 2 personas.");
    await write(t.pages[0], mine("Ana"));
    await write(t.pages[1], mine("Beto"));
    await refresh(t.host);
    t.host.click("pj-start-turns");
    expect(t.host.$("dialog").textContent).toContain("Sin escribir: Carla.");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "pj-vote-part"), "turns started");
    expect((await stored(t.srv)).order).toHaveLength(2);
  });
});

describe("a turn (PP-7 to PP-13)", () => {
  it("shows the same three on every phone, takes a changeable secret vote and then reveals", async () => {
    const t = await started();
    const turn = await seatsOfTurn(t);
    for (const page of t.pages) {
      expect(statements(page).map((s) => s.querySelector(".pj-words")!.textContent)).toEqual(turn.open.statements);
      expect(text(page, "pj-progress")).toBe("Turno 1 de 4");
    }
    expect(text(turn.author, "pj-headline")).toBe("Te toca a vos");
    expect(statements(turn.author).map((s) => s.tagName)).toEqual(["DIV", "DIV", "DIV"]);
    expect(turn.author.doc.querySelector("#pj-turn")!.textContent).not.toContain("Pura paja");
    const [first, second, third] = turn.voters;
    // The site shell shrinks every button that does not opt out: the three to vote on must keep their own size.
    for (const choice of statements(first)) expect(choice.classList.contains("tile")).toBe(true);
    expect(readFileSync("public/siteShell.css", "utf8")).toContain(":not(.tile)");
    expect(text(first, "pj-headline")).toBe(`Le toca a ${turn.name}`);

    await vote(first, (turn.open.lieIndex + 1) % 3);
    expect(statements(first)[(turn.open.lieIndex + 1) % 3].getAttribute("aria-pressed")).toBe("true");
    await vote(first, turn.open.lieIndex);
    expect(statements(first)[turn.open.lieIndex].className).toContain("pj-statement--mine");
    expect(statements(first)[(turn.open.lieIndex + 1) % 3].getAttribute("aria-pressed")).toBe("false");
    await vote(second, (turn.open.lieIndex + 1) % 3);
    await refresh(...t.pages);
    expect(text(third, "pj-voted-count")).toBe("Han votado 2 de 3.");
    expect(third.doc.querySelector(".pj-statement--mine")).toBeNull();
    expect(visible(third, "pj-reveal")).toBe(third === t.host);

    t.host.click("pj-reveal");
    expect(t.host.$("dialog").textContent).toContain("Quien no haya votado");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "pj-reveal-part"), "revealed");
    await refresh(...t.pages);
    const nameOf = (page: Page) => NAMES[t.pages.indexOf(page)];
    for (const page of t.pages) {
      expect(text(page, "pj-headline")).toBe(`La paja de ${turn.name}`);
      expect(statements(page, "pj-answers")[turn.open.lieIndex].className).toContain("pj-statement--lie");
      expect([...page.doc.querySelectorAll("#pj-news-lines li")].map((li) => li.textContent)).toEqual([
        `La descubrieron: ${nameOf(first)}.`,
        `Se la creyeron: ${nameOf(second)}.`,
        `${turn.name} gana 1 por paja bien contada.`,
      ]);
      expect(page.errors).toEqual([]);
    }
    expect([visible(t.host, "pj-next"), visible(t.guests[0], "pj-next")]).toEqual([true, false]);
  });

  it("plays every turn and shows the result to all", async () => {
    const t = await started(["Ana", "Beto", "Carla"]);
    for (let seq = 1; seq <= 3; seq++) {
      const turn = await seatsOfTurn(t);
      // only Carla ever spots the lie
      for (const voter of turn.voters) await vote(voter, voter === t.pages[2] ? turn.open.lieIndex : (turn.open.lieIndex + 1) % 3);
      await press(t.host, "pj-reveal", "/pura-paja/reveal");
      await refresh(t.host);
      expect(text(t.host, "pj-next")).toBe(seq === 3 ? "Ver resultado" : "Siguiente persona");
      expect(visible(t.host, "pj-end")).toBe(seq !== 3);
      await press(t.host, "pj-next", "/pura-paja/next");
      await refresh(...t.pages);
    }
    for (const page of t.pages) {
      expect(visible(page, "pj-final")).toBe(true);
      expect(visible(page, "pj-turn")).toBe(false);
      expect(text(page, "pj-winner")).toBe("¡Gana Carla!");
      expect(text(page, "pj-reason")).toBe("Todos tuvieron su turno.");
      expect(text(page, "pj-spotted")).toBe("Mejor olfato: Carla (descubrió 2).");
      expect(page.errors).toEqual([]);
    }
    expect([visible(t.host, "pj-again"), visible(t.guests[0], "pj-again")]).toEqual([true, false]);
    t.host.click("pj-again");
    expect(visible(t.host, "pj-config")).toBe(true);
  });

  it("can skip a turn, end early and cancel", async () => {
    const t = await started(["Ana", "Beto", "Carla"]);
    await press(t.host, "pj-skip", "/pura-paja/skip", true);
    await refresh(...t.pages);
    expect(text(t.guests[0], "pj-progress")).toBe("Turno 2 de 3");
    await press(t.host, "pj-reveal", "/pura-paja/reveal", true);
    await press(t.host, "pj-end", "/pura-paja/end", true);
    await refresh(...t.pages);
    for (const page of t.pages) {
      expect(text(page, "pj-winner")).toBe("¡Empate!");
      expect(text(page, "pj-reason")).toBe("La partida terminó antes de que pasaran todos.");
      expect([visible(page, "pj-fooled"), visible(page, "pj-spotted")]).toEqual([false, false]);
    }

    t.host.click("pj-again");
    t.host.submit("pj-config");
    await until(() => visible(t.host, "pj-write"), "dealt again");
    await refresh(...t.pages);
    expect(value(t.guests[0], "pj-lie")).toBe("");
    await press(t.host, "pj-cancel-match", "/pura-paja/cancel", true);
    await refresh(...t.pages);
    for (const page of t.pages) expect([visible(page, "pj-match"), visible(page, "pj-idle")]).toEqual([false, true]);
  });

  it("shows what people type as text, never as page markup", async () => {
    const attack = '<img src=x onerror="window.pwned=1">';
    const t = await writing(["Ana", "Beto", "Carla"]);
    await write(t.pages[0], { truth1: attack, truth2: "<b>negrita</b>", lie: "<script>window.pwned=2</script>" });
    await write(t.pages[1], { truth1: attack, truth2: "<b>negrita</b>", lie: "<i>x</i>" });
    await refresh(...t.pages);
    t.host.click("pj-start-turns");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "pj-vote-part"), "turns started");
    await press(t.host, "pj-reveal", "/pura-paja/reveal", true);
    await refresh(...t.pages);
    for (const page of t.pages) {
      expect(text(page, "pj-answers")).toContain(attack);
      expect(page.doc.querySelectorAll("#pj-match img[src='x'], #pj-match script, #pj-match b, #pj-match i")).toHaveLength(0);
      expect(page.win.pwned).toBeUndefined();
    }
  });
});
