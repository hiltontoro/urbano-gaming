import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** public/pizarrazoLive.js against a stand-in for the Supabase library it loads in the browser. */

const LIVE_JS = readFileSync(path.join(process.cwd(), "public/pizarrazoLive.js"), "utf8");

function page(config: { ok: boolean } = { ok: true }) {
  const log: any[] = [];
  let subscribed: (status: string) => void = () => {};
  let heard: (event: { payload: unknown }) => void = () => {};
  class RealtimeClient {
    constructor(url: string, options: unknown) {
      log.push(["client", url, options]);
    }
    channel(topic: string, options: unknown) {
      log.push(["channel", topic, options]);
      return {
        on: (_type: string, filter: unknown, handler: typeof heard) => {
          log.push(["on", filter]);
          heard = handler;
        },
        subscribe: (handler: typeof subscribed) => {
          subscribed = handler;
        },
        send: (message: unknown) => void log.push(["send", message]),
      };
    }
    removeChannel() {
      log.push(["removed"]);
    }
  }
  const win: any = {
    supabase: { RealtimeClient },
    document: {},
    fetch: async (url: string) => {
      log.push(["fetch", url]);
      return { ok: config.ok, json: async () => ({ supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon" }) };
    },
  };
  new Function("window", LIVE_JS)(win);
  return { live: win.UrbanoLive, log, status: (s: string) => subscribed(s), receive: (payload: unknown) => heard({ payload }) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the live line", () => {
  it("joins the room's topic without a session and sends only while it is up", async () => {
    const p = page();
    const got: unknown[] = [];
    const ups: boolean[] = [];
    const line = p.live.open("pizarrazo-m1", { message: (m: unknown) => got.push(m), status: (up: boolean) => ups.push(up) });
    line.send({ k: "early" });
    await settle();
    expect(p.log).toContainEqual(["fetch", "/api/gaming/config"]);
    expect(p.log).toContainEqual(["client", "wss://x.supabase.co/realtime/v1", { params: { apikey: "anon" } }]);
    expect(p.log).toContainEqual(["channel", "pizarrazo-m1", { config: { broadcast: { self: false, ack: false } } }]);

    p.status("SUBSCRIBED");
    line.send({ k: "ink" });
    p.receive({ k: "hi" });
    p.status("CHANNEL_ERROR");
    line.send({ k: "lost" });
    expect(ups).toEqual([true, false]);
    expect(got).toEqual([{ k: "hi" }]);
    expect(p.log.filter((entry) => entry[0] === "send")).toEqual([["send", { type: "broadcast", event: "d", payload: { k: "ink" } }]]);

    line.close();
    p.receive({ k: "after" });
    expect(p.log).toContainEqual(["removed"]);
    expect(got).toHaveLength(1);
  });

  it("says it is down when the settings cannot be read, and tries again the next time", async () => {
    const p = page({ ok: false });
    const ups: boolean[] = [];
    p.live.open("a", { message: () => {}, status: (up: boolean) => ups.push(up) });
    await settle();
    await settle();
    p.live.open("a", { message: () => {}, status: (up: boolean) => ups.push(up) });
    await settle();
    await settle();
    expect(ups).toEqual([false, false]);
    expect(p.log.filter((entry) => entry[0] === "fetch")).toHaveLength(2);
  });
});
