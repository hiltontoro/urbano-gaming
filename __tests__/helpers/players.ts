import type { ResolvePlayer } from "../../lib/gaming/playerAccount";

/**
 * Stands in for Supabase Auth in the duel games' tests: a test player's account token is their account name, so each
 * request says who is playing. The server reads it with `testPlayers`; the pages get it from `fakeUrbanoAuth`.
 */
export const accountToken = (name: string) => "name:" + encodeURIComponent(name);
export const bearer = (name: string) => `Bearer ${accountToken(name)}`;

export const testPlayers: ResolvePlayer = async (header) => {
  const match = /^Bearer name:(.*)$/.exec(header ?? "");
  return match ? { status: "player", displayName: decodeURIComponent(match[1]) } : { status: "sign_in_required" };
};

/** For a test's request helper: a body that names a player is sent signed in as that account. */
export const signedAs = (body: unknown): Record<string, string> =>
  body !== null && typeof body === "object" && "displayName" in body
    ? { authorization: bearer(String((body as { displayName: unknown }).displayName)) }
    : {};

/** The sign-in module as a page sees it, signed in as `name` (null: signed out) until told otherwise. */
export function fakeUrbanoAuth(window: any, name: string | null = "Jugador") {
  let current = name;
  const listeners: Array<(state: unknown) => void> = [];
  const state = () =>
    current === null ? { status: "unauthenticated" } : { status: "authenticated", displayName: current };
  const auth = {
    /** How many times the page opened the sign-in window. */
    asked: 0,
    getState: async () => {
      await null; // the real one answers later, with whoever is signed in by then
      return state();
    },
    getAccessToken: async () => (current === null ? null : accountToken(current)),
    onIdentityChange: async (listener: (state: unknown) => void) => {
      listeners.push(listener);
      return () => {};
    },
    attachSignInButton: () => {},
    openSignIn: () => {
      auth.asked += 1;
      return true;
    },
    signInAs(next: string | null) {
      current = next;
      listeners.forEach((listener) => listener(state()));
    },
  };
  window.UrbanoAuth = auth;
  return auth;
}
