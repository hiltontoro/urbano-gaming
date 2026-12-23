import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as jsdomModule from "jsdom";
const { JSDOM } = ((jsdomModule as any).default?.JSDOM ? (jsdomModule as any).default : jsdomModule) as typeof jsdomModule;
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const html = read("halloween-2026.html");
describe("Halloween 2026 is a finalized history, not a voting flow", () => {
  it("uses the shared brand and records date, venue and four categories with the four approved historical winners and no personal contact details", () => {
    const doc = new JSDOM(html).window.document;
    expect(doc.querySelector('link[href="/experience.css"]')).not.toBeNull();
    expect(doc.querySelectorAll("h1")).toHaveLength(1);
    expect(doc.body.textContent).toContain("Evento finalizado");
    expect(doc.body.textContent).toContain("The Pub by Beer Box");
    expect(doc.body.textContent).toContain("31 de octubre de 2026");
    expect(Array.from(doc.querySelectorAll("#categories-title + ul li"), e => e.textContent)).toEqual(["Más Elaborado", "Más Sexy", "Dúo o Grupo", "Más Divertido"]);
    expect(doc.querySelectorAll("form, input, button, [data-feat]")).toHaveLength(0);
    expect(doc.querySelectorAll('script[src="/halloween-gallery.js"]')).toHaveLength(1);
    expect(Array.from(doc.querySelectorAll("a"), a => a.href).join(" ")).not.toMatch(/community-voting-round|participar=/);
    expect(html).not.toMatch(/HAL-|public_name|public_code|@gmail|whatsapp|tel:|\/photos\/|\d+ votos/i);
    expect(Array.from(doc.querySelectorAll(".halloween-winners h3"), e => e.textContent)).toEqual(["Beetlejuice","Alien","Anakin y Padme","Po Kung Fu Panda"]);
    expect(Array.from(doc.querySelectorAll(".halloween-winners img"), e => e.getAttribute("src"))).toEqual(["04","08","23","29"].map(n => `/halloween-2026-fotos/foto-${n}-m.jpg`));
    expect(doc.querySelector('a[href="mailto:info@urbanohn.com"]')).not.toBeNull();
  });
  // jsdom does no hit testing: this pins the rule that switches the overlay off. With the overlay on, a tap anywhere on the first screen went to "/".
  it("switches off the shared button's stretched overlay, because no card surrounds the button on this page", () => {
    const doc = new JSDOM(html).window.document;
    const buttons = Array.from(doc.querySelectorAll(".xp-cta"));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].closest(".xp")).toBeNull();
    expect(buttons[0].closest(".event-history"), "the rule below reaches the button only inside this block").not.toBeNull();
    const own = Array.from(doc.querySelectorAll("style"), style => style.textContent).join("\n");
    expect(own).toMatch(/\.event-history \.xp-cta::before\s*\{\s*content:\s*none;\s*\}/);
  });
  it.each(["index.html", "voting.html"])("%s cannot resurrect Halloween's active promotion from an old featured response", file => {
    const doc = new JSDOM(read(file)).window.document;
    expect(doc.querySelector('[src="/featuredContest.js"], [data-feat]')).toBeNull();
    expect(doc.querySelector('a[href="/halloween-2026.html"]')).not.toBeNull();
  });
  it("server redirects the real contest, its old no-ID entry and its screen, but not other contest IDs or APIs", async () => {
    const config = (await import("../next.config.mjs")).default;
    // The official-address redirect has its own test.
    const rules = (await config.redirects!()).filter((rule: any) => rule.source.startsWith("/community-voting-round"));
    expect(rules).toHaveLength(3);
    expect(rules.every((rule: any) => rule.destination === "/halloween-2026.html" && rule.permanent === false)).toBe(true);
    expect(rules.map((rule: any) => rule.source)).toEqual(["/community-voting-round.html", "/community-voting-round.html", "/community-voting-round-display.html"]);
    expect(rules[0].has).toEqual([{ type: "query", key: "c", value: "94297d45-986a-423c-a1e9-9438bf1127c5" }]);
    expect(rules[1].missing).toEqual([{ type: "query", key: "c" }]);
    expect(rules[2].has).toEqual(rules[0].has);
  });
});

