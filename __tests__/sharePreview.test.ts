import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import * as jsdomModule from "jsdom";
import sharp from "sharp";

/**
 * Link previews, browser icons and the Spanish "not found" page.
 *
 * What this pins, on the files as shipped:
 *  1. Every page a person can open from a shared link (the Home, the games, the room-join page) carries a complete Open Graph preview: one of each
 *     tag, the Home card's own words, a picture on the official address (gaming.urbanohn.com, never the Vercel one), a description for search
 *     engines, and the two icon links.
 *  2. The pictures are real, in the shape the apps ask for: JPEG, 1200x630, under the 300 KB WhatsApp asks for; no picture is unused and none is missing.
 *  3. favicon.ico holds 16, 32 and 48 px PNG entries and apple-touch-icon.png is 180x180.
 *  4. The set of pages with a preview is exactly the list below. Staff, administration, big-screen, venue-station and historical pages never get one, and a
 *     page added later gets one only by being added to the list on purpose.
 *  5. The address that does not exist answers in Spanish (app/layout.tsx, app/not-found.tsx) without turning "/" into a React page.
 *
 * Two choices worth knowing. There is no og:url on purpose: room links carry the room in the address (sala.html?sala=, level33.html?sala=,
 * participant.html?code=), and a canonical address without it would invite an app to send people to the bare page. The pictures are made from the Home
 * photographs and the URBANO logo by scripts/buildSharePreviewAssets.cjs; this file checks the result and does not run the script.
 *
 * Limits, stated plainly: nothing here fetches the live site or asks WhatsApp, Instagram or Facebook what they show. Their crawlers, and how long
 * they keep an old preview, are checked by hand after publishing (a link already shared before this change may keep its old preview for a while).
 * The Spanish page is checked here as source text and, separately, by building the app and asking it for an address that does not exist.
 */

const ROOT = process.cwd();
const PUBLIC = path.join(ROOT, "public");
const OG_DIR = path.join(PUBLIC, "assets", "og");
const HOST = "https://gaming.urbanohn.com";
// jsdom is CommonJS: depending on the loader its classes are named exports or members of the default export.
const JSDOM: typeof jsdomModule.JSDOM = (jsdomModule as any).JSDOM ?? (jsdomModule as any).default.JSDOM;

const WITH_PREVIEW = [
  "index", "score", "soccer-predictions", "trivia", "voting", "poker", "competitions", "level33", "level33-info",
  "sala", "towers", "rutas", "race", "participant", "palabra", "sumazo", "sudoku",
] as const;

// Pages that must stay without a preview of their own: staff and administration, the big screen, the station of the venue, the operator and display of
// a contest, sign-in helpers, the playtests, and the historical Halloween page (history is kept, not promoted).
const NEVER_A_PREVIEW = [
  "admin", "competitions-admin", "competitions-override", "host-applications-admin", "predictions-admin", "canje-admin", "canje-the-pub",
  "pantalla", "community-voting-round", "community-voting-round-display", "community-voting-round-operator", "halloween-2026",
  "password", "verificar-correo", "host", "poker-host", "poker-table", "trivia-organizar", "trivia-playtest", "quiz-playtest",
];

const page = (name: string) => readFileSync(path.join(PUBLIC, `${name}.html`), "utf8");
const documentOf = (name: string) => new JSDOM(page(name)).window.document;
const content = (doc: Document, selector: string) => Array.from(doc.querySelectorAll(selector)).map((el) => el.getAttribute("content") ?? "");
const allPages = () => readdirSync(PUBLIC).filter((f) => f.endsWith(".html")).map((f) => f.replace(/\.html$/, "")).sort();

const REQUIRED_PROPERTIES = [
  "og:type", "og:site_name", "og:locale", "og:title", "og:description",
  "og:image", "og:image:type", "og:image:width", "og:image:height", "og:image:alt",
];

