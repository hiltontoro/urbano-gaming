import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(path.join(__dirname, "..", "public", name), "utf8");
const NASTY = '<img src=x onerror="window.pwned=1">';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function open(answers: Record<string, unknown>, token: string | null = "t", operator = false) {
  const dom = new JSDOM('<button id="btn-signin"></button><p id="signin-status"></p><a id="account-link"></a><p id="pt-status"></p><div id="pt-root"></div><div id="ff-gamertag"></div>', {
    url: "https://gaming.urbanohn.com/fifa-torneo.html?codigo=ABC234", runScripts: "outside-only",
  });
  const w = dom.window as any;
  const calls: Array<{ at: string; body?: string }> = [];
  w.UrbanoAuth = { getAccessToken: async () => token, attachSignInButton() {}, onIdentityChange() {}, onIdentityReset() {} };
  w.fetch = async (at: string, options: any) => {
    calls.push({ at: `${options.method} ${at}`, body: options.body });
    const json = answers[`${options.method} ${at}`];
    return { status: json ? 200 : 404, json: async () => json ?? {} };
  };
  w.confirm = () => true;
  w.UrbanoOperator = async () => operator;
  w.eval(read("triviaScreenQr.js"));
  w.eval(read("roomShare.js"));
  w.eval(read("fifa-torneo.js"));
  await settle();
  return { w, calls, text: () => w.document.getElementById("pt-root").textContent as string };
}

const VIEW = "GET /api/gaming/fifa/tournaments/ABC234";
const RESULTS = "POST /api/gaming/fifa/tournaments/ABC234/results";
const match = { round: 1, match: 1, a: NASTY, b: "Ana", bye: false, mine: false, winner: null, score: null, canRecord: true, canReport: false, mySide: null, reports: [], disputed: false, consoles: null };
const view = {
  code: "ABC234", name: NASTY, status: "PLAYING", playerLimit: 8, registeredCount: 2, registered: false, organizer: true,
  winnerName: null, players: [NASTY, "Ana"], rounds: [[match]],
};

