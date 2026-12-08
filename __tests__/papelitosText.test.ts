import { describe, expect, it } from "vitest";

import {
  cleanDisplayName,
  cleanSlipText,
  cleanTeamName,
  cleanTopic,
  slipKey,
} from "../lib/papelitos/text";
import { PapelitosError } from "../lib/papelitos/types";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PapelitosError);
    return (error as PapelitosError).code;
  }
  return "NO_ERROR";
}

describe("slip text (SL-1)", () => {
  it("trims and collapses whitespace but keeps the author's capitalization", () => {
    expect(cleanSlipText("  Say   hello\tto my\nlittle friend  ")).toBe("Say hello to my little friend");
    expect(cleanSlipText("Cristiano Ronaldo")).toBe("Cristiano Ronaldo");
  });

  it("rejects empty, whitespace-only and non-text slips", () => {
    expect(codeOf(() => cleanSlipText(""))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText("   \n\t "))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText(42))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText(null))).toBe("INVALID_SLIP");
  });

  it("allows exactly 80 characters and rejects 81", () => {
    expect(cleanSlipText("a".repeat(80))).toHaveLength(80);
    expect(codeOf(() => cleanSlipText("a".repeat(81)))).toBe("INVALID_SLIP");
  });

  it("counts a character, not a UTF-16 unit, so emoji do not eat the limit", () => {
    expect(cleanSlipText("🎬".repeat(80))).toBe("🎬".repeat(80));
    expect(codeOf(() => cleanSlipText("🎬".repeat(81)))).toBe("INVALID_SLIP");
  });

  it("rejects control characters", () => {
    expect(codeOf(() => cleanSlipText("bad\u0000slip"))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText("bad\u0085slip"))).toBe("INVALID_SLIP");
  });

  it("rejects a lone surrogate half, which Postgres cannot store as JSON, but keeps real emoji", () => {
    expect(codeOf(() => cleanSlipText("bad\ud83dslip"))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText("bad\ude00slip"))).toBe("INVALID_SLIP");
    expect(codeOf(() => cleanSlipText("ends with half\ud83d"))).toBe("INVALID_SLIP");
    expect(cleanSlipText("ok 😀 pair")).toBe("ok 😀 pair");
    expect(codeOf(() => cleanDisplayName("na\ud83dme"))).toBe("INVALID_NAME");
    expect(codeOf(() => cleanTopic("to\ude00pic"))).toBe("INVALID_CONFIG");
    expect(codeOf(() => cleanTeamName("te\ud83dam"))).toBe("INVALID_TEAMS");
  });

  it("keeps markup as inert text; rendering uses textContent", () => {
    expect(cleanSlipText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("exactly-the-same key (SL-3)", () => {
  it("ignores capitalization, accents and extra spaces", () => {
    const key = slipKey("Cristiano Ronaldo");
    expect(slipKey("cristiano   ronaldo")).toBe(key);
    expect(slipKey("  CRISTIANO RONALDO ")).toBe(key);
    expect(slipKey("Café")).toBe(slipKey("cafe"));
    expect(slipKey("Árbol  Ñandú")).toBe(slipKey("arbol ñandu"));
  });

  it("keeps similar slips different", () => {
    expect(slipKey("CR7")).not.toBe(slipKey("Cristiano Ronaldo"));
    expect(slipKey("Say hello to my little friend")).not.toBe(slipKey("Say hello to my little friend!"));
    expect(slipKey("Avengers")).not.toBe(slipKey("The Avengers"));
  });
});

describe("other user text", () => {
  it("display names are 1 to 40 characters", () => {
    expect(cleanDisplayName("  Ana  María ")).toBe("Ana María");
    expect(cleanDisplayName("x".repeat(40))).toHaveLength(40);
    expect(codeOf(() => cleanDisplayName("x".repeat(41)))).toBe("INVALID_NAME");
    expect(codeOf(() => cleanDisplayName("   "))).toBe("INVALID_NAME");
  });

  it("topic is optional, trimmed and limited to 80 characters", () => {
    expect(cleanTopic(undefined)).toBeNull();
    expect(cleanTopic(null)).toBeNull();
    expect(cleanTopic("   ")).toBeNull();
    expect(cleanTopic("  Películas   de acción ")).toBe("Películas de acción");
    expect(cleanTopic("t".repeat(80))).toHaveLength(80);
    expect(codeOf(() => cleanTopic("t".repeat(81)))).toBe("INVALID_CONFIG");
    expect(codeOf(() => cleanTopic(5))).toBe("INVALID_CONFIG");
  });

  it("team names are optional and limited to 30 characters", () => {
    expect(cleanTeamName(undefined)).toBeNull();
    expect(cleanTeamName("  ")).toBeNull();
    expect(cleanTeamName(" Los   Rojos ")).toBe("Los Rojos");
    expect(cleanTeamName("n".repeat(30))).toHaveLength(30);
    expect(codeOf(() => cleanTeamName("n".repeat(31)))).toBe("INVALID_TEAMS");
  });
});

describe("found by the pre-publication review", () => {
  it("keeps ñ as its own letter, and still ignores accents (SL-3)", () => {
    expect(slipKey("año")).not.toBe(slipKey("ano"));
    expect(slipKey("Peña")).not.toBe(slipKey("Pena"));
    expect(slipKey("PEÑA")).toBe(slipKey("peña"));
    expect(slipKey("Peña".normalize("NFD"))).toBe(slipKey("peña"));
    expect(slipKey("Árbol PINGÜINO")).toBe(slipKey("arbol pinguino"));
  });

  it("refuses text nobody can see, and drops hidden marks from the rest", () => {
    for (const blank of ["\u200b", "\u2060\u200b", "\u3164", "\u00ad", "\u202e", "\u200d", "\u2800"]) {
      expect(() => cleanSlipText(blank), JSON.stringify(blank)).toThrow();
      expect(() => cleanDisplayName(blank), JSON.stringify(blank)).toThrow();
      expect(cleanTopic(blank)).toBeNull();
      expect(cleanTeamName(blank)).toBeNull();
    }
    expect(cleanSlipText("\u202eHola\u200b mundo\ufeff")).toBe("Hola mundo");
    expect(cleanDisplayName("Ana\u200d")).toBe("Ana");
    // Emoji joined into one picture stay as they were typed.
    for (const emoji of ["👨‍👩‍👧", "🏳️‍🌈", "👩🏽‍🚀"]) expect(cleanSlipText(emoji)).toBe(emoji);
  });
});
