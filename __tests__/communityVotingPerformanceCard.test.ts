import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { normalizePublicName } from "../lib/gaming/communityVoting/contest/registration";

/**
 * The CARD of a performance (a karaoke night, a talent show): a typographic image drawn in the station's browser from a name and an optional song, then
 * sent through the same capture path as a photograph. The module is pure — the canvas and the text measurer are injected — so every rule is provable here:
 *   - the name follows the SERVER's rule for a public name (a differential test against the server's own function), the song has its own;
 *   - text wraps on words, shrinks to fit, breaks a word wider than a line by character (never inside a character) and, as a last resort, is cut with an ellipsis;
 *   - nothing is drawn outside the frame, whatever the text; the thumbnail is the same composition at 360 x 480;
 *   - both renditions are JPEGs under the limits the page asks for (below the server's), and anything that is not a JPEG is refused.
 */

type Measure = (text: string, px: number, weight: number) => number;
interface Layout {
  width: number; height: number;
  brand: { text: string; y: number; fontPx: number; weight: number };
  name: { lines: string[]; fontPx: number; weight: number; lineHeight: number; top: number; truncated: boolean };
  rule: { y: number; width: number; height: number } | null;
  title: { lines: string[]; fontPx: number; weight: number; lineHeight: number; top: number; truncated: boolean } | null;
  bottom: number;
}
interface Card {
  WIDTH: number; HEIGHT: number; THUMB_WIDTH: number; THUMB_HEIGHT: number; NAME_MIN: number; NAME_MAX: number; TITLE_MAX: number;
  BYTE_LIMITS: { full: number; thumb: number };
  PALETTE: Record<string, string>;
  FONT_FACES: readonly string[];
  FONT_STACK: string;
  validate(input: unknown): { ok: boolean; name: string; title: string; errors: { name?: string; title?: string } };
  wrap(text: string, px: number, weight: number, maxWidth: number, measure: Measure): string[];
  fit(text: string, sizes: number[], weight: number, maxWidth: number, maxLines: number, measure: Measure): { fontPx: number; lines: string[]; truncated: boolean };
  cardLayout(input: { name: string; title?: string; measure: Measure }): Layout;
  drawCard(ctx: unknown, layout: Layout, scale: number): void;
  encodeJpeg(canvas: unknown, maxBytes: number): { b64: string; url: string; bytes: number };
  render(input: { name: string; title?: string; createCanvas: (w: number, h: number) => unknown }): {
    full: { b64: string; bytes: number; width: number; height: number }; thumb: { b64: string; bytes: number; width: number; height: number }; preview: string; layout: Layout;
  };
}

const SOURCE = readFileSync("public/communityVotingPerformanceCard.js", "utf-8");
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const C = new Function(`${SOURCE}\nreturn CommunityVotingPerformanceCard;`)() as Card;

/** Every character is 0.6 em wide: wide enough to wrap, simple enough to reason about. */
const measure: Measure = (text, px) => 0.6 * px * Array.from(text).length;
const TEXT_WIDTH = 960;

function recorder() {
  const calls: any[][] = [];
  const ctx: any = { font: "", fillStyle: "", strokeStyle: "", textAlign: "", textBaseline: "", lineWidth: 0 };
  for (const m of ["save", "restore", "scale", "fillRect", "beginPath", "moveTo", "arcTo", "closePath", "stroke"]) ctx[m] = (...a: any[]) => { calls.push([m, ...a]); };
  ctx.fillText = (text: string, x: number, y: number) => { calls.push(["fillText", text, x, y, ctx.font, ctx.fillStyle]); };
  ctx.createRadialGradient = (...a: any[]) => { calls.push(["createRadialGradient", ...a]); return { addColorStop: (...b: any[]) => { calls.push(["addColorStop", ...b]); } }; };
  ctx.measureText = (t: string) => ({ width: measure(t, Number(/(\d+)px/.exec(ctx.font)?.[1] ?? 0), 0) });
  return { ctx, calls };
}

