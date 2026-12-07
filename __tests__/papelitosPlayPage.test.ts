import { afterEach, describe, expect, it } from "vitest";

import { closePages, open, ROOM, until, type Page, type Server } from "./helpers/salaHarness";
import {
  choose,
  commands,
  everybodyWrites,
  match,
  options,
  refresh,
  settle,
  table,
  teams,
  text,
  visible,
  type Setup,
} from "./helpers/papelitosTable";

/**
 * URBANO Papelitos in play (S5): turns, time, score and result, on several phones at once.
 * See helpers/salaHarness.ts for what is real here. The clock is shared by the server and the phones and is moved by hand.
 */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

/** Every word a slip can carry starts like this, so any trace of one is easy to find. */
const WORD = "zzqx";
const words = (slips: number) => (i: number) => Array.from({ length: slips }, (_, k) => `${WORD} ${i}-${k}`);

async function start(pages: Page[], host: Page) {
  host.click("pp-start");
  host.click("dialog-confirm");
  await until(() => visible(host, "pp-play"), "playing");
  await refresh(...pages);
}

/** A match already started: everybody wrote, two teams were drawn. With a referee, the host is a fifth person who does not play. */
async function playing({ slips = 2, referee = false, topic, names }: Setup & { names?: string[] } = {}) {
  const people = names ?? (referee ? ["Ana", "Beto", "Carla", "Dani", "Eva"] : ["Ana", "Beto", "Carla", "Dani"]);
  const t = await table(people, { slips, referee, topic });
  await everybodyWrites(referee ? t.guests : t.pages, words(slips));
  t.host.click("pp-random");
  await until(() => teams(t.host).length === 2, "teams");
  await start(t.pages, t.host);
  return t;
}

const pass = (srv: Server, ms: number) => void (srv.clock.offset += ms);

/** The phone whose turn it is, and everybody around it. */
async function around(srv: Server, pages: Page[]) {
  const views: Array<Awaited<ReturnType<typeof match>>> = [];
  for (const page of pages) views.push(await match(srv, page));
  const turn = views[0].turn!;
  const active = pages[views.findIndex((v) => v.turn!.isMine)];
  const sameTeam = (v: (typeof views)[number]) => v.players.find((p) => p.memberId === v.viewer.memberId)?.teamIndex === turn.teamIndex;
  return {
    active,
    mates: pages.filter((p, i) => p !== active && sameTeam(views[i])),
    rivals: pages.filter((p, i) => views[i].viewer.isPlayer && !sameTeam(views[i])),
    team: turn.teamIndex,
    name: views[0].players.find((p) => p.memberId === turn.playerId)!.displayName,
  };
}

async function begin(active: Page) {
  await until(() => visible(active, "pp-turn-start"), "ready");
  active.click("pp-turn-start");
  await until(() => visible(active, "pp-slip"), "a slip");
  await settle();
}

/** A person reads the slip before pressing: a press in the very first instants is ignored. */
async function press(srv: Server, page: Page, id: "pp-guessed" | "pp-foul" = "pp-guessed") {
  pass(srv, 500);
  page.click(id);
  await settle();
}

/** The summary is read before it is closed: a press in its very first instants is ignored. */
async function done(srv: Server, active: Page) {
  pass(srv, 500);
  active.click("pp-done");
  await settle();
}

/** Time runs out and the moment for a last press goes by. */
async function timeUp(srv: Server, ...pages: Page[]) {
  pass(srv, 125_000);
  await refresh(...pages);
}

/** One whole turn: so many slips guessed, then the end (the jar emptying or the time), Done. */
async function takeTurn(srv: Server, pages: Page[], count: number) {
  await refresh(...pages);
  const { active, team } = await around(srv, pages);
  await begin(active);
  for (let i = 0; i < count; i++) await press(srv, active);
  if (!visible(active, "pp-done")) await timeUp(srv, active);
  await done(srv, active);
  await refresh(...pages);
  return team;
}

const scores = (page: Page) =>
  [...page.$("pp-score-body").querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("th .pp-score-name, td")].map((cell) => cell.textContent),
  );
const reviewed = (page: Page) => [...page.$("pp-review-list").querySelectorAll("li")].map((li) => li.textContent);
const disabled = (page: Page, id: string) => (page.$(id) as HTMLButtonElement).disabled;
const hasWords = (page: Page) => page.doc.body.innerHTML.includes(WORD) || [...page.phone.tab.values()].join().includes(WORD);
const errors = (pages: Page[]) => pages.flatMap((p) => p.errors);

function fakeSound(page: Page) {
  const heard = { contexts: 0, beeps: 0 };
  page.win.AudioContext = class {
    currentTime = 0;
    state = "running";
    destination = {};
    constructor() {
      heard.contexts += 1;
    }
    resume() {}
    createGain() {
      return { gain: { value: 0 }, connect() {} };
    }
    createOscillator() {
      let out: { gain: { value: number } };
      return {
        type: "",
        frequency: { value: 0 },
        connect: (node: { gain: { value: number } }) => void (out = node),
        start: () => void (out.gain.value > 0 && (heard.beeps += 1)),
        stop() {},
      };
    }
  };
  return heard;
}

