import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

/** The presentation page the Home card «Descubrí más» opens (Founder, 2026-12-20): what the game is, how it works, the rules, and the way to play. */

const html = readFileSync(join(__dirname, "..", "public", "level33-info.html"), "utf8");
const doc = new JSDOM(html).window.document;

describe("the Level 33 presentation page", () => {
  it("has the card's picture, a title, the way back and one way to play: the game's own screen", () => {
    expect(doc.querySelector("h1")!.textContent).toBe("URBANO Level 33");
    expect(doc.querySelector(".xp-art")!.getAttribute("src")).toBe("/assets/home/urbano-level33.webp");
    expect(doc.querySelector(".lp-back")!.getAttribute("href")).toBe("/#experiences");
    const play = Array.from(doc.querySelectorAll("main a")).filter((a) => a.getAttribute("href") === "/level33.html");
    expect(play.length).toBeGreaterThanOrEqual(1);
    expect(play.every((a) => a.textContent === "Jugar")).toBe(true);
  });

  it("explains how it works, the short rules and what is good to know", () => {
    expect(doc.querySelectorAll(".lp-steps .lp-step")).toHaveLength(3);
    const text = doc.querySelector("main")!.textContent!;
    for (const line of ["33 casillas", "Centro", "cruce", "duelo", "sin instalar nada", "no hay cuenta regresiva"]) {
      expect(text.toLowerCase(), line).toContain(line.toLowerCase());
    }
  });

  it("says an account is needed to play, and never that none is", () => {
    const text = doc.querySelector("main")!.textContent!;
    expect(text).toContain("Para jugar necesitás tu cuenta URBANO.");
    expect(text).not.toMatch(/no hace falta cuenta|sin cuenta/i);
  });

  it("is a page that can be found and shared (no noindex), has the shared header and loads scripts only from its own site", () => {
    expect(html).not.toMatch(/noindex/i);
    expect(doc.querySelector(".shell-header")).not.toBeNull();
    const sources = Array.from(doc.querySelectorAll("script[src]"), (s) => s.getAttribute("src")!);
    expect(sources.every((src) => src.startsWith("/") && !src.startsWith("//")), sources.join(" ")).toBe(true);
    expect(Array.from(html.matchAll(/<(?:script|link|img)[^>]+(?:src|href)="(https?:[^"]*)"/g), (m) => m[1]).filter((u) => !/fonts\.(googleapis|gstatic)\.com|urbanohn\.com|tecnomovi\.com|gaming\.urbanohn/.test(u))).toEqual([]);
  });
});