describe("what a card accepts", () => {
  it("applies the SERVER's rule to the name — the same answer as normalizePublicName for every input in a table", () => {
    const table: unknown[] = [
      "Ana", "  Ana  ", "An", "A", "", "   ", "x".repeat(40), "x".repeat(41), "ñ".repeat(40), "ñ".repeat(41), "🎤".repeat(20), "🎤".repeat(40), "🎤".repeat(41),
      "🎤", " 🎤 ", "🎤🎤", "🎤a", "a🎤", // one emoji is ONE character (two UTF-16 units): the database counts characters, so a lone one is too short for everyone
      "Ana\u0000", "Ana\nM", "Ana\tM", "Ana\u007fM", "Ana\u009fM", "Los Rockeros 🎸", " \u00a0Ana\u00a0 ", "a\u2028b", 7, null, undefined, {},
    ];
    for (const raw of table) {
      const mine = C.validate({ name: raw });
      const server = normalizePublicName(raw);
      // the server does not refuse U+2028/2029 (it is not a control character of its rule); the card refuses it too because it could break a line of text
      if (typeof raw === "string" && /[\u2028\u2029]/.test(raw)) { expect(mine.errors.name, JSON.stringify(raw)).toBeTruthy(); continue; }
      expect(mine.ok === (server !== null), JSON.stringify(raw)).toBe(true);
      if (server !== null) expect(mine.name, JSON.stringify(raw)).toBe(server);
    }
  });

  it("keeps the song optional, up to 60 characters, without control characters — and says what is wrong in plain words", () => {
    expect(C.validate({ name: "Ana", title: "" }).ok).toBe(true);
    expect(C.validate({ name: "Ana" }).ok).toBe(true);
    expect(C.validate({ name: "Ana", title: "  Bohemian Rhapsody  " })).toMatchObject({ ok: true, title: "Bohemian Rhapsody" });
    expect(C.validate({ name: "Ana", title: "ñ".repeat(60) }).ok).toBe(true);
    expect(C.validate({ name: "Ana", title: "ñ".repeat(61) })).toMatchObject({ ok: false, errors: { title: "La canción o el número puede tener hasta 60 letras." } });
    expect(C.validate({ name: "Ana", title: "🎵".repeat(60) }).ok).toBe(true); // counted by character, not by UTF-16 unit
    expect(C.validate({ name: "Ana", title: "🎵".repeat(61) }).ok).toBe(false);
    expect(C.validate({ name: "Ana", title: "a\u0007b" }).ok).toBe(false);
    expect(C.validate({ name: "A", title: "x" })).toMatchObject({ ok: false, errors: { name: "El nombre tiene de 2 a 40 letras." } });
    expect(C.validate(null).ok).toBe(false);
    expect(C.validate(undefined).ok).toBe(false);
    expect([C.NAME_MIN, C.NAME_MAX, C.TITLE_MAX]).toEqual([2, 40, 60]);
  });
});