describe("every page opened from a shared link carries a complete preview", () => {
  for (const name of WITH_PREVIEW) {
    it(`${name}.html: one of each Open Graph tag, the official address, a real picture, a description, the icons`, () => {
      const doc = documentOf(name);
      for (const property of REQUIRED_PROPERTIES) {
        expect(content(doc, `meta[property="${property}"]`), `${name}: ${property}`).toHaveLength(1);
      }
      const [type] = content(doc, 'meta[property="og:type"]');
      const [site] = content(doc, 'meta[property="og:site_name"]');
      const [title] = content(doc, 'meta[property="og:title"]');
      const [description] = content(doc, 'meta[property="og:description"]');
      const [image] = content(doc, 'meta[property="og:image"]');
      const [alt] = content(doc, 'meta[property="og:image:alt"]');
      expect(type).toBe("website");
      expect(site).toBe("URBANO Gaming");
      expect(title.length, `${name}: title`).toBeGreaterThanOrEqual(3);
      expect(title.length, `${name}: title`).toBeLessThanOrEqual(60);
      expect(description.length, `${name}: description`).toBeGreaterThanOrEqual(30);
      expect(description.length, `${name}: description`).toBeLessThanOrEqual(200);
      expect(alt.length, `${name}: alt`).toBeGreaterThanOrEqual(20);
      expect(image).toMatch(new RegExp(`^${HOST.replace(/\./g, "\\.")}/assets/og/[a-z0-9-]+\\.jpg$`));
      expect(existsSync(path.join(PUBLIC, image.slice(HOST.length))), `${name}: ${image}`).toBe(true);
      expect(content(doc, 'meta[property="og:image:type"]')).toEqual(["image/jpeg"]);
      expect(content(doc, 'meta[property="og:image:width"]')).toEqual(["1200"]);
      expect(content(doc, 'meta[property="og:image:height"]')).toEqual(["630"]);
      expect(content(doc, 'meta[name="twitter:card"]'), `${name}: twitter:card`).toEqual(["summary_large_image"]);

      // search engines read the plain description; it exists once and says something
      const plain = content(doc, 'meta[name="description"]');
      expect(plain, `${name}: meta description`).toHaveLength(1);
      expect(plain[0].length).toBeGreaterThanOrEqual(30);

      // the icons
      expect(Array.from(doc.querySelectorAll('link[rel="icon"]')).map((l) => l.getAttribute("href")), `${name}: icon`).toEqual(["/favicon.ico"]);
      expect(Array.from(doc.querySelectorAll('link[rel="apple-touch-icon"]')).map((l) => l.getAttribute("href")), `${name}: apple-touch-icon`).toEqual(["/apple-touch-icon.png"]);

      // never the Vercel address, never a local one, and no canonical address (see the header of this file)
      const head = page(name).split("</head>")[0];
      expect(head, `${name}: head`).not.toMatch(/vercel\.app|localhost|127\.0\.0\.1/i);
      expect(content(doc, 'meta[property="og:url"]'), `${name}: og:url`).toEqual([]);
    });
  }

  it("the Home's own words are the words of its preview, and the room-join page says what it is for", () => {
    const home = documentOf("index");
    expect(content(home, 'meta[property="og:title"]')).toEqual(["URBANO Gaming"]);
    expect(content(home, 'meta[property="og:description"]')[0]).toMatch(/^Jugá, predecí y competí con tu comunidad/);
    const join = documentOf("participant");
    expect(content(join, 'meta[property="og:title"]')).toEqual(["Unite a la partida"]);
    expect(content(join, 'meta[property="og:description"]')[0]).toMatch(/código/);
  });
});