function fakeWakeLock(page: Page) {
  const screen = { asked: 0, held: 0, locks: [] as Array<{ release(): Promise<void> }> };
  Object.defineProperty(page.win.navigator, "wakeLock", {
    configurable: true,
    value: {
      request: async (kind: string) => {
        expect(kind).toBe("screen");
        const listeners: Array<() => void> = [];
        let released = false;
        const lock = {
          addEventListener: (_: string, listener: () => void) => void listeners.push(listener),
          release: async () => {
            if (released) return;
            released = true;
            screen.held -= 1;
            listeners.forEach((listener) => listener());
          },
        };
        screen.asked += 1;
        screen.held += 1;
        screen.locks.push(lock);
        return lock;
      },
    },
  });
  return screen;
}

// ---- tests ---------------------------------------------------------------

describe("before the turn starts", () => {
  it("everybody sees whose turn it is, the round, the jar and the score, and only that player can start", async () => {
    const { srv, pages } = await playing({ topic: "Películas" });
    const { active, name, team } = await around(srv, pages);
    for (const page of pages) {
      expect(text(page, "pp-play-topic")).toBe("Tema: Películas");
      expect(text(page, "pp-round")).toBe("Ronda 1 de 3 · Describir");
      expect(text(page, "pp-rule")).toBe("Explicá sin decir ninguna parte de lo escrito y sin traducirlo.");
      expect(text(page, "pp-jar")).toBe("Quedan 8 papelitos en esta ronda");
      expect(scores(page)).toEqual([
        ["Equipo 1", "0", "0", "0", "0"],
        ["Equipo 2", "0", "0", "0", "0"],
      ]);
      expect(page.$("pp-score-body").querySelector(".pp-score-now")!.textContent).toContain(`Equipo ${team + 1}`);
      expect(page.$("pp-score-body").querySelector(".pp-score-members")).toBeNull();
      expect(page.$("pp-teams").querySelector(".pp-team--now h3")!.textContent).toBe(`Equipo ${team + 1}`);
      expect(page.$("pp-teams").querySelector(".pp-now")!.textContent).toBe(name);
      expect(visible(page, "pp-turn-start")).toBe(page === active);
      expect(visible(page, "pp-start-hint")).toBe(page === active);
      for (const id of ["pp-summary", "pp-players-card", "pp-mine", "pp-start-card", "pp-final", "pp-timer", "pp-slip", "pp-guessed", "pp-foul", "pp-late", "pp-done", "pp-undo"]) {
        expect(visible(page, id), id).toBe(false);
      }
      expect(hasWords(page)).toBe(false); // nobody sees a slip before the turn runs
    }
    expect(text(active, "pp-turn-of")).toBe(`Te toca (Equipo ${team + 1})`);
    expect(text(active, "pp-say")).toBe("");
    for (const page of pages.filter((p) => p !== active)) {
      expect(text(page, "pp-turn-of")).toBe(`Le toca a ${name} (Equipo ${team + 1})`);
      expect(text(page, "pp-say")).toBe(`Esperando que ${name} empiece.`);
    }
    expect(errors(pages)).toEqual([]);
  });

  it("brings the turn into sight for the person it falls to, and for nobody else", async () => {
    const t = await table();
    const seen: Page[] = [];
    for (const page of t.pages) {
      page.win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        if (this.id === "pp-play") seen.push(page);
      };
    }
    await everybodyWrites(t.pages, words(2));
    t.host.click("pp-random");
    await until(() => teams(t.host).length === 2, "teams");
    await start(t.pages, t.host);
    const { active } = await around(t.srv, t.pages);
    expect(seen).toEqual([active]);
    await refresh(...t.pages);
    expect(seen).toEqual([active]); // once, not on every read
  });

  it("the host who is not the one playing can skip somebody who is away, after being asked", async () => {
    const { srv, host, guests, pages } = await playing({ referee: true });
    const first = await around(srv, pages);
    expect(text(host, "pp-host-skip")).toBe(`Saltar a ${first.name}`);
    for (const page of guests) expect(visible(page, "pp-host-skip")).toBe(false);

    host.click("pp-host-skip");
    expect(text(host, "dialog-title")).toBe(`¿Saltar a ${first.name}?`);
    await settle();
    expect(commands(host, "skip")).toHaveLength(0);
    host.click("dialog-confirm");
    await settle();
    await refresh(...pages);

    const next = await around(srv, pages);
    expect(next.team).toBe(first.team); // the turn passes inside the team
    expect(next.name).not.toBe(first.name);
    expect(visible(next.active, "pp-turn-start")).toBe(true);
    expect(errors(pages)).toEqual([]);
  });

  it("a host who plays is offered neither skipping nor closing their own turn", async () => {
    const { srv, host, pages } = await playing();
    for (let i = 0; i < pages.length && (await around(srv, pages)).active !== host; i++) {
      expect(visible(host, "pp-host-skip")).toBe(true); // somebody else's turn
      await takeTurn(srv, pages, 0);
    }
    expect((await around(srv, pages)).active).toBe(host);
    expect(visible(host, "pp-turn-start")).toBe(true);
    expect(visible(host, "pp-host-skip")).toBe(false);

    await begin(host);
    await timeUp(srv, host);
    expect(visible(host, "pp-done")).toBe(true);
    expect(visible(host, "pp-host-close")).toBe(false);
  });

  it("a skip answered after that person had started is refused with words and changes nothing", async () => {
    const { srv, host, pages } = await playing({ referee: true });
    const { active, name } = await around(srv, pages);
    host.click("pp-host-skip");
    await begin(active);
    host.click("dialog-confirm");
    await until(() => text(host, "pp-error-play") !== "", "the refusal");
    expect(text(host, "pp-error-play")).toBe("El turno ya empezó: no se puede saltar.");
    expect((await around(srv, pages)).name).toBe(name);
    await refresh(host);
    expect(text(host, "pp-error-play")).not.toBe(""); // the same turn: the words stay

    await timeUp(srv, active);
    await done(srv, active);
    await refresh(host);
    expect(text(host, "pp-error-play")).toBe(""); // they were about the turn that is over
  });
});