describe("temporary Halloween photos selected from the collages", () => {
  const windows: Array<InstanceType<typeof JSDOM>["window"]> = [];
  afterEach(() => { windows.splice(0).forEach(w => w.close()); vi.restoreAllMocks(); });
  function boot(at = "2026-11-01T20:00:00Z", file = "halloween-2026.html") {
    // The retired endpoint-based module retains its retention contract; the approved static gallery is a separate publication.
    const legacyFixture = '<h1>Halloween 2026</h1><p>Evento finalizado</p><section data-memories-section hidden><div data-halloween-memories="gallery" hidden></div></section>';
    const w = new JSDOM(legacyFixture, { url: "https://example.test/", runScripts: "outside-only" }).window;
    windows.push(w);
    vi.spyOn(w.Date, "now").mockReturnValue(Date.parse(at));
    w.eval(read("halloween-memories.js"));
    return w;
  }
  it("loads six original photos through existing guarded endpoints, not permanent public image copies", () => {
    const w = boot();
    const images = Array.from(w.document.querySelectorAll("[data-halloween-memories] img"));
    expect(images).toHaveLength(6);
    for (const image of images) {
      expect(image.getAttribute("src")).toMatch(/^\/api\/gaming\/community-voting\/rounds\/[0-9a-f-]{36}\/photos\/\d{4}\?v=full$/);
      expect(image.getAttribute("alt")).toBe("");
      image.dispatchEvent(new w.Event("load"));
    }
    expect(w.document.querySelector<HTMLElement>("[data-memories-section]")!.hidden).toBe(false);
    expect(read("halloween-memories.js")).not.toMatch(/localStorage|sessionStorage|fetch\(|POST|innerHTML|HAL-/);
  });
  // The Home showed three of these photographs on its top "Past events" card until the redesign of 2026-12-07. They stopped loading on 2026-11-08
  // (the deadline below), and the Founder asked for the event to move inside the URBANO Voting card, behind "View past events".
  it("the Home carries none of the temporary photographs: no memories script, no photo endpoint, and the event sits inside the Voting card without vote or registration controls", () => {
    const home = read("index.html");
    expect(home).not.toMatch(/halloween-memories|data-halloween-memories|community-voting\/rounds/);
    const doc = new JSDOM(home).window.document;
    const past = doc.querySelector("#history")!;
    expect(past.closest("article")!.classList.contains("xp-voting")).toBe(true);
    expect(past.querySelector('a[href="/halloween-2026.html"]')).not.toBeNull();
    expect(past.querySelectorAll("form, input, button, [data-feat]")).toHaveLength(0);
    expect(doc.querySelector("[data-feat]")).toBeNull();
  });
  it.each(["2026-11-08T06:00:00Z", "2026-11-09T00:00:00Z"])("never loads photos after the seven-day deadline: %s", at => {
    const w = boot(at);
    expect(w.document.querySelectorAll("[data-halloween-memories] img")).toHaveLength(0);
    expect(w.document.querySelector<HTMLElement>("[data-memories-section]")!.hidden).toBe(true);
    expect(w.document.body.textContent).toContain("Evento finalizado");
  });
  it("removes photographs from a tab restored after expiry", () => {
    const w = boot();
    vi.mocked(w.Date.now).mockReturnValue(Date.parse("2026-11-08T06:00:00Z"));
    w.dispatchEvent(new w.Event("pageshow"));
    expect(w.document.querySelectorAll("[data-halloween-memories] img")).toHaveLength(0);
  });
  it("hides failed or withdrawn photographs without showing broken image controls or hiding the history", () => {
    const w = boot();
    for (const image of w.document.querySelectorAll("[data-halloween-memories] img")) image.dispatchEvent(new w.Event("error"));
    expect(w.document.querySelectorAll("[data-halloween-memories] img")).toHaveLength(0);
    expect(w.document.querySelector<HTMLElement>("[data-memories-section]")!.hidden).toBe(true);
    expect(w.document.querySelector("h1")!.textContent).toBe("Halloween 2026");
  });
});


describe("approved static Halloween gallery", () => {
  it("renders only local photo paths and valid dimensions, without interpreting labels as markup", async () => {
    const w = new JSDOM(html, {url:"https://example.test/",runScripts:"outside-only"}).window;
    (w as any).fetch=async()=>({ok:true,json:async()=>({photos:[
      {full:"/halloween-2026-fotos/foto-04.jpg",thumb:"/halloween-2026-fotos/foto-04-m.jpg",width:1200,height:1600},
      {full:"https://elsewhere.test/photo.jpg",thumb:"/halloween-2026-fotos/foto-04-m.jpg",width:1200,height:1600},
      {full:"/halloween-2026-fotos/foto-08.jpg",thumb:"/halloween-2026-fotos/foto-08-m.jpg",width:-1,height:1600}
    ]})});
    w.eval(read("halloween-gallery.js")); await new Promise(r=>setTimeout(r,0));
    expect(w.document.querySelectorAll("[data-gallery] img")).toHaveLength(1);
    expect((w.document.querySelector("[data-gallery-section]") as HTMLElement).hidden).toBe(false);
    expect(w.document.querySelector("[data-gallery] a")!.getAttribute("href")).toBe("/halloween-2026-fotos/foto-04.jpg");
    w.close();
  });
});

describe("a Halloween photo opens over the gallery and can be closed", () => {
  const PHOTO = "/halloween-2026-fotos/foto-04.jpg";
  const tick = () => new Promise(r => setTimeout(r, 20));
  async function boot() {
    const w = new JSDOM(html, {url:"https://example.test/halloween-2026.html",runScripts:"outside-only"}).window;
    (w as any).fetch=async()=>({ok:true,json:async()=>({photos:[{full:"/halloween-2026-fotos/foto-11.jpg",thumb:"/halloween-2026-fotos/foto-11-m.jpg",width:1200,height:1600}]})});
    w.eval(read("halloween-gallery.js")); w.eval(read("halloween-viewer.js")); await tick();
    return w;
  }
  function tap(w: any, target: Element, over: object = {}) {
    const event = new w.MouseEvent("click", {bubbles:true,cancelable:true,button:0,...over});
    target.dispatchEvent(event);
    return event as MouseEvent;
  }
  const viewer = (w: any) => w.document.querySelector(".photo-viewer") as HTMLElement | null;

  it("the page loads the viewer", () => {
    expect(new JSDOM(html).window.document.querySelectorAll('script[src="/halloween-viewer.js"]')).toHaveLength(1);
  });

  it("a tap on a winner or on a gallery photo shows it on the same page", async () => {
    const w = await boot();
    for (const [selector, src] of [[".halloween-winners a img", PHOTO], ["[data-gallery] a img", "/halloween-2026-fotos/foto-11.jpg"]]) {
      const event = tap(w, w.document.querySelector(selector)!);
      expect(event.defaultPrevented).toBe(true);
      expect(viewer(w)!.querySelector("img")!.getAttribute("src")).toBe(src);
      expect(w.document.activeElement!.textContent).toBe("✕ Cerrar");
      (viewer(w)!.querySelector("button") as HTMLElement).click(); await tick();
      expect(viewer(w)).toBeNull();
    }
    w.close();
  });

  it.each(["button", "outside", "escape", "back"])("closes with %s, back on the same page and on the photo that was tapped", async how => {
    const w = await boot();
    const link = w.document.querySelector(".halloween-winners a") as HTMLAnchorElement;
    const before = w.history.length;
    tap(w, link);
    expect(w.history.length).toBe(before + 1);
    expect(w.history.state).toEqual({photoViewer:true});
    tap(w, viewer(w)!.querySelector("img")!);
    expect(viewer(w), "a tap on the photo itself keeps it open").not.toBeNull();
    if (how === "button") (viewer(w)!.querySelector("button") as HTMLElement).click();
    if (how === "outside") tap(w, viewer(w)!);
    if (how === "escape") w.document.dispatchEvent(new w.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    if (how === "back") w.history.back();
    await tick();
    expect(viewer(w)).toBeNull();
    expect(w.history.state, "the viewer's history step is gone").toBeNull();
    expect(w.document.documentElement.classList.contains("photo-viewer-open")).toBe(false);
    expect(w.document.activeElement).toBe(link);
    expect(w.location.pathname).toBe("/halloween-2026.html");
    w.close();
  });

  it("leaves other links and a tap meant for a new tab alone", async () => {
    const w = await boot();
    // jsdom cannot navigate: stop it after the viewer had its chance to act
    let taken: boolean[] = [];
    w.addEventListener("click", e => { taken.push(e.defaultPrevented); e.preventDefault(); });
    tap(w, w.document.querySelector(".halloween-winners a")!, {metaKey:true});
    tap(w, w.document.querySelector("a.xp-cta")!);
    expect(taken).toEqual([false, false]);
    expect(viewer(w)).toBeNull();
    w.close();
  });
});
