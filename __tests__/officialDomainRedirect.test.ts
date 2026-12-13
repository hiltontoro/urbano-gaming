import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";

const OLD_HOST = "urbano-gaming-playtest.vercel.app";

describe("official address", () => {
  it("moves only the Vercel production host, and never APIs or build assets", async () => {
    const [first] = await nextConfig.redirects!();
    expect(first).toEqual({
      source: "/:path((?!api/|_next/).*)",
      has: [{ type: "host", value: OLD_HOST }],
      destination: "https://gaming.urbanohn.com/:path",
      permanent: false,
    });
  });
});