describe("text wraps, shrinks and, as a last resort, is cut — and never leaves its line", () => {
  it("wraps on words and keeps every line inside the width", () => {
    const lines = C.wrap("Los Rockeros de la Colonia Kennedy", 100, 800, TEXT_WIDTH, measure);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(" ")).toBe("Los Rockeros de la Colonia Kennedy");
    for (const line of lines) expect(measure(line, 100, 800), line).toBeLessThanOrEqual(TEXT_WIDTH);
    expect(C.wrap("Ana", 100, 800, TEXT_WIDTH, measure)).toEqual(["Ana"]);
    expect(C.wrap("   ", 100, 800, TEXT_WIDTH, measure)).toEqual([]);
  });

  it("breaks a word wider than a line by character and never splits a character (emoji are two UTF-16 units)", () => {
    const word = "🎤".repeat(30); // 30 characters x 60 px at 100 px = 1800 px: two lines
    const lines = C.wrap(word, 100, 800, TEXT_WIDTH, measure);
    expect(lines.length).toBe(2);
    expect(lines.join("")).toBe(word);
    for (const line of lines) {
      expect(measure(line, 100, 800)).toBeLessThanOrEqual(TEXT_WIDTH);
      expect(Array.from(line).every((ch) => ch === "🎤"), "no half characters").toBe(true);
    }
    // a long word after short ones starts its own line
    const mixed = C.wrap(`Ana ${"W".repeat(40)}`, 100, 800, TEXT_WIDTH, measure);
    expect(mixed[0]).toBe("Ana");
    expect(mixed.slice(1).join("")).toBe("W".repeat(40));
  });

  it("picks the LARGEST size at which the text fits in the lines it may use", () => {
    const sizes = [150, 132, 116, 102, 90, 80, 72, 64];
    expect(C.fit("Ana", sizes, 800, TEXT_WIDTH, 3, measure)).toMatchObject({ fontPx: 150, lines: ["Ana"], truncated: false });
    let previous = 150;
    for (const n of [4, 8, 12, 16, 20, 26, 32, 40]) {
      const r = C.fit("W".repeat(n), sizes, 800, TEXT_WIDTH, 3, measure);
      expect(r.fontPx, `${n} characters`).toBeLessThanOrEqual(previous); // longer text never gets a larger font
      previous = r.fontPx;
      expect(r.lines.length).toBeLessThanOrEqual(3);
      for (const line of r.lines) expect(measure(line, r.fontPx, 800), `${n}: ${line}`).toBeLessThanOrEqual(TEXT_WIDTH);
    }
  });

  it("cuts the last line with an ellipsis that fits when even the smallest size needs more lines", () => {
    const r = C.fit("W".repeat(200), [64], 800, TEXT_WIDTH, 3, measure);
    expect(r.truncated).toBe(true);
    expect(r.lines).toHaveLength(3);
    expect(r.lines[2].endsWith("…")).toBe(true);
    for (const line of r.lines) expect(measure(line, 64, 800)).toBeLessThanOrEqual(TEXT_WIDTH);
    expect(C.fit("W".repeat(10), [64], 800, TEXT_WIDTH, 3, measure).truncated).toBe(false);
  });
});

describe("the layout: everything inside the frame, whatever the text", () => {
  const texts: Array<[string, string]> = [
    ["Ana", ""], ["Ana", "Bohemian Rhapsody"], ["Los Rockeros de la Colonia Kennedy", "Mi Gente — J Balvin y Willy William"],
    ["W".repeat(40), "M".repeat(60)], ["🎤".repeat(40), "🎵".repeat(60)], ["Ñandú Ñ", "Qué bonito es el Año Nuevo (versión acústica)"], ["Al", "x"],
  ];

  it("keeps every line within the text width and the whole block between the brand band and the frame", () => {
    for (const [name, title] of texts) {
      const l = C.cardLayout({ name, title, measure });
      const label = `${name} / ${title}`;
      for (const line of l.name.lines) expect(measure(line, l.name.fontPx, 800), label).toBeLessThanOrEqual(TEXT_WIDTH);
      expect(l.name.lines.length, label).toBeLessThanOrEqual(3);
      expect(l.name.top, label).toBeGreaterThanOrEqual(330);
      expect(l.bottom, label).toBeLessThanOrEqual(1450);
      if (title) {
        expect(l.title, label).toBeTruthy();
        for (const line of l.title!.lines) expect(measure(line, l.title!.fontPx, 600), label).toBeLessThanOrEqual(TEXT_WIDTH);
        expect(l.title!.lines.length, label).toBeLessThanOrEqual(3);
        expect(l.title!.top, label).toBeGreaterThanOrEqual(l.name.top + l.name.lines.length * l.name.lineHeight);
        expect(l.rule, label).toBeTruthy();
        expect(l.rule!.y, label).toBeGreaterThan(l.name.top + l.name.lines.length * l.name.lineHeight);
        expect(l.rule!.y, label).toBeLessThan(l.title!.top);
      } else {
        expect(l.title, label).toBeNull();
        expect(l.rule, label).toBeNull();
      }
      expect(l.name.truncated || (l.title?.truncated ?? false), label).toBe(false); // nothing the server accepts needs to be cut
    }
  });

  it("refuses what the card could not draw, with the page's own sentences", () => {
    expect(() => C.cardLayout({ name: "A", title: "", measure })).toThrow("CARD_INVALID");
    try { C.cardLayout({ name: "Ana", title: "x".repeat(61), measure }); throw new Error("did not throw"); } catch (e: any) { expect(e.errors.title).toBe("La canción o el número puede tener hasta 60 letras."); }
  });

  it("uses the card's own words: the brand, and none of a venue's, a festivity's or a photograph's", () => {
    const l = C.cardLayout({ name: "Ana", title: "Canción", measure });
    expect(l.brand.text).toBe("URBANO GAMING");
    expect(SOURCE).not.toMatch(/halloween|the pub\b|beer box|disfraz|foto|premio|honduras|tegucigalpa/i);
    expect("the public name").toMatch(/the pub/i); // …and the scan is not blind: without the word boundary it would flag the comment about the public name
  });
});

