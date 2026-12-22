import { isImageName } from "../../lib/duel/images";

/**
 * What a file meant for public/duel/img/ must not carry: nothing that could tell a player what it shows.
 * Its name is opaque, and inside there is no title, description, text, comment, metadata or readable id.
 * It also asks nothing of anywhere else and runs nothing.
 */
export function imageFileProblems(name: string, bytes: Buffer): string[] {
  if (!isImageName(name)) return ["the name is not opaque"];
  if (name.endsWith(".svg")) return svgProblems(bytes.toString("utf8"));
  if (name.endsWith(".png")) return pngProblems(bytes);
  return webpProblems(bytes);
}

function svgProblems(source: string): string[] {
  const problems: string[] = [];
  const text = source.replace(/^﻿?\s*<\?xml[^>]*\?>/, "");
  if (!/<svg[\s>]/.test(text)) problems.push("not an SVG");
  if (text.includes("<!") || text.includes("<?")) problems.push("a comment, a declaration or an instruction");
  const element = /<\s*(?:[\w-]+:)?(title|desc|metadata|text|tspan|textPath|script|style|foreignObject|image|a)[\s/>]/i.exec(text);
  if (element) problems.push(`a <${element[1]}> element`);
  const attribute = /[\s"'/](data-[\w.-]*|aria-[\w-]*|on[a-z]+|inkscape:[\w-]+|sodipodi:[\w-]+)\s*=/i.exec(text);
  if (attribute) problems.push(`the attribute ${attribute[1]}`);
  for (const [, , id] of text.matchAll(/\s(?:xml:)?id\s*=\s*(["'])(.*?)\1/g)) {
    if (!/^[a-z][0-9]{0,3}$/.test(id)) problems.push("an id that is more than a letter and a number");
  }
  for (const [, , target] of text.matchAll(/href\s*=\s*(["'])(.*?)\1/g)) {
    if (!target.startsWith("#")) problems.push("a link outside the file");
  }
  return problems;
}

function pngProblems(bytes: Buffer): string[] {
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return ["not a PNG"];
  const problems: string[] = [];
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const chunk = bytes.toString("latin1", at + 4, at + 8);
    if (["tEXt", "iTXt", "zTXt", "eXIf"].includes(chunk)) problems.push(`a ${chunk} chunk (metadata)`);
  }
  return problems;
}

function webpProblems(bytes: Buffer): string[] {
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return ["not a WebP"];
  const problems: string[] = [];
  for (let at = 12; at + 8 <= bytes.length; at += 8 + bytes.readUInt32LE(at + 4) + (bytes.readUInt32LE(at + 4) % 2)) {
    const chunk = bytes.toString("latin1", at, at + 4);
    if (chunk === "EXIF" || chunk === "XMP ") problems.push(`a ${chunk.trim()} chunk (metadata)`);
  }
  return problems;
}