describe("while the turn runs", () => {
  it("only the player's phone gets the slip; the others are told what to do and see the same time", async () => {
    const { srv, pages } = await playing();
    const { active, mates, rivals } = await around(srv, pages);
    await begin(active);
    await refresh(...pages);

    expect(text(active, "pp-slip")).toContain(WORD);
    expect(visible(active, "pp-guessed")).toBe(true);
    expect(visible(active, "pp-foul")).toBe(true);
    expect(visible(active, "pp-undo")).toBe(false); // nothing to undo yet
    expect(visible(active, "pp-turn-start")).toBe(false);
    for (const page of [...mates, ...rivals]) {
      expect(hasWords(page)).toBe(false);
      for (const id of ["pp-slip", "pp-guessed", "pp-foul", "pp-undo", "pp-done"]) expect(visible(page, id), id).toBe(false);
    }
    expect(mates).toHaveLength(1);
    expect(rivals).toHaveLength(2);
    for (const page of mates) expect(text(page, "pp-say")).toBe("Adivinen en voz alta.");
    for (const page of rivals) expect(text(page, "pp-say")).toBe("Atentos: si hay una falta, avisen.");
    for (const page of pages) expect(text(page, "pp-timer")).toMatch(/^(1:00|0:5\d)$/);
    expect(errors(pages)).toEqual([]);
  });

  it("the time shown counts down by itself and is the server's", async () => {
    const { srv, pages } = await playing();
    const { active, mates } = await around(srv, pages);
    await begin(active);
    pass(srv, 20_000);
    await until(() => text(active, "pp-timer") === "0:40" || text(active, "pp-timer") === "0:39", "twenty seconds less");
    // A phone that only learns of the turn now is told what is left, not the whole turn.
    await refresh(mates[0]);
    expect(text(mates[0], "pp-timer")).toMatch(/^0:(40|39)$/);
  });

  it("a referee sees the slip and can call a foul, but cannot press Guessed", async () => {
    const { srv, host, guests, pages } = await playing({ referee: true });
    const { active } = await around(srv, pages);
    await begin(active);
    await refresh(...pages);
    const slip = text(active, "pp-slip");
    expect(text(host, "pp-slip")).toBe(slip);
    expect(visible(host, "pp-foul")).toBe(true);
    expect(visible(host, "pp-guessed")).toBe(false);
    expect(text(host, "pp-say")).toBe("Estás arbitrando: tocá «Falta» si la hay.");
    for (const page of guests.filter((p) => p !== active)) expect(hasWords(page)).toBe(false);

    await press(srv, host, "pp-foul");
    expect(commands(host, "foul")).toHaveLength(1);
    expect(text(host, "pp-slip")).toContain(WORD);
    expect(text(host, "pp-slip")).not.toBe(slip);
    await refresh(active);
    expect(text(active, "pp-slip")).toBe(text(host, "pp-slip"));
    expect(errors(pages)).toEqual([]);
  });

  it("Guessed scores for the team and deals the next slip; a second tap on the way does not count", async () => {
    const { srv, pages } = await playing();
    const { active, team } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");

    active.click("pp-guessed"); // the slip has only just appeared
    await settle();
    expect(commands(active, "guessed")).toHaveLength(0);

    pass(srv, 500);
    active.click("pp-guessed");
    active.click("pp-guessed"); // the same finger again, before the answer
    await settle();
    active.click("pp-guessed"); // and once more, on the slip that has just appeared
    await settle();
    expect(commands(active, "guessed")).toHaveLength(1);
    expect(text(active, "pp-slip")).toContain(WORD);
    expect(text(active, "pp-slip")).not.toBe(first);
    expect(scores(active)[team]).toEqual([`Equipo ${team + 1}`, "1", "0", "0", "1"]);
    expect(text(active, "pp-jar")).toBe("Quedan 7 papelitos en esta ronda");
    expect(visible(active, "pp-undo")).toBe(true);
    expect((await match(srv, active)).scores[team].total).toBe(1);
  });

  it("Foul sets the slip aside, scores nothing and the turn goes on", async () => {
    const { srv, pages } = await playing();
    const { active, team } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");
    await press(srv, active, "pp-foul");
    expect(commands(active, "foul")).toHaveLength(1);
    expect(text(active, "pp-slip")).toContain(WORD);
    expect(text(active, "pp-slip")).not.toBe(first);
    expect(scores(active)[team].slice(1)).toEqual(["0", "0", "0", "0"]);
    expect(text(active, "pp-jar")).toBe("Quedan 8 papelitos en esta ronda");
    expect(visible(active, "pp-guessed")).toBe(true);
    expect(visible(active, "pp-undo")).toBe(false); // a foul cannot be undone
  });

  it("Undo brings the last guessed slip back and takes its point", async () => {
    const { srv, pages } = await playing();
    const { active, team } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");
    await press(srv, active);
    active.click("pp-undo");
    await settle();
    expect(text(active, "pp-slip")).toBe(first);
    expect(scores(active)[team].slice(1)).toEqual(["0", "0", "0", "0"]);
    expect(visible(active, "pp-undo")).toBe(false);
  });

  it("nothing else can be pressed while a press is on its way", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    await begin(active);
    let answer!: () => void;
    active.network.holdPost = new Promise<void>((resolve) => (answer = resolve));
    pass(srv, 500);
    active.click("pp-guessed");
    expect(disabled(active, "pp-guessed")).toBe(true);
    expect(disabled(active, "pp-foul")).toBe(true);
    await refresh(active); // a read in between does not re-enable them
    expect(disabled(active, "pp-guessed")).toBe(true);
    answer();
    await settle();
    expect(disabled(active, "pp-guessed")).toBe(false);
    expect(disabled(active, "pp-foul")).toBe(false);
    expect(commands(active, "guessed")).toHaveLength(1);
  });

  it("a read that left before a press cannot bring the old slip back", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");

    const real = active.win.fetch;
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve));
    let held = false;
    active.win.fetch = async (url: string, init: any) => {
      const response = await real(url, init);
      if (!held && url === "/api/party/match" && init.method === "GET") {
        held = true;
        await gate;
      }
      return response;
    };
    const reading = active.win.UrbanoSala.refresh();
    await until(() => held, "the read on its way");
    await press(srv, active);
    const second = text(active, "pp-slip");
    expect(second).not.toBe(first);
    answer();
    await reading;
    await settle();
    expect(text(active, "pp-slip")).toBe(second);
  });

  it("a press with no connection says so, keeps the slip and can be made again", async () => {
    const { srv, pages } = await playing();
    const { active, team } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");
    active.network.online = false;
    await press(srv, active);
    expect(text(active, "pp-error-play")).toBe("Sin conexión. Probá de nuevo.");
    expect(text(active, "pp-slip")).toBe(first);
    expect(disabled(active, "pp-guessed")).toBe(false);
    active.network.online = true;
    await press(srv, active);
    expect(text(active, "pp-error-play")).toBe("");
    expect(scores(active)[team][4]).toBe("1");
  });

  it("a reload in the middle of the turn gets the slip and the time back", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    await begin(active);
    const slip = text(active, "pp-slip");
    pass(srv, 15_000);
    const again = open(srv, { phone: active.phone, sameTab: true });
    await until(() => again.view() === "room" && visible(again, "pp-slip"), "the turn again");
    expect(text(again, "pp-slip")).toBe(slip);
    expect(text(again, "pp-timer")).toMatch(/^0:(45|44)$/);
    expect(again.errors).toEqual([]);
  });
});