describe("drawing", () => {
  it("paints the background first, the brand, the name lines centred and in order, then the rule and the song — all inside the canvas", () => {
    const l = C.cardLayout({ name: "Los Rockeros de la Colonia Kennedy", title: "Mi Gente", measure });
    const { ctx, calls } = recorder();
    C.drawCard(ctx, l, 1);
    expect(calls[0][0]).toBe("save");
    expect(calls[calls.length - 1][0]).toBe("restore");
    expect(calls.filter((c) => c[0] === "save")).toHaveLength(calls.filter((c) => c[0] === "restore").length);
    const firstFill = calls.find((c) => c[0] === "fillRect")!;
    expect(firstFill.slice(1)).toEqual([0, 0, C.WIDTH, C.HEIGHT]);
    const texts = calls.filter((c) => c[0] === "fillText");
    expect(texts.map((c) => c[1])).toEqual(["URBANO GAMING", ...l.name.lines, ...l.title!.lines]);
    for (const c of texts) {
      expect(c[2], String(c[1])).toBe(C.WIDTH / 2); // centred
      expect(c[3], String(c[1])).toBeGreaterThan(0);
      expect(c[3], String(c[1])).toBeLessThan(C.HEIGHT);
    }
    const nameDraws = texts.filter((c) => l.name.lines.includes(c[1]));
    expect(nameDraws.every((c) => c[4] === `800 ${l.name.fontPx}px ${"Montserrat, Arial, sans-serif"}` && c[5] === C.PALETTE.ink)).toBe(true);
    const titleDraws = texts.filter((c) => l.title!.lines.includes(c[1]));
    expect(titleDraws.every((c) => c[4] === `600 ${l.title!.fontPx}px Montserrat, Arial, sans-serif` && c[5] === C.PALETTE.highlight)).toBe(true);
    // the rule is a filled rectangle between the name and the song
    const rule = calls.filter((c) => c[0] === "fillRect").find((c) => c[4] === l.rule!.height);
    expect(rule).toBeTruthy();
  });

  it("draws the thumbnail as the same composition scaled down, and a card without a song has no rule", () => {
    const l = C.cardLayout({ name: "Ana", measure });
    const { ctx, calls } = recorder();
    C.drawCard(ctx, l, C.THUMB_WIDTH / C.WIDTH);
    expect(calls.find((c) => c[0] === "scale")!.slice(1)).toEqual([0.3, 0.3]);
    expect(calls.filter((c) => c[0] === "fillText").map((c) => c[1])).toEqual(["URBANO GAMING", "Ana"]);
    expect(calls.filter((c) => c[0] === "fillRect")).toHaveLength(2); // the background and the glow; no rule
  });
});