describe("fifa tournament page", () => {
  it("offers the administration account no way to sign up", async () => {
    const page = await open({ [VIEW]: { ...view, status: "REGISTRATION", organizer: false, registeredCount: 0, players: [], rounds: null, hasGamertag: true } }, "t", true);
    expect(page.text()).toContain("cuenta de administración: no participa");
    expect(page.text()).not.toContain("Inscribirme");
    expect((page.w.document.getElementById("ff-gamertag") as HTMLElement).hidden).toBe(true);
    page.w.close();
  });

  it("asks a signed-out visitor to sign in and calls nothing", async () => {
    const page = await open({}, null);
    expect(page.text()).toContain("Iniciá sesión");
    expect(page.calls).toEqual([]);
  });

  it("asks for penalties on a level score and sends them, with names as text", async () => {
    const page = await open({ [VIEW]: view, [RESULTS]: { recorded: true } });
    const document = page.w.document;
    expect(document.querySelector("#pt-root img")).toBeNull();
    const inputs = [...document.querySelectorAll("input[type=number]")] as any[];
    const type = (input: any, value: string) => {
      input.value = value;
      input.dispatchEvent(new page.w.Event("input"));
    };
    const penalties = inputs[2].closest(".ff-side").parentElement;
    expect(penalties.hidden).toBe(true);
    type(inputs[0], "2");
    type(inputs[1], "2");
    expect(penalties.hidden).toBe(false);
    type(inputs[2], "5");
    type(inputs[3], "4");
    ([...document.querySelectorAll("button")].find((b: any) => b.textContent === "Guardar resultado") as any).click();
    await settle();
    const sent = page.calls.find((c) => c.at === RESULTS)!;
    expect(JSON.parse(sent.body!)).toEqual({ round: 1, match: 1, goalsA: 2, goalsB: 2, penaltiesA: 5, penaltiesB: 4 });
    page.w.close();
  });

  it("sends a player's score with the photo as a form, and lets the organizer confirm a report", async () => {
    const mine = { ...match, canRecord: false, canReport: true, mySide: "A", mine: true };
    const page = await open({ [VIEW]: { ...view, organizer: false, registered: true, rounds: [[mine]] } });
    const document = page.w.document;
    const [a, b] = [...document.querySelectorAll("input[type=number]")] as any[];
    a.value = "3";
    b.value = "1";
    const send = () => ([...document.querySelectorAll("button")].find((x: any) => x.textContent === "Enviar resultado") as any).click();
    send();
    expect(document.getElementById("pt-status").textContent).toBe("Elegí la foto del marcador final.");
    const file = new page.w.File(["x"], "f.jpg", { type: "image/jpeg" });
    Object.defineProperty(document.querySelector("input[type=file]"), "files", { value: [file] });
    send();
    await settle();
    const sent = page.calls.find((c) => c.at === "POST /api/gaming/fifa/tournaments/ABC234/reports")!.body as any;
    expect([sent.get("goalsA"), sent.get("goalsB"), sent.get("penaltiesA"), sent.get("photo").name]).toEqual(["3", "1", null, "marcador.jpg"]);
    page.w.close();

    const report = { side: "B", goalsA: 0, goalsB: 2, penaltiesA: null, penaltiesB: null };
    const host = await open({ [VIEW]: { ...view, rounds: [[{ ...match, reports: [report] }]] }, [RESULTS]: {} });
    ([...host.w.document.querySelectorAll("button")].find((x: any) => x.textContent === "Validar este resultado") as any).click();
    await settle();
    expect(JSON.parse(host.calls.find((c) => c.at === RESULTS)!.body!)).toMatchObject({ round: 1, match: 1, goalsA: 0, goalsB: 2 });
    host.w.close();
  });

  it("shows the opponent's gamertag as text, with a button to copy it", async () => {
    const mine = { ...match, canRecord: false, mine: true, mySide: "A", consoles: [{ platform: "PS5", gamertag: "Yo" }, { platform: "XBOX", gamertag: "Rival 9" }] };
    const page = await open({ [VIEW]: { ...view, organizer: false, registered: true, rounds: [[mine]] } });
    const text = page.w.document.getElementById("pt-root").textContent;
    expect(text).toContain("en Xbox: Rival 9");
    expect(text).not.toContain("en PS5: Yo");
    expect([...page.w.document.querySelectorAll("button")].some((b: any) => b.textContent === "Copiar")).toBe(true);
    page.w.close();
  });

  it("asks to join when the organizer approves, and lets the request be cancelled", async () => {
    const open_ = { ...view, status: "REGISTRATION", organizer: false, rounds: [], players: null, hasGamertag: true, entryMode: "APPROVAL", requestStatus: null };
    for (const [requestStatus, label] of [[null, "Pedir inscripción"], ["PENDING", "Cancelar solicitud"]] as const) {
      const page = await open({ [VIEW]: { ...open_, requestStatus } });
      expect([...page.w.document.querySelectorAll("#pt-root button")].map((b: any) => b.textContent)).toEqual([label]);
      page.w.close();
    }
  });

  it("lets the organizer answer a request, with names as text", async () => {
    const asking = { requestId: "r1", name: NASTY, status: "PENDING", console: { platform: "PS5", gamertag: "Yo" } };
    const at = "POST /api/gaming/fifa/tournaments/ABC234/requests";
    const page = await open({ [VIEW]: { ...view, status: "REGISTRATION", rounds: [], entryMode: "APPROVAL", requests: [asking] }, [at]: { decided: true } });
    const document = page.w.document;
    expect(document.querySelector("#pt-root img")).toBeNull();
    ([...document.querySelectorAll("button")].find((b: any) => b.textContent === "Aceptar") as any).click();
    await settle();
    expect(JSON.parse(page.calls.find((c) => c.at === at)!.body!)).toEqual({ requestId: "r1", accept: true });
    page.w.close();
  });
});

describe("fifa round dates on the tournament page", () => {
  const DEADLINES = "POST /api/gaming/fifa/tournaments/ABC234/deadlines";

  it("shows a player the day and gives them nothing to change", async () => {
    const page = await open({ [VIEW]: { ...view, organizer: false, registered: true, deadlines: ["2027-01-08"], rounds: [[{ ...match, canRecord: false }]] } });
    expect(page.text()).toContain("Jueguen antes del viernes, 8 de enero");
    expect(page.w.document.querySelector("input[type=date]")).toBeNull();
    page.w.close();
  });

  it("lets the organizer save the day of a round", async () => {
    const page = await open({ [VIEW]: { ...view, deadlines: [null] }, [DEADLINES]: { saved: true } });
    const document = page.w.document;
    (document.querySelector("input[type=date]") as any).value = "2027-01-08";
    ([...document.querySelectorAll("button")].find((b: any) => b.textContent === "Guardar fecha") as any).click();
    await settle();
    expect(JSON.parse(page.calls.find((c) => c.at === DEADLINES)!.body!)).toEqual({ round: 1, dueOn: "2027-01-08" });
    page.w.close();
  });
});