describe("when the time runs out", () => {
  it("says so at once and lets the last slip still count, then shows the review", async () => {
    const { srv, pages } = await playing();
    const { active, mates, team } = await around(srv, pages);
    const sound = fakeSound(active);
    const quiet = fakeSound(mates[0]);
    await begin(active);
    await refresh(mates[0]);
    const slip = text(active, "pp-slip");

    pass(srv, 60_100);
    await until(() => visible(active, "pp-timeup"), "time up");
    await until(() => visible(mates[0], "pp-timeup"), "time up elsewhere");
    expect(visible(active, "pp-timer")).toBe(false);
    expect(visible(active, "pp-guessed")).toBe(false);
    expect(visible(active, "pp-foul")).toBe(false);
    expect(visible(active, "pp-late")).toBe(true);
    expect(text(active, "pp-slip")).toBe(slip);
    expect(active.$("pp-play").classList.contains("pp-play--over")).toBe(true);
    expect(sound.beeps).toBeGreaterThan(0); // the player's phone sounds
    expect(quiet.beeps).toBe(0); // and only that one

    await refresh(active); // the server already calls it a review: the last press is still offered
    expect(visible(active, "pp-late")).toBe(true);
    expect(visible(active, "pp-done")).toBe(false);

    active.click("pp-late");
    await settle();
    expect(visible(active, "pp-late")).toBe(false);
    expect(visible(active, "pp-slip")).toBe(false);
    expect(text(active, "pp-end-reason")).toBe("Se acabó el tiempo.");
    expect(text(active, "pp-review-title")).toBe("Adivinaron 1:");
    expect(reviewed(active)).toEqual([slip]);
    expect(visible(active, "pp-done")).toBe(true);
    expect(visible(active, "pp-undo")).toBe(true);
    expect(visible(active, "pp-timeup")).toBe(false);
    expect(scores(active)[team][4]).toBe("1");
  });

  it("without that last press, the offer goes away by itself after two seconds", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    await begin(active);
    pass(srv, 60_100);
    await until(() => visible(active, "pp-late"), "the last chance");
    pass(srv, 2_000);
    await until(() => visible(active, "pp-done"), "the review");
    expect(visible(active, "pp-late")).toBe(false);
    expect(visible(active, "pp-slip")).toBe(false);
    expect(text(active, "pp-review-title")).toBe("No adivinaron ninguno.");
    expect(reviewed(active)).toEqual([]);
    expect(hasWords(active)).toBe(false); // the slip nobody guessed does not stay on the page
  });

  it("a last press that arrives too late is refused with words and counts nothing", async () => {
    const { srv, pages } = await playing();
    const { active, team } = await around(srv, pages);
    await begin(active);
    pass(srv, 60_100);
    await until(() => visible(active, "pp-late"), "the last chance");
    pass(srv, 5_000);
    active.click("pp-late"); // pressed before the screen had caught up
    await until(() => text(active, "pp-error-play") !== "", "the refusal");
    expect(text(active, "pp-error-play")).toBe("Ya no se puede: el turno cambió o se acabó el tiempo.");
    await until(() => visible(active, "pp-done"), "the review");
    expect(visible(active, "pp-late")).toBe(false);
    expect((await match(srv, active)).scores[team].total).toBe(0);
  });

  it("a phone that was asleep when it happened does not sound late", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    const sound = fakeSound(active);
    await begin(active);
    pass(srv, 90_000);
    await until(() => visible(active, "pp-done"), "the review");
    expect(sound.contexts).toBe(1);
    expect(sound.beeps).toBe(0);
  });

  it("the last press is the player's alone: a referee loses the slip when the time ends", async () => {
    const { srv, host, pages } = await playing({ referee: true });
    const { active } = await around(srv, pages);
    await begin(active);
    await refresh(host);
    expect(visible(host, "pp-slip")).toBe(true);
    pass(srv, 60_100);
    await until(() => visible(host, "pp-timeup"), "time up for the referee");
    expect(visible(host, "pp-slip")).toBe(false);
    expect(visible(host, "pp-late")).toBe(false);
    expect(visible(host, "pp-foul")).toBe(false);
    expect(hasWords(host)).toBe(false);
  });

  it("a phone that already played does not sound for somebody else's turn", async () => {
    const { srv, pages } = await playing();
    const first = (await around(srv, pages)).active;
    const sound = fakeSound(first);
    await begin(first); // its sound is now unlocked
    await timeUp(srv, first);
    await done(srv, first);
    await refresh(...pages);

    const next = (await around(srv, pages)).active;
    expect(next).not.toBe(first);
    await begin(next);
    await refresh(first);
    const heard = sound.beeps;
    pass(srv, 60_100);
    await until(() => visible(first, "pp-timeup"), "time up there too");
    expect(sound.beeps).toBe(heard);
  });

  it("a phone without sound still shows it", async () => {
    const { srv, pages } = await playing();
    const { active } = await around(srv, pages);
    active.win.AudioContext = class {
      constructor() {
        throw new Error("no audio here");
      }
    };
    await begin(active);
    pass(srv, 60_100);
    await until(() => visible(active, "pp-timeup"), "time up");
    expect(active.errors).toEqual([]);
  });
});

