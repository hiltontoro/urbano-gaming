import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { IMAGE_NAME_PATTERN, isImageName } from "../lib/duel/images";
import { imageFileProblems } from "./helpers/duelImageFiles";

/**
 * The pictures of the duel's questions: the name's shape is written three times (lib/duel/images.ts, the
 * page and the migration), and the files served from public/duel/img/ must not give any answer away.
 */

const read = (relative: string) => readFileSync(resolve(__dirname, "..", relative), "utf8");
const OPAQUE = ["a1b2c3d4.svg", "0f9e8d7c6b5a.png", "figura0001.webp", "12345678.svg", `${"a1".repeat(32)}.svg`];
const READABLE_OR_UNSAFE = [
  "hn.svg", "toyota.svg", "honduras.svg", "abcdefgh.svg", "a1b2.svg", `${"a1".repeat(33)}.svg`, "A1B2C3D4.svg",
  "a1b2c3d4.SVG", "a1b2-c3d4.svg", "a1b2_c3d4.svg", "a1b2c3d4.jpg", "a1b2c3d4", "a1b2c3d4.svg.exe", "../a1b2c3d4.svg",
  "img/a1b2c3d4.svg", "/duel/img/a1b2c3d4.svg", "https://example.test/a1b2c3d4.svg", "a1b2c3d4.svg?x=1",
  "a1b2c3d4.svg#x", "a1b2c3d4.svg\n", " a1b2c3d4.svg", "%2e%2e%2fa1b2.svg", "",
];

describe("the shape of a picture's file name", () => {
  const page = /var IMAGE_NAME = \/(.+)\/;\n/.exec(read("public/duelo.js"))![1];
  const migration = read("supabase/migrations/20261211120000_duel_rooms_without_host.sql");
  const inSql = [...migration.matchAll(/image ~ '([^']+)' and image ~ '([^']+)'/g)];
  const copies: Array<[string, (name: string) => boolean]> = [
    ["lib/duel/images.ts", isImageName],
    ["public/duelo.js", (name) => new RegExp(page).test(name)],
    ...inSql.map(([, shape, digit], i): [string, (name: string) => boolean] => [
      `the migration, constraint ${i + 1}`,
      (name) => new RegExp(shape).test(name) && new RegExp(digit).test(name),
    ]),
  ];

  it("is written in the page exactly as in the server, and twice in the migration", () => {
    expect(page).toBe(IMAGE_NAME_PATTERN.source.split("\\/").join("/"));
    expect(inSql).toHaveLength(2);
  });

  it.each(copies)("takes only opaque names, in %s", (_, accepts) => {
    for (const name of OPAQUE) expect(accepts(name), name).toBe(true);
    for (const name of READABLE_OR_UNSAFE) expect(accepts(name), JSON.stringify(name)).toBe(false);
  });
});

describe("the files served from public/duel/img", () => {
  const folder = resolve(__dirname, "../public/duel/img");

  it("carry nothing that says what they show", () => {
    const files = existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String) : [];
    const problems = files.flatMap((file) => {
      const path = join(folder, file);
      if (statSync(path).isDirectory()) return [`${file}: a folder, but a question names a file only`];
      return imageFileProblems(file, readFileSync(path)).map((problem) => `${file}: ${problem}`);
    });
    expect(problems).toEqual([]);
  });

  const svg = (inside: string, open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 2">') =>
    Buffer.from(`${open}${inside}</svg>`);
  const shapes = '<defs><rect id="a1" width="1" height="1"/></defs><rect width="3" height="2" fill="#000"/><use href="#a1"/>';

  it("may be a drawing of plain shapes", () => {
    expect(imageFileProblems("a1b2c3d4.svg", svg(shapes))).toEqual([]);
    expect(imageFileProblems("a1b2c3d4.svg", Buffer.concat([Buffer.from('<?xml version="1.0"?>\n'), svg(shapes)]))).toEqual([]);
  });

  it.each([
    ["a title", svg("<title>Nombre</title>")],
    ["a description", svg("<desc>Nombre</desc>")],
    ["metadata", svg("<metadata>Nombre</metadata>")],
    ["written words", svg("<text>Nombre</text>")],
    ["a comment", svg("<!-- Nombre -->")],
    ["a readable id", svg('<rect id="flag-nombre"/>')],
    ["a readable id on the drawing itself", svg("", '<svg id="hn" viewBox="0 0 3 2">')],
    ["a label", svg("", '<svg aria-label="Nombre" viewBox="0 0 3 2">')],
    ["a data attribute", svg('<rect data-name="Nombre"/>')],
    ["an editor's file name", svg("", '<svg sodipodi:docname="nombre.svg" viewBox="0 0 3 2">')],
    ["a script", svg("<script>1</script>")],
    ["a handler", svg('<rect onload="1"/>')],
    ["a link outside", svg('<use href="https://example.test/a.svg#a"/>')],
    ["something else entirely", Buffer.from("<html></html>")],
  ])("is refused with %s", (_, bytes) => {
    expect(imageFileProblems("a1b2c3d4.svg", bytes)).not.toEqual([]);
  });

  it("is refused under a readable name, whatever it holds", () => {
    expect(imageFileProblems("nombre.svg", svg(shapes))).toEqual(["the name is not opaque"]);
  });

  it("is refused as a PNG or a WebP that carries metadata", () => {
    const chunk = (type: string, data = "x") => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return Buffer.concat([length, Buffer.from(type + data), Buffer.alloc(4)]);
    };
    const png = (...chunks: Buffer[]) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...chunks]);
    expect(imageFileProblems("a1b2c3d4.png", png(chunk("IHDR"), chunk("IDAT"), chunk("IEND", "")))).toEqual([]);
    expect(imageFileProblems("a1b2c3d4.png", png(chunk("IHDR"), chunk("tEXt"), chunk("IEND", "")))).toHaveLength(1);

    const part = (type: string) => Buffer.concat([Buffer.from(type), Buffer.from([2, 0, 0, 0]), Buffer.from("ab")]);
    const webp = (...parts: Buffer[]) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP"), ...parts]);
    expect(imageFileProblems("a1b2c3d4.webp", webp(part("VP8 ")))).toEqual([]);
    expect(imageFileProblems("a1b2c3d4.webp", webp(part("VP8 "), part("XMP ")))).toHaveLength(1);
    expect(imageFileProblems("a1b2c3d4.webp", Buffer.from("not a picture"))).toEqual(["not a WebP"]);
  });
});
