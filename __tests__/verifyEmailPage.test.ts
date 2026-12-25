import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

/** The verify-e-mail page (public/verifyEmail.js) with a stubbed sign-in module: no network, synthetic values only. */
const SOURCE = readFileSync("public/verifyEmail.js", "utf8");
const open: Array<() => void> = [];
afterEach(() => { open.splice(0).forEach((close) => close()); });
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the verify-e-mail page", () => {
  it("reads the account again when the address is verified in the sign-up window over the page", async () => {
    const dom = new JSDOM(`<!doctype html><body><button id="signin"></button><span id="signin-status"></span><div id="verification"></div><p id="result"></p></body>`, { url: "http://localhost/verificar-correo.html", runScripts: "outside-only" });
    open.push(() => dom.window.close());
    const win = dom.window as any;
    let verified = false;
    win.UrbanoAuth = { attachSignInButton() {}, onIdentityReset() {}, onIdentityChange() {},
      getProfile: async () => ({ status: "authenticated", email: "new@example.com", emailVerified: verified }) };
    win.eval(SOURCE);
    await tick();
    expect(win.document.getElementById("verification").textContent).toContain("Enviar código");
    verified = true;
    win.dispatchEvent(new win.CustomEvent("urbano:email-verified"));
    await tick();
    expect(win.document.getElementById("result").textContent).toBe("Tu correo está verificado.");
    expect(win.document.getElementById("verification").textContent).toBe("");
  });
});