describe("the review", () => {
  it("Undo after the jar emptied resumes the turn, and that slip can still count at the last instant", async () => {
    const { srv, pages } = await playing({ slips: 1 });
    const { active, team } = await around(srv, pages);
    await begin(active);
    for (let i = 0; i < 3; i++) await press(srv, active);
    const last = text(active, "pp-slip");
    await press(srv, active);
    expect(visible(active, "pp-done")).toBe(true);

    active.click("pp-undo");
    await settle();
    expect(visible(active, "pp-done")).toBe(false);
    expect(text(active, "pp-slip")).toBe(last);
    expect(scores(active)[team][4]).toBe("3");

    pass(srv, (await match(srv, active)).turn!.msLeft! + 100); // just past the end of the same minute
    await until(() => visible(active, "pp-late"), "the last chance");
    active.click("pp-late");
    await settle();
    expect(scores(active)[team][4]).toBe("4");
  });

  it("only the player sees what was guessed; Done passes the turn to the other team and clears the words", async () => {
    const { srv, pages } = await playing();
    const { active, name, team } = await around(srv, pages);
    await begin(active);
    const first = text(active, "pp-slip");
    await press(srv, active);
    const second = text(active, "pp-slip");
    await press(srv, active);
    await timeUp(srv, ...pages);

    expect(text(active, "pp-review-title")).toBe("Adivinaron 2:");
    expect(reviewed(active)).toEqual([first, second]);
    for (const page of pages.filter((p) => p !== active)) {
      expect(text(page, "pp-say")).toBe(`${name} está revisando su turno.`);
      expect(text(page, "pp-end-reason")).toBe("Se acabó el tiempo.");
      expect(visible(page, "pp-done")).toBe(false);
      expect(visible(page, "pp-undo")).toBe(false);
      expect(hasWords(page)).toBe(false);
    }

    active.click("pp-undo");
    await settle();
    expect(reviewed(active)).toEqual([first]);
    expect(scores(active)[team][4]).toBe("1");

    await done(srv, active);
    await refresh(...pages);
    const next = await around(srv, pages);
    expect(next.team).toBe(1 - team);
    expect(visible(next.active, "pp-turn-start")).toBe(true);
    for (const page of pages) {
      expect(hasWords(page)).toBe(false);
      expect(visible(page, "pp-review-title")).toBe(false);
      expect(visible(page, "pp-end-reason")).toBe(false);
    }
    expect(errors(pages)).toEqual([]);
  });

  it("the host can close the turn of somebody who cannot, after being asked", async () => {
    const { srv, host, guests, pages } = await playing({ referee: true });
    const first = await around(srv, pages);
    await begin(first.active);
    await timeUp(srv, ...pages);
    expect(text(host, "pp-host-close")).toBe(`Cerrar el turno de ${first.name}`);
    for (const page of guests) expect(visible(page, "pp-host-close")).toBe(false);

    host.click("pp-host-close");
    expect(text(host, "dialog-title")).toBe(`¿Cerrar el turno de ${first.name}?`);
    await settle();
    expect(commands(host, "done")).toHaveLength(0);
    host.click("dialog-confirm");
    await settle();
    await refresh(...pages);
    expect((await around(srv, pages)).team).toBe(1 - first.team);
  });

  it("an empty jar ends the turn, and the next round says how it is played", async () => {
    const { srv, pages } = await playing({ slips: 1 });
    const { active } = await around(srv, pages);
    await begin(active);
    for (let i = 0; i < 3; i++) await press(srv, active);
    expect(text(active, "pp-jar")).toBe("Queda 1 papelito en esta ronda");
    await press(srv, active);
    expect(text(active, "pp-end-reason")).toBe("No quedan papelitos: terminó la ronda.");
    expect(visible(active, "pp-jar")).toBe(false); // an empty jar is already said
    expect(text(active, "pp-done")).toBe("Listo, que siga"); // two rounds are still to come
    expect(reviewed(active)).toHaveLength(4);
    expect(visible(active, "pp-slip")).toBe(false);

    active.click("pp-done"); // the second tap of whoever pressed Guessed twice
    await settle();
    expect(commands(active, "done")).toHaveLength(0);
    expect(visible(active, "pp-done")).toBe(true);

    await done(srv, active);
    await refresh(...pages);
    for (const page of pages) {
      expect(text(page, "pp-round")).toBe("Ronda 2 de 3 · Mímica");
      expect(text(page, "pp-rule")).toBe("Solo gestos. Sin sonidos.");
      expect(text(page, "pp-jar")).toBe("Quedan 4 papelitos en esta ronda");
    }
  });
});