describe("the preview pictures", () => {
  const referenced = () => new Set(WITH_PREVIEW.map((name) => path.basename(content(documentOf(name), 'meta[property="og:image"]')[0])));

  it("public/assets/og holds exactly the pictures the pages point at: none unused, none missing", () => {
    const files = readdirSync(OG_DIR).sort();
    expect(files).toEqual([...referenced()].sort());
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it("each one is a JPEG of 1200x630 and under 300 KB", async () => {
    for (const file of readdirSync(OG_DIR)) {
      const full = path.join(OG_DIR, file);
      const meta = await sharp(full).metadata();
      expect(meta.format, file).toBe("jpeg");
      expect([meta.width, meta.height], file).toEqual([1200, 630]);
      expect(statSync(full).size, file).toBeLessThan(300 * 1024);
    }
  });

  it("the Home and the room-join page share the logo picture; each game has its own", () => {
    const imageOf = (name: string) => path.basename(content(documentOf(name), 'meta[property="og:image"]')[0]);
    expect(imageOf("index")).toBe("urbano-gaming.jpg");
    expect(imageOf("participant")).toBe("urbano-gaming.jpg");
    const games = ["score", "trivia", "voting", "poker", "competitions", "level33"].map(imageOf);
    expect(new Set(games).size).toBe(games.length);
    expect(imageOf("soccer-predictions")).toBe(imageOf("score"));
    for (const minigame of ["sala", "towers", "rutas", "race", "palabra", "sumazo", "sudoku"]) expect(imageOf(minigame)).toBe("urbano-minigames.jpg");
  });
});

describe("the browser icons", () => {
  const PNG_SIGNATURE = "89504e470d0a1a0a";

  it("favicon.ico holds PNG entries of 16, 32 and 48 px", () => {
    const ico = readFileSync(path.join(PUBLIC, "favicon.ico"));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]); // reserved, type icon
    const count = ico.readUInt16LE(4);
    const sizes: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const entry = 6 + i * 16;
      const length = ico.readUInt32LE(entry + 8);
      const offset = ico.readUInt32LE(entry + 12);
      const png = ico.subarray(offset, offset + length);
      expect(png.subarray(0, 8).toString("hex"), `entry ${i}`).toBe(PNG_SIGNATURE);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], `entry ${i} real size`).toEqual([ico[entry], ico[entry + 1]]);
      sizes.push(ico[entry]);
    }
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 32, 48]);
  });

  it("apple-touch-icon.png is a 180x180 PNG", async () => {
    const meta = await sharp(path.join(PUBLIC, "apple-touch-icon.png")).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", 180, 180]);
  });
});

describe("which pages have a preview", () => {
  it("exactly the listed pages carry an og:image: a page that is not on the list has none", () => {
    const withImage = allPages().filter((name) => /property="og:image"/.test(page(name).split("</head>")[0]));
    expect(withImage).toEqual([...WITH_PREVIEW].sort());
  });

  it("staff, administration, big-screen, venue-station, contest-operator and historical pages carry no preview and no promotion picture", () => {
    for (const name of NEVER_A_PREVIEW) {
      expect(existsSync(path.join(PUBLIC, `${name}.html`)), `${name}.html exists`).toBe(true);
      const head = page(name).split("</head>")[0];
      expect(head, name).not.toMatch(/property="og:/);
      expect(head, name).not.toMatch(/assets\/og\//);
    }
  });
});

describe("the address that does not exist answers in Spanish", () => {
  const layout = readFileSync(path.join(ROOT, "app", "layout.tsx"), "utf8");
  const notFound = readFileSync(path.join(ROOT, "app", "not-found.tsx"), "utf8");

  it("the root layout is Spanish, dark, and kept out of search results", () => {
    expect(layout).toMatch(/<html lang="es">/);
    expect(layout).toMatch(/title:\s*"Página no encontrada — URBANO Gaming"/);
    expect(layout).toMatch(/robots:\s*\{\s*index:\s*false/);
    expect(layout).toMatch(/colorScheme:\s*"dark"/);
  });

  it("the page says what happened and offers the way home, with none of Next's English and no address of its own", () => {
    expect(notFound).toContain("Esta página no existe");
    expect(notFound).toContain("El enlace puede estar mal escrito o la página ya no está disponible.");
    expect(notFound).toMatch(/<a className="nf-btn" href="\/">\s*Volver al inicio\s*<\/a>/);
    // The comments may quote Next's English default to explain why these files exist; only the code is checked.
    const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const source of [layout, notFound]) {
      expect(withoutComments(source)).not.toMatch(/could not be found|vercel\.app|localhost/i);
    }
    // the style is a constant; nothing from the request reaches the page
    expect(notFound).not.toMatch(/headers\(|cookies\(|searchParams|params\b|usePathname|useSearchParams/);
  });

  it('"/" stays the route handler that serves public/index.html: no React page takes its place', () => {
    expect(existsSync(path.join(ROOT, "app", "route.ts"))).toBe(true);
    for (const forbidden of ["page.tsx", "page.ts", "page.jsx", "page.js"]) {
      expect(existsSync(path.join(ROOT, "app", forbidden)), forbidden).toBe(false);
    }
  });
});
