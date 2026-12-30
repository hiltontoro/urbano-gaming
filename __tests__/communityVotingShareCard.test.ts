import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

interface ShareCard {
  WIDTH: number;
  HEIGHT: number;
  COPY: Record<string, string>;
  HISTORICAL_COPY: { eyebrow: string; event: string; partner: boolean };
  LAYOUT: {
    photo: { x: number; y: number; width: number; height: number; fit: string };
    code: { x: number; y: number; width: number; height: number };
  };
  safeCode(raw: unknown): string;
  approvedPhotoUrl(raw: unknown, location: { origin: string }): string;
  filename(kind: "photo" | "card" | "story", code: string, contentType?: string): string;
}

function load(): ShareCard {
  const source = readFileSync("public/communityVotingShareCard.js", "utf8");
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${source}\nreturn CommunityVotingShareCard;`)() as ShareCard;
}

const S = load();
const ORIGIN = { origin: "https://gaming.urbanohn.com" };
const PHOTO = "/api/gaming/community-voting/rounds/00000000-0000-4000-8000-000000000001/photos/4821?v=full";

describe("participant share assets", () => {
  it("pins the Instagram story dimensions and the approved participant-first copy", () => {
    expect([S.WIDTH, S.HEIGHT]).toEqual([1080, 1920]);
    expect(S.COPY).toMatchObject({
      title: "ENTRÁ Y VOTÁ POR MÍ",
      instruction: "Buscá mi código en URBANO Gaming",
      cta: "ENTRÁ A URBANO GAMING",
      url: "gaming.urbanohn.com",
    });
  });

  it("is neutral by default: «CONCURSO», no event line; the finished costume night's words exist only as an explicit, frozen copy", () => {
    expect(S.COPY.eyebrow).toBe("CONCURSO");
    expect(S.COPY.event).toBe("");
    expect(Object.values(S.COPY).join("|")).not.toMatch(/THE PUB|ÚLTIMA NOCHE|DISFRACES|HALLOWEEN/i);
    expect(S.HISTORICAL_COPY).toEqual({ eyebrow: "CONCURSO DE DISFRACES", event: "LA ÚLTIMA NOCHE · THE PUB", partner: true });
    expect(Object.isFrozen(S.HISTORICAL_COPY)).toBe(true);
    expect(Object.isFrozen(S.COPY)).toBe(true);
  });

  it("preserves the full costume in a large portrait card with the code directly below", () => {
    expect(S.LAYOUT.photo).toMatchObject({ fit: "contain" });
    expect(S.LAYOUT.photo.width).toBeGreaterThanOrEqual(760);
    expect(S.LAYOUT.photo.height).toBeGreaterThanOrEqual(680);
    expect(S.LAYOUT.code.y).toBeGreaterThanOrEqual(S.LAYOUT.photo.y + S.LAYOUT.photo.height);
    expect(S.LAYOUT.code.y - (S.LAYOUT.photo.y + S.LAYOUT.photo.height)).toBeLessThanOrEqual(40);
  });

  it("accepts only the public full-photo route on the current origin", () => {
    expect(S.approvedPhotoUrl(PHOTO, ORIGIN)).toBe(`https://gaming.urbanohn.com${PHOTO}`);
    expect(S.approvedPhotoUrl(PHOTO.replace("v=full", "v=thumb"), ORIGIN)).toBe("");
    expect(S.approvedPhotoUrl(`https://evil.example${PHOTO}`, ORIGIN)).toBe("");
    expect(S.approvedPhotoUrl("data:image/png;base64,no", ORIGIN)).toBe("");
  });

  it("uses only the public code in safe, predictable download filenames", () => {
    expect(S.safeCode(" hal-k7m2q ")).toBe("HAL-K7M2Q");
    expect(S.safeCode("../../private@email.com")).toBe("");
    expect(S.filename("story", "HAL-K7M2Q")).toBe("urbano-gaming-HAL-K7M2Q-story.png");
    expect(S.filename("photo", "HAL-K7M2Q", "image/webp")).toBe("urbano-gaming-HAL-K7M2Q-foto.webp");
    // the image of a contest of performances is a card: its file is «tarjeta», never «foto»
    expect(S.filename("card", "VOT-K7M2Q", "image/jpeg")).toBe("urbano-gaming-VOT-K7M2Q-tarjeta.jpg");
    expect(S.filename("card", "../x")).toBe("urbano-gaming-participante-tarjeta.jpg");
    expect(S.filename("card", "VOT-K7M2Q", "image/png")).not.toMatch(/foto/);
    expect(S.filename("anything else" as "photo", "VOT-K7M2Q")).toBe("urbano-gaming-VOT-K7M2Q-foto.jpg"); // an unknown kind is a photograph, as it always was
  });

  it("contains no private identity fields or upload action", () => {
    const source = readFileSync("public/communityVotingShareCard.js", "utf8");
    expect(source).not.toMatch(/phone|whatsapp|authUserId|memberId|entryId|candidateId/i);
    expect(source).not.toMatch(/method:\s*["'](?:POST|PUT|PATCH|DELETE)/i);
  });
});