describe("the screen and the sound of the phone", () => {
  it("stays awake only for who is running the turn, and is let go when it ends", async () => {
    const { srv, host, pages } = await playing({ referee: true });
    const { active, mates } = await around(srv, pages);
    const screens = { active: fakeWakeLock(active), referee: fakeWakeLock(host), mate: fakeWakeLock(mates[0]) };
    expect(screens.active.asked).toBe(0);
    await begin(active);
    await refresh(...pages);
    await refresh(...pages);
    expect([screens.active.asked, screens.referee.asked, screens.mate.asked]).toEqual([1, 1, 0]);
    expect(screens.active.held).toBe(1);

    // The browser takes it back when the page is hidden; coming back asks again.
    await screens.active.locks[0].release();
    active.doc.dispatchEvent(new active.win.Event("visibilitychange"));
    await settle();
    expect(screens.active.asked).toBe(2);
    expect(screens.active.held).toBe(1);

    await timeUp(srv, ...pages);
    await settle();
    expect(screens.active.held).toBe(0);
    expect(screens.referee.held).toBe(0);
    active.doc.dispatchEvent(new active.win.Event("visibilitychange"));
    await settle();
    expect(screens.active.asked).toBe(2);
  });

  it("is let go when the room closes, and no word stays behind", async () => {
    const { srv, host, guests, pages } = await playing({ referee: true });
    const { active } = await around(srv, pages);
    const screen = fakeWakeLock(active);
    await begin(active);
    expect(screen.held).toBe(1);
    host.click("btn-close-room");
    host.click("dialog-confirm");
    await until(() => host.view() === "entry", "closed");
    await refresh(...guests);
    await until(() => active.view() === "entry", "closed there too");
    await settle();
    expect(screen.held).toBe(0);
    for (const page of pages) {
      expect(hasWords(page)).toBe(false);
      expect(page.$("pp-score-body").textContent).toBe("");
    }
  });
});

