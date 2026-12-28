import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The pictures of the Home's experience panels.
 *
 * What this pins: (1) the five photographs (Halloween on the featured card, then Voting, Score, Trivia and Poker in the panels) are the only pictures, small local
 * WebP derivatives of the reviewed artwork, each pinned by hash and weight, and none is a drawing made in code; (2) the page references exactly these five files,
 * each once, and nothing else (no remote image, no preload, no stadium photograph), and loads no script it does not need.
 *
 * Update of 2026-10-31 (Founder direction: the Home shows four experiences): the Home's panels replaced the editorial cards this file used to test
 * (the featured Score card with its list of coming matches, the Poker / Trivia / Rutas / Towers / Host / Competitions cards, the Halloween announcement).
 * The tests of THOSE cards (their availability, their wording, their CSS, their negative controls) were retired with them; they are in git history at
 * 98bb902, and the old Home is kept in archive/home.score-card-2026-10-29.html. What the cards' CSS tests protected, and still applies to the
 * panels (a dark scrim between a picture and its words, pictures shown at their own brightness, ivory words with a shadow over a picture, dark chips,
 * nothing faded, nothing that scrolls sideways), is pinned for the panels of the pages that load /experience.css in __tests__/experienceHome.test.ts; since
 * 2026-12-07 the Home carries its own styles, and its own pins (the picture under the words, the scrim, nothing dimmed) are in __tests__/homeRedesign.test.ts.
 * The assets, and their provenance, stay here.
 *
 * Update of 2026-12-14 (Founder: an AI photo for the Minigames card and a podium for Competitions): two more photographs, and the Minigames card names
 * URBANO Impostor and URBANO Pizarrazo with their own marks (/impostor-mark.svg, /pizarrazo-mark.svg), already published for the minigames room.
 *
 * Update of 2026-12-07 (Founder: the Home redesign, with the game logos they approved): besides the five photographs the Home now shows the games' own
 * marks, nine small SVG files in public/assets/games/ copied byte for byte from the approved set (Design/Logos de juegos/Aprobados) and pinned by hash
 * below, plus the Duel mark that was already published at /duel-mark.svg. The marks are logos, not pictures of anything: they sit beside names.
 *
 * Update of 2026-12-19 (Founder: link previews and a favicon before the freeze): the head of the Home now names the picture a shared link shows (og:image,
 * on gaming.urbanohn.com) and two icon links. They are metadata for apps and browser tabs, not pictures OF the page, so the scan of "which image files does
 * the page reference" below leaves exactly those three tags out (PAGE_PICTURES) and nothing else; their files, sizes and wording are pinned in
 * __tests__/sharePreview.test.ts. Any other picture added to the page still fails here.
 *
 * Limits, stated plainly: jsdom does not lay a page out or paint it. Legibility over the pictures is measured in a real browser, not here.
 */

const ROOT = process.cwd();
const INDEX_HTML = readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const I18N_SOURCE = readFileSync(path.join(ROOT, "public/urbanoI18n.js"), "utf8");
// The page without its explanatory comments: they may legitimately name the mockup or the retired Level 33 card.
const CODE = INDEX_HTML.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/^\s*\/\/.*$/gm, "");
// The head's link-preview picture and its two icon links (see the update of 2026-12-19 above) are not part of the page's pictures.
const PAGE_PICTURES = CODE.replace(/<meta property="og:image"[^>]*>/g, "").replace(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g, "");
const ASSET_DIR = path.join(ROOT, "public/assets/home");

