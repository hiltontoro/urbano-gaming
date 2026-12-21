import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as jsdomModule from "jsdom";

/**
 * The account button of the shared header is an icon (a 44 px circle with a person), never a text button.
 *
 * Two stylesheets decide how it looks:
 *  - urbanoMenu.css (Header account icon, 2026-12-14): font-size 0, no padding, a 99 px radius, the person drawn by ::before.
 *  - siteShell.css (the unified frame, 2026-12-17): one rule that gives every button 14 px text, 10px 18px padding and a 1.35 line height.
 * That frame rule carries two ids hidden inside :not(#board button) and :not(#stage button), so it weighs (2,36,8) against the icon rule's (1,3,0).
 * The heavier rule won: in Production every page with the shared header drew "Iniciar sesión / Crear cuenta" clipped inside the circle
 * ("ón / Cr"), and the circle became a rounded square.
 *
 * Why this file does the cascade itself: jsdom's getComputedStyle does not weigh selectors (the later rule wins), and the visual check of the frame
 * ran on a page with no APIs, where the button sits in its "unavailable" state and never turns into an icon. So, for every page that has the
 * button, this resolves which rule WINS each property (important, then selector weight, then order, as the CSS spec says) for the button in
 * each state it is shown in, at a phone width and a desktop width, and requires the winner to be urbanoMenu.css.
 *
 * The one exception is on purpose: while the server cannot be reached the button says so in words (data-urbano-state=unavailable) and
 * must stay a readable label, so there the font size must be above zero.
 */

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");
// jsdom is CommonJS: depending on the loader its classes are named exports or members of the default export.
const JSDOM: typeof jsdomModule.JSDOM = (jsdomModule as any).JSDOM ?? (jsdomModule as any).default.JSDOM;