describe("cancelling a game in play", () => {
  it("asks first, then takes the words off every phone and keeps the room", async () => {
    const { srv, host, pages } = await playing({ referee: true });
    const { active } = await around(srv, pages);
    await begin(active);
    await refresh(...pages);
    expect(visible(active, "pp-cancel-match")).toBe(false);
    host.click("pp-cancel-match");
    expect(text(host, "dialog-title")).toBe("¿Cancelar la partida?");
    host.click("dialog-confirm");
    await until(() => visible(host, "pp-idle"), "cancelled");
    await refresh(...pages);
    for (const page of pages) {
      expect(page.view()).toBe("room");
      expect(visible(page, "pp-idle")).toBe(true);
      expect(visible(page, "pp-match")).toBe(false);
      expect(visible(page, "invite-card")).toBe(true);
      expect(hasWords(page)).toBe(false);
    }
    expect(errors(pages)).toEqual([]);
  });
});

describe("the end of the game", () => {
  it("shows the winner, the points by round and who was in each team, on every phone, with no words left", async () => {
    const { srv, host, guests, pages } = await playing({ slips: 1 });
    const first = await takeTurn(srv, pages, 4); // round 1
    await takeTurn(srv, pages, 4); // round 2, the other team
    // round 3: after the last slip of all there is no next turn to offer
    await refresh(...pages);
    const closer = (await around(srv, pages)).active;
    await begin(closer);
    for (let i = 0; i < 4; i++) await press(srv, closer);
    expect(text(closer, "pp-done")).toBe("Ver el resultado");
    closer.click("pp-undo");
    await settle();
    expect(visible(closer, "pp-slip")).toBe(true); // time was left, so the turn is back
    await press(srv, closer);
    await done(srv, closer);
    await refresh(...pages);
    const view = await match(srv, host);
    const members = (index: number) =>
      view.teams[index].memberIds.map((id) => view.players.find((p) => p.memberId === id)!.displayName).join(", ");

    const row = (index: number) => [`Equipo ${index + 1}`, ...(index === first ? ["4", "0", "4", "8"] : ["0", "4", "0", "4"])];
    for (const page of pages) {
      expect(text(page, "pp-winner")).toBe(`¡Ganó Equipo ${first + 1}!`);
      expect(scores(page)).toEqual([row(0), row(1)]);
      expect([...page.$("pp-score-body").querySelectorAll(".pp-score-members")].map((n) => n.textContent)).toEqual([members(0), members(1)]);
      expect(page.$("pp-score-body").querySelector(".pp-score-now")).toBeNull();
      for (const id of ["pp-play", "pp-teams-card", "pp-players-card", "pp-summary", "pp-cancel-match", "pp-mine", "pp-start-card"]) {
        expect(visible(page, id), id).toBe(false);
      }
      expect(visible(page, "invite-card")).toBe(true);
      expect(visible(page, "invite-body")).toBe(false);
      expect(hasWords(page)).toBe(false);
    }
    expect(visible(host, "pp-again")).toBe(true);
    expect(visible(host, "pp-final-wait")).toBe(false);
    for (const page of guests) {
      expect(visible(page, "pp-again")).toBe(false);
      expect(text(page, "pp-final-wait")).toBe("El anfitrión puede preparar otra partida.");
    }
    expect(errors(pages)).toEqual([]);
  });

  it("a tie is called a tie and names no winner; the points say how it ended", async () => {
    const { srv, host, pages } = await playing({ slips: 1 });
    await takeTurn(srv, pages, 4);
    await takeTurn(srv, pages, 4);
    await takeTurn(srv, pages, 2);
    await takeTurn(srv, pages, 2);
    for (const page of pages) expect(text(page, "pp-winner")).toBe("¡Empate!");
    expect(scores(host).map((r) => r[4])).toEqual(["6", "6"]);
    host.click(host.doc.querySelector('[data-lang="en"]')!);
    await settle();
    expect(text(host, "pp-winner")).toBe("It's a tie!");
  });

  it("another game keeps the settings, starts from nothing and brings everybody along", async () => {
    const { srv, host, guests, pages } = await playing({ slips: 1, referee: true, topic: "Películas" });
    for (let round = 0; round < 3; round++) await takeTurn(srv, pages, 4);

    host.click("pp-again");
    expect(visible(host, "pp-config")).toBe(true);
    expect(visible(host, "pp-match")).toBe(false);
    expect((host.$("pp-slips") as HTMLSelectElement).value).toBe("1");
    expect((host.$("pp-seconds") as HTMLSelectElement).value).toBe("60");
    expect((host.$("pp-capacity") as HTMLSelectElement).value).toBe("20");
    expect((host.$("pp-topic") as HTMLInputElement).value).toBe("");
    expect((host.$("pp-role-referee") as HTMLInputElement).checked).toBe(true);
    expect(options(host, "pp-capacity")[0]).toBe("4");

    choose(host, "pp-seconds", 45);
    await refresh(...pages); // reads while the form is open leave it alone
    expect(visible(host, "pp-config")).toBe(true);
    expect((host.$("pp-seconds") as HTMLSelectElement).value).toBe("45");
    for (const page of guests) expect(visible(page, "pp-winner")).toBe(true);

    host.click("pp-config-close");
    expect(visible(host, "pp-winner")).toBe(true);

    host.click("pp-again");
    host.submit("pp-config");
    await until(() => visible(host, "pp-start-card"), "a new game");
    await settle();
    await refresh(...pages, ...pages);
    const next = await match(srv, host);
    expect(next.status).toBe("SETUP");
    expect(next.viewer.isReferee).toBe(true);
    expect(next.players).toHaveLength(4);
    expect(next.topic).toBeNull();
    for (const page of pages) {
      expect(visible(page, "pp-final")).toBe(false);
      expect(visible(page, "pp-score")).toBe(false);
      expect(visible(page, "pp-play")).toBe(false);
      expect(visible(page, "pp-players-card")).toBe(true);
      expect(hasWords(page)).toBe(false);
    }
    expect(errors(pages)).toEqual([]);
  });

  it("whoever is made host afterwards is the one offered another game", async () => {
    const { srv, host, guests, pages } = await playing({ slips: 1 });
    for (let round = 0; round < 3; round++) await takeTurn(srv, pages, 4);
    host.action("Beto", "host");
    host.click("dialog-confirm");
    await settle();
    await refresh(...pages);
    expect(visible(host, "pp-again")).toBe(false);
    expect(visible(guests[0], "pp-again")).toBe(true);
    expect(text(host, "pp-final-wait")).toBe("El anfitrión puede preparar otra partida.");
  });
});