// Provenance.
//  - Poker and Halloween: derivatives of original images generated for URBANO Gaming and archived with their prompt and hash in the
//    Founder Design Review package (Assets/Artwork, "Artwork prompts and provenance.json", status PROPOSED_EDITORIAL_ART_NOT_PRODUCT_RULES):
//    the source resized to 1280x720 and encoded as lossy WebP (quality 72). "Level 33 board.png" is deliberately NOT here.
//  - URBANO Score and URBANO Trivia (Founder, 2026-10-31): derivatives of the Founder's photographs "URBANO Score Multisport v2.png" and "URBANO Trivia Mobile v2.png",
//    made with OpenAI image generation from the v1 originals ("URBANO Score.png", "URBANO Trivia.png"); the originals, and the prompts ("Generation prompts.txt",
//    "Revision prompts v2.txt"), are kept in Product/AI Photos/2026-10-31/. Same recipe as the two above: 1280x720, lossy WebP (quality 72), simple "VP8 " container.
//    They REPLACE the two drawings made in code (a schematic pitch, a line motif), which were removed from the tree; the stadium photograph without provenance
//    stays unpublished, and this file pins that it is not in the tree.
//  - URBANO Voting (Founder, 2026-10-31): derivative of the Founder's photograph "URBANO Voting.png" (a live-music audience choosing on their phones), made with OpenAI
//    image generation; the original and its prompt ("Voting generation prompt.txt") are kept in Product/AI Photos/2026-10-31/. It is a conceptual promotional
//    photograph, NOT a screenshot of an implemented interface (the portraits on the phone are not the screen of any URBANO page). Same recipe as the others: 1280x720,
//    lossy WebP (quality 72), simple "VP8 " container. It REPLACES a drawing made in code (a podium and a ballot) that stood in for it and was removed from the tree.
//    The Halloween photograph is NOT used for Voting (it belongs to the featured card, and no picture appears twice on the Home).
//  - URBANO Minigames and URBANO Competitions (Founder, 2026-12-14): conceptual promotional photographs of fictional people, made with ElevenLabs image
//    generation (gpt-image-2.5-sunburst). The originals and their prompts are kept in Product/AI Photos/2026-12-14/. Same recipe: 1280x720, lossy WebP
//    (quality 72), simple "VP8 " container. No real sportswear brand may show in the podium kits (a first pair was rejected for that).
const ASSETS: Record<string, { sourceSha256?: string; sha256: string; maxBytes: number; width?: number; height?: number }> = {
  "halloween-community.webp": {
    sourceSha256: "19934289111eea1de6aec1c278f6b1e37220eac51b1cdad769068f6ce547630d", // "Halloween voting.png"
    sha256: "da5e0c07c070abd55abe0beb245d0d687eb41db71502dfff5da682d3effd2043",
    maxBytes: 70_000, width: 1280, height: 720,
  },
  "urbano-competitions.webp": {
    sourceSha256: "eaaa112236e6283073b1bb6fb91d190c413b6b374c156716648ef2de3ad40fb6", // "URBANO Competitions.png"
    sha256: "85709f61ad11c04eb786e91136841b0dced916ccb25d47edb14420d56d376cc1",
    maxBytes: 70_000, width: 1280, height: 720,
  },
  // URBANO Level 33 (Founder, 2026-12-13, who asked for the card and approved this picture): a board-game scene drawn by code from the game's own
  // 33-space board, not a photograph. The source is the drawing program, kept with its board data in
  // Implementation/level33_rooms_2026-12-13/ (render.js; sourceSha256 is its hash). This replaces the earlier rule that no Level 33 art may appear.
  "urbano-level33.webp": {
    sourceSha256: "01638659062e179f53725b35ef1b1496f40fc76e6c967d7acddcaf1f2e7234a2", // render.js
    sha256: "c4a58799c312531f4a3a2826db9757ce4761ebeabd2ebc41e84f4ffef24f5175",
    maxBytes: 100_000, width: 1280, height: 720,
  },
  "urbano-minigames.webp": {
    sourceSha256: "badd8dc74ad1ea0ec895e88fb1683e4a740e43ef77b19ee26062b05d0358e2f9", // "URBANO Minigames.png"
    sha256: "cacfceb5159843a7dffa05ea3b3cd2e79e2b2eed14b16a2ec4d8451de2d8b7eb",
    maxBytes: 70_000, width: 1280, height: 720,
  },
  "urbano-poker.webp": {
    sourceSha256: "1eceeddc032f0449eed0daf69ee03f1bccd0960882f6ae33cd999cfc305ed6a1", // "Poker table.png"
    sha256: "af905a88c371277ccafdf0016186cdca8223b7d478ff91fe0ba4c5f99563d892",
    maxBytes: 70_000, width: 1280, height: 720,
  },
  "urbano-score.webp": {
    sourceSha256: "2a60fcc93fcdb58deb2e77cf7310104a10bc254666ac3af174795c3ac6451fad", // "URBANO Score Multisport v2.png"
    sha256: "35fd56c117e25605ca578392881b12e86e3cc41d9d28db0f7b31448be457b3e9",
    maxBytes: 100_000, width: 1280, height: 720,
  },
  "urbano-trivia.webp": {
    sourceSha256: "fb9618a642d3d6367bc71b4ead359626356b63b17b4de7b7714372e97732e051", // "URBANO Trivia Mobile v2.png"
    sha256: "cf7c000d1908efb3ca1cbda12fd689281d275d9ee176ace7d2c4a2b284ae7d31",
    maxBytes: 70_000, width: 1280, height: 720,
  },
  "urbano-voting.webp": {
    sourceSha256: "bfa247d20cbf67273525618b75b62eb69019d8459a5432e3f24c592b694a861c", // "URBANO Voting.png"
    sha256: "497af051ff770b208424bf6618f5e7a234f1dd8849fb5ecb98cd9af177c454d9",
    maxBytes: 70_000, width: 1280, height: 720,
  },
};
// The approved game marks (Founder, 2026-12-07), byte for byte.
const GAME_MARKS: Record<string, string> = {
  "tickets.svg": "fcb840a47e6bba4af728fccd2841b4b3c06d6ce60b271c8b77a3dace14ed8126",
  "competitions.svg": "c2f214ef0789bd82c35955f502efa25a8281a069e7a6d3f0e756e4359cd89f16",
  "math-duel.svg": "69fbb7ef72eb6b97eded7bf4890f3e7506bca0edd95329f1f1b2f1ea29964f6d",
  "papelitos.svg": "687792b3c34176701458964eb5bf28510a5d86c436a52d4fe8df682da0c79c24",
  "poker.svg": "c722fac7658a7c07a82d2193a45ef22a722a8d4f2585bbd67bea45796667922a",
  "rutas.svg": "c992281a6546c1a5d6583c37a59b0173af09b7c39db78fbc9ccbc4f747e0e6a7",
  "score.svg": "1b5fd90b2f4f58647f9f9dd26979a86d48333b9a6a086e45eb97af1c3b22510c",
  "towers.svg": "a6281c0879e8778b56b8c6c6a55c2acf01d166bc3e52e8ba533085e085e2c1cb",
  "trivia.svg": "bfa7c38eabad956863ae99e6a55be6aae3f8aab9a3840244af0b147cf6bc5c8b",
  "voting.svg": "f54105ce4508a231faa91cbf69deb1a59e67d1a9070a77964fed7f95de42c2b9",
};
const PHOTOS = Object.keys(ASSETS).filter((n) => n.endsWith(".webp"));
const DRAWINGS = Object.keys(ASSETS).filter((n) => n.endsWith(".svg"));
// Raised from 300 KB on 2026-12-14 with the Minigames and Competitions photographs (two cards below the fold).
const TOTAL_PHOTO_BUDGET_BYTES = 400_000;