type Weight = [number, number, number];
const heavier = (a: Weight, b: Weight) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of list) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { parts.push(current); current = ""; } else current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Selectors Level 4 weight [ids, classes/attributes/pseudo-classes, types/pseudo-elements]: :is, :not and :has weigh their heaviest argument, :where weighs nothing. */
function weightOf(selector: string): Weight {
  let ids = 0, classes = 0, types = 0, i = 0;
  while (i < selector.length) {
    const rest = selector.slice(i);
    const ch = selector[i];
    let m: RegExpExecArray | null;
    if (ch === "#" && (m = /^#[\w-]+/.exec(rest))) { ids++; i += m[0].length; }
    else if (ch === "." && (m = /^\.[\w-]+/.exec(rest))) { classes++; i += m[0].length; }
    else if (ch === "[") { classes++; i = selector.indexOf("]", i) + 1; }
    else if (ch === ":") {
      if (rest.startsWith("::")) { m = /^::[\w-]+/.exec(rest)!; types++; i += m[0].length; continue; }
      m = /^:([\w-]+)/.exec(rest)!;
      const name = m[1];
      i += m[0].length;
      if (selector[i] === "(") {
        let depth = 0, j = i;
        for (; j < selector.length; j++) {
          if (selector[j] === "(") depth++;
          if (selector[j] === ")" && --depth === 0) break;
        }
        const inner = selector.slice(i + 1, j);
        i = j + 1;
        if (name === "is" || name === "not" || name === "has") {
          const top = splitTop(inner).map(weightOf).reduce<Weight>((a, b) => (heavier(a, b) >= 0 ? a : b), [0, 0, 0]);
          ids += top[0]; classes += top[1]; types += top[2];
        } else if (name !== "where") classes++;
      } else classes++;
    } else if (" >+~*".includes(ch)) i++;
    else if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) { types++; i += m[0].length; }
    else i++;
  }
  return [ids, classes, types];
}

type Rule = { file: string; selector: string; weight: Weight; order: number; style: any; width: { min: number; max: number } };

const parsed = new Map<string, Rule[]>();
let orderCounter = 0;
/** The rules of one stylesheet, with the width range each one applies in (only min-width / max-width queries are understood; print and preference queries are left out). */
function rulesOf(file: string): Rule[] {
  const known = parsed.get(file);
  if (known) return known;
  const css = readFileSync(path.join(PUBLIC, file), "utf8");
  const sheet = new JSDOM(`<style>${css}</style>`).window.document.styleSheets[0];
  const out: Rule[] = [];
  const walk = (rules: any, width: { min: number; max: number }) => {
    for (const rule of Array.from(rules) as any[]) {
      if (rule.media) {
        const query = String(rule.media.mediaText);
        if (/print|forced-colors|prefers-|hover|pointer/.test(query)) continue;
        const max = /max-width:\s*(\d+)px/.exec(query);
        const min = /min-width:\s*(\d+)px/.exec(query);
        walk(rule.cssRules, { min: Math.max(width.min, min ? +min[1] : 0), max: Math.min(width.max, max ? +max[1] : Infinity) });
      } else if (rule.selectorText) {
        for (const selector of splitTop(rule.selectorText)) out.push({ file, selector, weight: weightOf(selector), order: orderCounter++, style: rule.style, width });
      } else if (rule.cssRules && rule.conditionText !== undefined) walk(rule.cssRules, width); // @supports
    }
  };
  walk(sheet.cssRules, { min: 0, max: Infinity });
  parsed.set(file, out);
  return out;
}

// Selectors that describe a moment (hover, focus, a pseudo-element) and not how the button rests; the others must be readable by jsdom.
const NOT_THE_RESTING_ELEMENT = /::|:(hover|focus|focus-visible|focus-within|active|visited|target|checked|disabled|enabled|placeholder-shown|-webkit-|-moz-)/;

type Declaration = { property: string; value: string; important: boolean; weight: Weight; order: number; file: string; selector: string };

function declarationsFor(el: Element, files: string[], width: number, unreadable: string[]): Declaration[] {
  const out: Declaration[] = [];
  for (const file of files) {
    for (const rule of rulesOf(file)) {
      if (width < rule.width.min || width > rule.width.max) continue;
      if (NOT_THE_RESTING_ELEMENT.test(rule.selector)) continue;
      let hit = false;
      try { hit = el.matches(rule.selector); } catch { unreadable.push(`${file}: ${rule.selector}`); continue; }
      if (!hit) continue;
      for (let k = 0; k < rule.style.length; k++) {
        const property = rule.style[k] as string;
        out.push({ property, value: rule.style.getPropertyValue(property), important: rule.style.getPropertyPriority(property) === "important", weight: rule.weight, order: rule.order, file, selector: rule.selector });
      }
    }
  }
  return out;
}

const winner = (list: Declaration[], property: string) =>
  list.filter((d) => d.property === property).sort((a, b) => Number(b.important) - Number(a.important) || heavier(b.weight, a.weight) || b.order - a.order)[0];

const stylesheetsOf = (doc: Document) =>
  Array.from(doc.querySelectorAll('link[rel="stylesheet"]'))
    .map((l) => (l.getAttribute("href") ?? "").split("?")[0])
    .filter((href) => href.startsWith("/") && href.endsWith(".css"))
    .map((href) => href.slice(1));

const PAGES = readdirSync(PUBLIC)
  .filter((f) => f.endsWith(".html"))
  .filter((f) => {
    const doc = new JSDOM(readFileSync(path.join(PUBLIC, f), "utf8")).window.document;
    return !!doc.querySelector(".shell-header #btn-signin");
  })
  .sort();

// What each state of the button is: signed out, signed in, signed in with the profile still to complete, and the link that replaces the button once somebody is signed in.
const ICON_STATES = [
  { name: "#btn-signin, signed out", target: "#btn-signin", set: (el: Element) => el.removeAttribute("data-urbano-state") },
  { name: "#btn-signin, signed in", target: "#btn-signin", set: (el: Element) => el.setAttribute("data-urbano-state", "authenticated") },
  { name: "#btn-signin, profile to complete", target: "#btn-signin", set: (el: Element) => el.setAttribute("data-urbano-state", "profile_incomplete") },
  { name: "#account-link, signed in", target: "#account-link", set: (el: Element) => el.removeAttribute("hidden") },
];
const ICON_PROPERTIES = ["font-size", "line-height", "border-radius", "padding-top", "padding-right", "padding-bottom", "padding-left"];
const WIDTHS = [390, 1280];

describe("the account button of the shared header stays an icon", () => {
  it("finds the pages that carry it: the product's pages with the shared header, not a handful", () => {
    expect(PAGES.length).toBeGreaterThanOrEqual(18);
    for (const must of ["index.html", "score.html", "soccer-predictions.html", "trivia.html", "voting.html", "poker.html", "competitions.html", "level33.html", "sala.html", "profile.html"]) {
      expect(PAGES, must).toContain(must);
    }
  });

  it("the icon rule says what an icon is: no text, no padding, a circle, and the person drawn by ::before", () => {
    const rule = rulesOf("urbanoMenu.css").find((r) => r.selector === ".shell-header.ug-account-icons #btn-signin:not([data-urbano-state=unavailable])");
    expect(rule, "the icon rule of #btn-signin").toBeDefined();
    expect(parseFloat(rule!.style.getPropertyValue("font-size"))).toBe(0);
    expect(parseFloat(rule!.style.getPropertyValue("padding-left"))).toBe(0);
    expect(parseFloat(rule!.style.getPropertyValue("border-radius"))).toBe(99);
    expect(rulesOf("urbanoMenu.css").some((r) => /#btn-signin:not\(\[data-urbano-state=unavailable\]\)::before/.test(r.selector))).toBe(true);
  });

  for (const page of PAGES) {
    it(`${page}: in every state it is shown in, the icon rule wins, on a phone and on a desktop`, () => {
      const doc = new JSDOM(readFileSync(path.join(PUBLIC, page), "utf8")).window.document;
      const files = stylesheetsOf(doc);
      expect(files, `${page} loads the two stylesheets that decide it`).toEqual(expect.arrayContaining(["siteShell.css", "urbanoMenu.css"]));
      // the scripts that put the classes on: siteShell.js (ug-site-header) and urbanoMenu.js (ug-account-icons); body.ug-site is in the page itself
      expect(doc.body.classList.contains("ug-site"), `${page} body.ug-site`).toBe(true);
      for (const script of ["/siteShell.js", "/urbanoMenu.js"]) expect(doc.querySelector(`script[src^="${script}"]`), `${page} loads ${script}`).not.toBeNull();
      const header = doc.querySelector(".shell-header")!;
      header.classList.add("ug-site-header", "ug-account-icons");

      const unreadable: string[] = [];
      for (const state of ICON_STATES) {
        const el = doc.querySelector(state.target);
        if (!el) continue; // not every page has the link
        state.set(el);
        for (const width of WIDTHS) {
          const declared = declarationsFor(el, files, width, unreadable);
          for (const property of ICON_PROPERTIES) {
            const won = winner(declared, property);
            expect(won, `${page} ${state.name} @${width}px: ${property} has a winner`).toBeDefined();
            expect(won!.file, `${page} ${state.name} @${width}px: ${property} is decided by ${won!.file} ("${won!.selector.slice(0, 80)}": ${won!.value}), not by the icon rule`).toBe("urbanoMenu.css");
          }
        }
      }
      expect(unreadable, "every selector that could reach the button was readable").toEqual([]);
    });
  }

  it("while the server cannot be reached the button is still a readable label: the frame's text size stays on it", () => {
    for (const page of PAGES) {
      const doc = new JSDOM(readFileSync(path.join(PUBLIC, page), "utf8")).window.document;
      const header = doc.querySelector(".shell-header")!;
      header.classList.add("ug-site-header", "ug-account-icons");
      const el = doc.querySelector("#btn-signin")!;
      el.setAttribute("data-urbano-state", "unavailable");
      for (const width of WIDTHS) {
        const won = winner(declarationsFor(el, stylesheetsOf(doc), width, []), "font-size");
        expect(won, `${page} @${width}px`).toBeDefined();
        expect(parseFloat(won!.value), `${page} @${width}px: the label of the unavailable state is not hidden`).toBeGreaterThan(0);
      }
    }
  });
});
