import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const HTML = readFileSync(path.join(process.cwd(), "public/host.html"), "utf8");
// The page's own lines that name the saved-room keys, run for a given address.
const block = HTML.slice(HTML.indexOf("const PAGE_EXPERIENCE"), HTML.indexOf("const LIFECYCLE_STEPS"));
const keys = (search: string) =>
  new Function("location", "URLSearchParams", `${block}; return [HOST_STORAGE_KEY, POKER_HOST_STORAGE_KEY, ACTIVE_HOST_RUNTIME_TYPE_KEY];`)(
    { search },
    URLSearchParams,
  ) as string[];

describe("host page: one saved room per experience in a tab", () => {
  it("Poker, Trivia and the plain page never read each other's saved room", () => {
    const all = [keys("?experience=poker"), keys("?experience=trivia"), keys("")].flat();
    expect(new Set(all).size).toBe(all.length);
  });
  it("the plain page keeps the names it already used, and an unknown value is ignored", () => {
    expect(keys("")).toEqual(["urbano_gaming_dev_harness_host", "urbano_gaming_host_poker", "urbano_gaming_active_host_runtime_type"]);
    expect(keys("?experience=nope")).toEqual(keys(""));
  });
});