describe("what people type stays text", () => {
  it("slips, names and team names that look like code are only shown", async () => {
    const evil = (n: string) => `<img src=x onerror="window.pwned=${n}">`;
    const t = await table(["Ana", "<b>Beto</b>", "Carla", "Dani"], { slips: 1 });
    await everybodyWrites(t.pages, (i) => [evil(String(i))]);
    const view = await match(t.srv, t.host);
    const ids = view.players.map((p) => p.memberId);
    await t.srv.env.papelitos.manualTeams(t.host.seats().seats[ROOM].token, view.matchId, [
      { name: "<u>uno</u>", memberIds: [ids[0], ids[1]] },
      { name: "<u>dos</u>", memberIds: [ids[2], ids[3]] },
    ]);
    await refresh(...t.pages);
    await start(t.pages, t.host);
    const { active } = await around(t.srv, t.pages);
    await begin(active);
    expect(text(active, "pp-slip")).toMatch(/^<img src=x onerror=/);
    await press(t.srv, active);
    await timeUp(t.srv, ...t.pages);
    expect(reviewed(active)[0]).toMatch(/^<img src=x onerror=/);
    for (const page of t.pages) {
      expect(page.$("pp-match").querySelectorAll('img:not([src="/papelitos-mark.svg"]), b, u')).toHaveLength(0);
      expect(page.$("pp-match").querySelectorAll("img")).toHaveLength(3); // the game's own mark and no other
      expect(page.win.pwned).toBeUndefined();
      expect(scores(page).map((r) => r[0])).toEqual(["<u>uno</u>", "<u>dos</u>"]);
    }
    expect(errors(t.pages)).toEqual([]);
  });
});

describe("in English", () => {
  it("the turn, the score and the result are translated", async () => {
    const { srv, pages } = await playing({ slips: 1 });
    const { active, mates } = await around(srv, pages);
    for (const page of pages) page.click(page.doc.querySelector('[data-lang="en"]')!);
    await settle();
    expect(text(active, "pp-round")).toBe("Round 1 of 3 · Describe");
    expect(text(active, "pp-turn-start")).toBe("Start my turn");
    expect(text(active, "pp-jar")).toBe("4 slips left in this round");
    expect(active.$("pp-score-r2").getAttribute("aria-label")).toBe("Round 2");
    await begin(active);
    await refresh(mates[0]);
    expect(text(active, "pp-guessed")).toBe("Guessed!");
    expect(text(mates[0], "pp-say")).toBe("Guess out loud.");
    for (let i = 0; i < 4; i++) await press(srv, active);
    expect(text(active, "pp-review-title")).toBe("4 guessed:");
    expect(text(active, "pp-done")).toBe("Done, next turn");
    await done(srv, active);
    await takeTurn(srv, pages, 4);
    await takeTurn(srv, pages, 4);
    expect(text(active, "pp-winner")).toMatch(/^Team \d wins!$/);
  });
});
