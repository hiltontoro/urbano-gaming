#!/usr/bin/env node
/**
 * Builds the link-preview pictures and the browser icons of URBANO Gaming.
 *
 * Nothing here is new artwork. Every picture is made from files that are already in the repository and already approved:
 *   - the photographs of the Home cards (public/assets/home/*.webp), cropped to the 1.91:1 shape that WhatsApp, Instagram, iMessage and X show;
 *   - the URBANO logo (public/assets/brand/urbano-horizontal.png) and the URBANO mark (public/urbano-mark.svg).
 * The pictures are JPEG (WhatsApp and some other apps do not read WebP) and stay under 300 KB, the weight WhatsApp asks for.
 *
 * Run it only when one of those sources changes:  node scripts/buildSharePreviewAssets.cjs
 * __tests__/sharePreview.test.ts checks the result (sizes, weight, that every page points at a real picture); it does not run this script.
 *
 * Output:
 *   public/assets/og/<key>.jpg         1200x630 link previews
 *   public/favicon.ico                 16, 32 and 48 px (PNG-compressed entries)
 *   public/apple-touch-icon.png        180x180, for "Add to Home Screen" on iPhone
 */
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const ART = path.join(PUBLIC, "assets", "home");
const LOGO = path.join(PUBLIC, "assets", "brand", "urbano-horizontal.png");
const MARK = path.join(PUBLIC, "urbano-mark.svg");
const OUT = path.join(PUBLIC, "assets", "og");

const WIDTH = 1200;
const HEIGHT = 630;
const INK = "#0a0a0a";

// key -> the Home photograph it is cut from. "lead" puts a large logo on the left (the picture of the Home and of the join page);
// the others carry a small logo at the bottom left, because the page title already says which game it is.
const CARDS = [
  { key: "urbano-gaming", art: "urbano-trivia.webp", lead: true },
  { key: "urbano-score", art: "urbano-score.webp" },
  { key: "urbano-trivia", art: "urbano-trivia.webp" },
  { key: "urbano-voting", art: "urbano-voting.webp" },
  { key: "urbano-poker", art: "urbano-poker.webp" },
  { key: "urbano-competitions", art: "urbano-competitions.webp" },
  { key: "urbano-level33", art: "urbano-level33.webp" },
  { key: "urbano-minigames", art: "urbano-minigames.webp" },
];

const scrim = (lead) =>
  Buffer.from(
    lead
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">` +
        `<stop offset="0" stop-color="${INK}" stop-opacity="0.92"/><stop offset="0.5" stop-color="${INK}" stop-opacity="0.62"/>` +
        `<stop offset="1" stop-color="${INK}" stop-opacity="0.08"/></linearGradient></defs><rect width="${WIDTH}" height="${HEIGHT}" fill="url(#g)"/></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0.52" stop-color="${INK}" stop-opacity="0"/><stop offset="1" stop-color="${INK}" stop-opacity="0.86"/></linearGradient></defs>` +
        `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#g)"/></svg>`
  );

async function buildPreview({ key, art, lead }) {
  const logoWidth = lead ? 560 : 300;
  const logo = await sharp(LOGO).resize({ width: logoWidth }).png().toBuffer();
  const logoHeight = (await sharp(logo).metadata()).height;
  const left = lead ? 72 : 48;
  const top = lead ? Math.round((HEIGHT - logoHeight) / 2) : HEIGHT - 44 - logoHeight;
  const file = path.join(OUT, `${key}.jpg`);
  await sharp(path.join(ART, art))
    .resize(WIDTH, HEIGHT, { fit: "cover", position: "centre" })
    .composite([
      { input: scrim(lead), left: 0, top: 0 },
      { input: logo, left, top },
    ])
    .jpeg({ quality: 82, progressive: true, mozjpeg: true })
    .toFile(file);
  return { file, bytes: fs.statSync(file).size };
}

// The mark drawn on a black square: the SVG has its own black background, so it is trimmed to the mark itself and placed on a clean canvas.
async function iconPng(size, padRatio) {
  const raw = await sharp(MARK, { density: 1200 }).png().toBuffer();
  const tight = await sharp(raw).trim({ background: "#000000", threshold: 24 }).png().toBuffer();
  const inner = Math.round(size * (1 - 2 * padRatio));
  const mark = await sharp(tight).resize({ width: inner, height: inner, fit: "inside" }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: "#000000" } })
    .composite([{ input: mark, gravity: "centre" }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

// An .ico file is a small header plus one directory entry per size; each entry may hold a PNG, which every current browser reads.
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const directory = Buffer.alloc(16 * images.length);
  let offset = header.length + directory.length;
  images.forEach(({ size, png }, i) => {
    const at = i * 16;
    directory.writeUInt8(size >= 256 ? 0 : size, at); // width
    directory.writeUInt8(size >= 256 ? 0 : size, at + 1); // height
    directory.writeUInt8(0, at + 2); // colours in the palette (none)
    directory.writeUInt8(0, at + 3); // reserved
    directory.writeUInt16LE(1, at + 4); // colour planes
    directory.writeUInt16LE(32, at + 6); // bits per pixel
    directory.writeUInt32LE(png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, directory, ...images.map((i) => i.png)]);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const card of CARDS) {
    const { file, bytes } = await buildPreview(card);
    console.log(`${path.relative(ROOT, file)}  ${(bytes / 1024).toFixed(0)} KB`);
  }
  const sizes = [
    { size: 16, pad: 0.06 },
    { size: 32, pad: 0.08 },
    { size: 48, pad: 0.1 },
  ];
  const images = [];
  for (const { size, pad } of sizes) images.push({ size, png: await iconPng(size, pad) });
  fs.writeFileSync(path.join(PUBLIC, "favicon.ico"), ico(images));
  console.log(`public/favicon.ico  ${sizes.map((s) => s.size).join("/")} px`);
  fs.writeFileSync(path.join(PUBLIC, "apple-touch-icon.png"), await iconPng(180, 0.2));
  console.log("public/apple-touch-icon.png  180 px");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