describe("the two JPEG renditions", () => {
  /** A canvas whose encoder answers what the test says for each quality. */
  const fakeCanvas = (answers: (q: number, w: number, h: number) => string | null, record: Array<{ w: number; h: number; q: number }> = []) => (w: number, h: number) => {
    const { ctx } = recorder();
    return { width: w, height: h, getContext: () => ctx, toDataURL: (_t: string, q: number) => { record.push({ w, h, q }); return answers(q, w, h) as string; } };
  };
  const jpeg = (bytes: number) => `data:image/jpeg;base64,${"A".repeat(Math.ceil((bytes * 4) / 3))}`;

  it("makes a 1200 x 1600 full image and a 360 x 480 thumbnail, both JPEG, the thumbnail also as the operator's preview", () => {
    const sizes: Array<{ w: number; h: number; q: number }> = [];
    const out = C.render({ name: "Ana canta", title: "Bohemian Rhapsody", createCanvas: fakeCanvas((_q, w) => jpeg(w === 1200 ? 90000 : 12000), sizes) });
    expect([out.full.width, out.full.height, out.thumb.width, out.thumb.height]).toEqual([1200, 1600, 360, 480]);
    expect(out.full.bytes).toBeLessThanOrEqual(C.BYTE_LIMITS.full);
    expect(out.thumb.bytes).toBeLessThanOrEqual(C.BYTE_LIMITS.thumb);
    expect(out.preview.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(out.preview.endsWith(out.thumb.b64)).toBe(true);
    expect(out.layout.name.lines.join(" ")).toBe("Ana canta");
    expect(sizes.map((s) => `${s.w}x${s.h}`)).toEqual(["1200x1600", "360x480"]); // one encode each when the first quality fits
    expect(C.BYTE_LIMITS).toEqual({ full: 1_400_000, thumb: 140_000 }); // below the server's 1 500 000 and 150 000
  });

  it("tries lower qualities until the image fits, and says so when none does", () => {
    const record: Array<{ w: number; h: number; q: number }> = [];
    const out = C.render({ name: "Ana", createCanvas: fakeCanvas((q, w) => (w === 1200 ? jpeg(q > 0.8 ? 2_000_000 : 1_000_000) : jpeg(10_000)), record) });
    expect(out.full.bytes).toBeLessThanOrEqual(1_400_000);
    expect(record.filter((r) => r.w === 1200).map((r) => r.q)).toEqual([0.92, 0.85, 0.75]); // the first quality below the limit stops the search
    expect(() => C.render({ name: "Ana", createCanvas: fakeCanvas(() => jpeg(5_000_000)) })).toThrow("CARD_TOO_LARGE");
    expect(() => C.render({ name: "Ana", createCanvas: fakeCanvas((_q, w) => (w === 1200 ? jpeg(10_000) : jpeg(500_000))) })).toThrow("CARD_TOO_LARGE");
  });

  it("refuses an encoder that does not answer a JPEG (a PNG, nothing) and a canvas without a 2D context", () => {
    expect(() => C.render({ name: "Ana", createCanvas: fakeCanvas(() => "data:image/png;base64,AAAA") })).toThrow("CARD_UNSUPPORTED");
    expect(() => C.render({ name: "Ana", createCanvas: fakeCanvas(() => null) })).toThrow("CARD_UNSUPPORTED");
    expect(() => C.render({ name: "Ana", createCanvas: () => ({ width: 1, height: 1, getContext: () => null, toDataURL: () => "" }) })).toThrow("CARD_UNSUPPORTED");
    expect(() => C.render({ name: "A", createCanvas: fakeCanvas(() => jpeg(10)) })).toThrow("CARD_INVALID");
  });

  it("counts a base64 string's bytes exactly, padding included", () => {
    for (const [b64, bytes] of [["QUJD", 3], ["QUI=", 2], ["QQ==", 1], ["", 0]] as const) {
      expect(C.encodeJpeg({ toDataURL: () => `data:image/jpeg;base64,${b64}` }, 10).bytes, b64).toBe(bytes);
    }
    expect(() => C.encodeJpeg({ toDataURL: () => `data:image/jpeg;base64,${"A".repeat(40)}` }, 10)).toThrow("CARD_TOO_LARGE");
  });
});

describe("what the module can never do", () => {
  it("makes no request, reads no storage and keeps nothing: it is drawing and arithmetic", () => {
    expect(SOURCE).not.toMatch(/fetch\s*\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie|navigator\.|indexedDB|new Image\b|createElement|window\./);
    expect(SOURCE).toMatch(/Object\.freeze\(\{ WIDTH, HEIGHT/);
  });
});

describe("the fonts the card asks the browser for", () => {
  it("are exactly the faces the layout draws with — Montserrat 800 (the brand and the name) and 600 (the song) — and nothing else", () => {
    const layout = C.cardLayout({ name: "Ana", title: "Una canción", measure });
    const used = [...new Set([layout.brand.weight, layout.name.weight, layout.title!.weight])].sort();
    const asked = C.FONT_FACES.map((face) => Number(/^(\d{3}) \d+px Montserrat$/.exec(face)?.[1])).sort();
    expect(asked).toEqual(used);
    expect(asked).toEqual([600, 800]);
    expect(Object.isFrozen(C.FONT_FACES)).toBe(true);
    // the stack the card draws with starts with the same family
    expect(C.FONT_STACK).toMatch(/^Montserrat,/);
  });
});
