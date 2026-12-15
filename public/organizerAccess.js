/*
 * Organizer Access, exactly as the SERVER answers it (UG-CR-GATE-100, the "HOME INTEGRATION CONTRACT" written on
 * GET /api/gaming/competitions/organizer-access).
 *
 * The Home shows its "Organizer Access" button to everyone (Founder, 2026-12-14) and opens the organizer page only when this reader
 * resolves to true; before that date the entry itself was drawn only then. The browser never decides who organizes a
 * competition: it relays one authenticated request and keeps nothing of the answer except a yes or a no, so the strict reading of it
 * exists in exactly one place (the same shape as /hostAvailability.js, which answers the other question: are applications open).
 *
 * resolve(accessToken, signal) resolves to true ONLY for HTTP 200 whose JSON body is exactly { "organizerAccess": true } (one key,
 * strict boolean true). Anything else resolves to false: no token (nobody is signed in, or who is signed in is not known yet: then no
 * request is made at all), a network error, a timeout (the request is aborted), an abort by the caller, a status that is not 200
 * (401, 403, 500, 503...), a body that is not JSON, not an object, an array, with more or fewer keys, or any other value (the string
 * "true", the number 1, null). It never throws and never rejects, so a caller that waits on it can only ever see "yes" or "no".
 *
 * The request is uncached and carries no cookies: the bearer token is the only identity it sends. The page asks each time the button
 * is pressed, and drops whatever it asked or said the moment the person changes (see public/index.html).
 */
(function (root) {
  var ACCESS_URL = "/api/gaming/competitions/organizer-access";
  var TIMEOUT_MS = 4000;

  async function resolve(accessToken, signal) {
    if (typeof accessToken !== "string" || accessToken === "") return false;
    if (signal && signal.aborted) return false;
    var timer = null;
    var onAbort = null;
    try {
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      if (controller) {
        timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
        if (signal && typeof signal.addEventListener === "function") {
          onAbort = function () { controller.abort(); };
          signal.addEventListener("abort", onAbort);
        }
      }
      var res = await fetch(ACCESS_URL, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        headers: { Accept: "application/json", Authorization: "Bearer " + accessToken },
        signal: controller ? controller.signal : undefined,
      });
      if (!res || res.status !== 200) return false;
      var body = await res.json();
      if (body === null || typeof body !== "object" || Array.isArray(body)) return false;
      var keys = Object.keys(body);
      return keys.length === 1 && keys[0] === "organizerAccess" && body.organizerAccess === true;
    } catch (_) {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
    }
  }

  root.OrganizerAccess = Object.freeze({ resolve: resolve });
})(window);