describe("Home art — the photographs", () => {
  it("public/assets/home holds exactly the reviewed assets: seven photographs, the Level 33 board scene and nothing else; no stadium photograph, no PNG original", () => {
    expect(readdirSync(ASSET_DIR).sort()).toEqual(Object.keys(ASSETS).sort());
    expect(readdirSync(path.join(ROOT, "public/assets")).sort()).toEqual(["badges", "brand", "clubs", "games", "home", "og"]); // official logos and game marks are separate from photographs and club crests; badges = member-badge artwork of the Rewards page (Early Member, Golazo Finca Ocho), none of it on the Home; og = the link-preview pictures (pinned by sharePreview.test.ts)
    expect(readdirSync(ASSET_DIR).join(" ")).not.toMatch(/soccer-predictions|sports|stadium/i);
    expect(PHOTOS).toEqual(["halloween-community.webp", "urbano-competitions.webp", "urbano-level33.webp", "urbano-minigames.webp", "urbano-poker.webp", "urbano-score.webp", "urbano-trivia.webp", "urbano-voting.webp"]);
  });

  it("each photograph is a real WebP of its pinned size, matches its pinned hash, and the set is light enough not to delay the entries above the fold", () => {
    let total = 0;
    for (const name of PHOTOS) {
      const info = ASSETS[name];
      const file = path.join(ASSET_DIR, name);
      const bytes = readFileSync(file);
      total += bytes.length;
      expect(bytes.subarray(0, 4).toString("ascii"), name).toBe("RIFF");
      expect(bytes.subarray(8, 12).toString("ascii"), name).toBe("WEBP");
      expect(bytes.subarray(12, 16).toString("ascii"), name).toBe("VP8 "); // lossy, no alpha, no embedded metadata chunk
      expect(bytes.readUInt16LE(26) & 0x3fff, `${name} width`).toBe(info.width);
      expect(bytes.readUInt16LE(28) & 0x3fff, `${name} height`).toBe(info.height);
      expect(statSync(file).size, `${name} weight`).toBeLessThanOrEqual(info.maxBytes);
      expect(createHash("sha256").update(bytes).digest("hex"), `${name} hash`).toBe(info.sha256);
      expect(info.sourceSha256, `${name} source`).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(total).toBeLessThanOrEqual(TOTAL_PHOTO_BUDGET_BYTES);
  });

  it("no picture of the Home is a drawing made in code any more; if one is ever added it must be a tiny, self-contained, decorative SVG: no script, no external reference, no text, no embedded image, hidden from assistive technology", () => {
    expect(DRAWINGS).toEqual([]);
    expect(readdirSync(ASSET_DIR).filter((n) => /\.svg$/i.test(n))).toEqual([]);
    for (const name of DRAWINGS) {
      const file = path.join(ASSET_DIR, name);
      const svg = readFileSync(file, "utf8");
      expect(createHash("sha256").update(readFileSync(file)).digest("hex"), name).toBe(ASSETS[name].sha256);
      expect(statSync(file).size, name).toBeLessThanOrEqual(ASSETS[name].maxBytes);
      expect(svg, name).not.toMatch(/<script|<foreignObject|<text|<image|<use|<style|xlink:href|href=|data:|javascript:|onload=|onclick=|@import|url\(\s*["']?https?:/i);
      expect(svg, name).toContain('aria-hidden="true"');
      expect(svg.match(/^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/), name).not.toBeNull();
    }
  });

  it("the stadium photograph without provenance is not published: not in the folder, not referenced by the page, the language module or any test fixture", () => {
    expect(readdirSync(ASSET_DIR)).not.toContain("urbano-score-stadium.webp");
    // The WORD may appear as text; what must not appear is any reference to a stadium image: no asset path, no image file, no background.
    const IMAGE_OF_A_STADIUM = /urbano-score-stadium|stadium[\w-]*\.(webp|jpe?g|png|avif|gif)|url\([^)]*stadium/i;
    expect(INDEX_HTML).not.toMatch(IMAGE_OF_A_STADIUM);
    expect(I18N_SOURCE).not.toMatch(IMAGE_OF_A_STADIUM);
    for (const file of ["public/profile.html", "public/soccer-predictions.html"]) expect(readFileSync(path.join(ROOT, file), "utf8"), file).not.toMatch(IMAGE_OF_A_STADIUM);
  });

  it("the game marks are exactly the nine approved files, byte for byte, small and self-contained: no script, no embedded or external picture, no text element, and every reference stays inside its own file", () => {
    const dir = path.join(ROOT, "public/assets/games");
    expect(readdirSync(dir).sort()).toEqual(Object.keys(GAME_MARKS).sort());
    let total = 0;
    for (const [name, hash] of Object.entries(GAME_MARKS)) {
      const bytes = readFileSync(path.join(dir, name));
      const svg = bytes.toString("utf8");
      total += bytes.length;
      expect(createHash("sha256").update(bytes).digest("hex"), name).toBe(hash);
      expect(bytes.length, name).toBeLessThanOrEqual(12_000);
      expect(svg.match(/^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/), name).not.toBeNull();
      expect(svg, name).not.toMatch(/<script|<foreignObject|<text|<image|xlink:href|data:|javascript:|\son[a-z]+=|@import/i);
      for (const reference of svg.match(/href="[^"]*"|url\([^)]*\)/g) ?? []) expect(reference, name).toMatch(/^(href="#|url\(#)/);
    }
    expect(total).toBeLessThanOrEqual(40_000);
  });

  it("the page references exactly these eight, each once, and nothing else besides the brand and the game marks: no other image file, no remote image, no preload", () => {
    // (the explanatory comments may name a file; what is referenced is what the code references)
    for (const name of Object.keys(ASSETS)) expect(CODE.split(`/assets/home/${name}`).length - 1, name).toBe(1);
    expect(CODE.match(/\/assets\/home\/[^"')\s]+\.(?:webp|svg)/g)!.sort()).toEqual(Object.keys(ASSETS).map((n) => `/assets/home/${n}`).sort());
    expect(CODE.match(/\/assets\/home\/[^"')\s]+\.(?!webp|svg)\w+/g) ?? []).toEqual([]);
    const imageRefs = PAGE_PICTURES.match(/[\w/.-]+\.(png|jpe?g|gif|svg|webp|avif)\b/gi) ?? [];
    // the brand appears twice (header and the menu that replaces it on a phone); each game mark once (Sumazo twice: with the group and alone); the Duel, Impostor, Pizarrazo, Confesiones, Pura Paja and Sumazo marks are the ones already published
    expect(imageRefs.filter((r) => !r.startsWith("/assets/home/")).sort()).toEqual([
      "/assets/brand/tecnomovi.svg", "/assets/brand/urbano-horizontal.png", "/assets/brand/urbano-horizontal.png",
      ...Object.keys(GAME_MARKS).map((n) => `/assets/games/${n}`), "/assets/games/tickets.svg", "/duel-mark.svg", "/impostor-mark.svg", "/pizarrazo-mark.svg", "/confesiones-mark.svg", "/purapaja-mark.svg", "/sumazo-mark.svg", "/duel-mark.svg", "/radar-mark.svg", "/tictactoe-mark.svg", "/cuatro-mark.svg", "/ajedrez-mark.svg", "/cruza-mark.svg", "/palabra-mark.svg", "/sudoku-mark.svg",
    ].sort());
    expect(INDEX_HTML).not.toMatch(/(?:src|href)=["']https?:[^"']*\.(png|jpe?g|gif|svg|webp|avif)/i);
    expect(INDEX_HTML).not.toMatch(/url\(\s*["']?https?:/i);
    expect(INDEX_HTML).not.toMatch(/rel=["']preload["']/i);
  });

  it("brings nothing from the prototype and no external script besides language, crests, shared sign-in and the two one-question readers of the Competitions doors; the retired promotion no longer reads featured contests", () => {
    expect(Array.from(INDEX_HTML.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)).map((m) => m[1].split("?")[0])).toEqual(["/urbanoI18n.js", "/urbanoClubCrests.js", "/urbanoAuth.js", "/hostAvailability.js", "/organizerAccess.js", "/siteShell.js", "/urbanoMenu.js"]);
    // The variables of the shared glow (/glow.css) are the one "ug-" name the page may use.
    expect(CODE.replace(/var\(--ug-glow-[a-z]+\)/g, "").replace(/\bug-(?:site|glow-[a-z]+)\b/g, "")).not.toMatch(/\bug-[a-z-]+|data-jump|data-view|data-panel|Founder Design Review|DESIGN PROTOTYPE|Illustrative data|ACRE8M|Community Cup|Community Soccer/);
  });
});
