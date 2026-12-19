import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
const publicDir = join(process.cwd(), "public");
const page = (name: string) => new JSDOM(readFileSync(join(publicDir, name), "utf8")).window.document;
describe("Tickets presentation", () => {
  it("keeps every Home card within the same frame and Tickets last", () => {
    const doc = page("index.html");
    const cards = [...doc.querySelectorAll("main article, main .play-card")];
    expect(cards.length).toBe(8);
    for (const card of cards) expect(card.closest(".wrap")).not.toBeNull();
    expect(cards.at(-1)?.getAttribute("aria-labelledby")).toBe("tickets-title");
  });
  it("opens the information page through the same discover-more action", () => {
    const card = page("index.html").querySelector('[aria-labelledby="tickets-title"] article')!;
    const link = card.querySelector<HTMLAnchorElement>("a.xp-cta")!;
    expect(link.getAttribute("href")).toBe("/tickets.html");
    expect(link.querySelector('[data-i18n="home.xp.cta"]')).not.toBeNull();
    expect(existsSync(join(publicDir, "tickets.html"))).toBe(true);
    expect(card.querySelector('img[src="/assets/games/tickets.svg"]')).not.toBeNull();
  });
  it("explains purchases, reservations and organizers without opening transactions", () => {
    const doc = page("tickets.html");
    const main = doc.querySelector("main")!;
    expect(main.textContent).toContain("Comprá tu entrada o reservá tu espacio");
    expect(main.textContent).toContain("organizado por URBANO o por uno de sus aliados");
    expect(main.textContent).toContain("todavía no están habilitadas");
    expect(main.querySelectorAll("form, input, button").length).toBe(0);
    const logo = new JSDOM(readFileSync(join(publicDir, "assets/games/tickets.svg"), "utf8"), { contentType: "image/svg+xml" }).window.document;
    expect(logo.querySelector("parsererror")).toBeNull();
  });
});
