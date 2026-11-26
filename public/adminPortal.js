/*
 * URBANO Gaming — administrative portal (UG-ADMIN-001). Read-only: one screen, one section (URBANO Score), one query (teams).
 *
 * Everything starts at, and falls back to, "no section and no data". The access hint only decides what is drawn: the teams route
 * re-checks the caller's authority on every request, and its 401/403 removes the section. The authority classes are read to make
 * that one decision and are then dropped: they are never displayed, kept or written to browser storage.
 *
 * Every identity change starts a new "epoch": the previous person's section is removed synchronously, their requests are aborted,
 * and any answer that still arrives for an older epoch is discarded. An answer is also drawn only if the signed-in person is still
 * the one it was requested for, which covers a change made elsewhere before this page has been told about it.
 *
 * Signing out is the portal's own control (UG-ADMIN-001A). The click closes the portal at once and keeps it closed until the exit is
 * confirmed or somebody else is signed in. Confirmed means that Auth announced that nobody is signed in AND the identity read says
 * the same: the library can answer "no session" for a session it could not refresh and still holds.
 */
(function () {
  "use strict";

  const ACCESS_PATH = "/api/gaming/predictions/admin/access";
  const TEAMS_PATH = "/api/gaming/predictions/admin/teams";
  const KNOWN_CLASSES = ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"];
  const WAIT_MS = 10000;
  const STALE = Object.freeze({ kind: "stale" });

  const auth = typeof UrbanoAuth !== "undefined" ? UrbanoAuth : null;

  let epoch = 0;
  let servedIdentity = null; // the identity this screen is drawn for, or null while unknown
  let requests = new AbortController(); // aborts every request of the current epoch
  let subscribed = false; // true once identity changes will reach this page
  let account = null; // the Auth user id the portal knows to be signed in, or null
  let leaving = null; // from «Cerrar sesión» until the exit is confirmed: { userId, announced, pending }

  const byId = (id) => document.getElementById(id);

  function node(tag, text, attributes) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    Object.keys(attributes || {}).forEach((name) => element.setAttribute(name, attributes[name]));
    return element;
  }

  // Waits for a promise no longer than WAIT_MS: a sign-in library or a member lookup that never answers leaves the screen closed.
  function bounded(promise) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), WAIT_MS);
      Promise.resolve(promise).then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); }
      );
    });
  }

  function newEpoch() {
    epoch += 1;
    requests.abort();
    requests = new AbortController();
    return epoch;
  }

  function clearPortal() {
    byId("portal").replaceChildren();
  }

  // ---- the gate: what is shown instead of the portal ------------------------------------------------------------------------------

  function showGate(title, detail, offerRetry) {
    byId("gate").hidden = false;
    byId("gate-title").textContent = title;
    byId("gate-detail").textContent = detail || "";
    byId("gate-actions").hidden = !offerRetry;
  }

  const showChecking = () => showGate("Comprobando acceso…", "");
  const showCheckFailed = () => showGate("No se pudo comprobar el acceso", "No se muestra ninguna sección. Vuelve a intentarlo.", true);

  // Closes everything and starts over from an unknown identity.
  function close() {
    servedIdentity = null;
    newEpoch();
    clearPortal();
  }

  // ---- identity -------------------------------------------------------------------------------------------------------------------

  const identityOf = (state) =>
    state.status === "authenticated" || state.status === "profile_incomplete" ? state.status + "|" + String(state.authUserId || "") : String(state.status);

  async function resolveIdentity() {
    const mine = epoch;
    let state;
    try {
      state = await bounded(auth.getState());
    } catch (error) {
      if (mine === epoch && !leaving) showCheckFailed();
      return;
    }
    if (mine === epoch) serve(state);
  }

  // Draws the screen for one identity. A repeated report of the same identity changes nothing.
  function serve(state) {
    if (!state || typeof state.status !== "string") {
      if (leaving) return;
      close();
      showCheckFailed();
      return;
    }
    if (leaving) {
      if (!isGone(state)) return; // nothing about the account being signed out reopens anything
      leaving = null;
    }
    const hasSession = state.status === "authenticated" || state.status === "profile_incomplete";
    account = hasSession && typeof state.authUserId === "string" && state.authUserId !== "" ? state.authUserId : null;
    paintSignOut();
    const identity = identityOf(state);
    if (identity === servedIdentity) return;
    close();
    servedIdentity = identity;
    if (state.status === "unauthenticated") {
      showGate("Inicia sesión para continuar", "Usa el botón «Sign in» con tu cuenta URBANO existente.");
      return;
    }
    if (state.status === "profile_incomplete") {
      showGate("Tu cuenta no tiene un perfil de URBANO Gaming disponible", "El portal no crea cuentas ni perfiles.", true);
      return;
    }
    if (state.status !== "authenticated" || typeof state.authUserId !== "string" || state.authUserId === "") {
      showCheckFailed();
      return;
    }
    showChecking();
    checkAccess(state.authUserId, epoch);
  }

  // The person who was signed in is gone: drop what was theirs before anything is looked up.
  function onIdentityReset(change) {
    const userId = change && typeof change.userId === "string" ? change.userId : null;
    if (leaving) {
      if (!userId) leaving.announced = true; // Auth says that nobody is signed in
      else if (leaving.announced || userId !== leaving.userId) leaving = null; // a sign-in after that, or somebody else
    }
    close();
    if (!leaving) {
      account = userId;
      paintSignOut();
      showChecking();
    }
    resolveIdentity();
  }

  // ---- requests -------------------------------------------------------------------------------------------------------------------

  async function timedGet(path, token, parent) {
    const own = new AbortController();
    const abort = () => own.abort();
    if (parent.aborted) abort();
    parent.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, WAIT_MS);
    try {
      const response = await fetch(path, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json", Authorization: "Bearer " + token },
        signal: own.signal,
      });
      let body = null;
      try {
        body = await response.json();
      } catch (error) {
        body = null;
      }
      return { kind: "answer", status: response.status, body };
    } finally {
      clearTimeout(timer);
      parent.removeEventListener("abort", abort);
    }
  }

  // One GET made for one person. STALE means the answer must not be used: the screen has already moved on.
  async function requestAs(userId, path, mine) {
    try {
      const token = await bounded(auth.getAccessToken());
      if (mine !== epoch) return STALE;
      if (!token) return { kind: "failed" };
      const answer = await timedGet(path, token, requests.signal);
      if (mine !== epoch) return STALE;
      // A refusal carries nothing to draw and can only close things, so it is acted on without asking anything else first.
      if (answer.status === 401 || answer.status === 403) return answer;
      const state = await bounded(auth.getState());
      if (mine !== epoch) return STALE;
      if (state.status !== "authenticated" || state.authUserId !== userId) {
        serve(state);
        return STALE;
      }
      return answer;
    } catch (error) {
      return mine === epoch ? { kind: "failed" } : STALE;
    }
  }

  const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

  // The access route's 200 is exactly { access: true, classes: [recognized, non-empty, no repeats] }. Anything else is not access.
  function isAccessConfirmation(body) {
    if (!isRecord(body) || Object.keys(body).sort().join(",") !== "access,classes") return false;
    const classes = body.classes;
    if (body.access !== true || !Array.isArray(classes) || classes.length === 0) return false;
    return classes.every((name) => KNOWN_CLASSES.includes(name)) && new Set(classes).size === classes.length;
  }

  // The team names of a well-formed answer, or null. One malformed entry rejects the whole answer.
  function teamNames(body) {
    if (!isRecord(body) || !Array.isArray(body.teams)) return null;
    const names = [];
    for (const team of body.teams) {
      if (!isRecord(team) || typeof team.name !== "string" || team.name.trim() === "") return null;
      names.push(team.name);
    }
    return names;
  }

  async function checkAccess(userId, mine) {
    const answer = await requestAs(userId, ACCESS_PATH, mine);
    if (answer === STALE) return;
    if (answer.kind === "answer" && answer.status === 200 && isAccessConfirmation(answer.body)) {
      showScore(userId, mine);
    } else if (answer.status === 403) {
      showGate("Esta cuenta no tiene acceso administrativo", "", true);
    } else if (answer.status === 401) {
      showGate("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar.", true);
    } else {
      showCheckFailed();
    }
  }

  // ---- URBANO Score: teams (read only) --------------------------------------------------------------------------------------------

  function showScore(userId, mine) {
    const nav = node("nav", null, { "aria-label": "Secciones" });
    const items = node("ul");
    const item = node("li");
    item.appendChild(node("a", "URBANO Score", { href: "#score", "aria-current": "page" }));
    items.appendChild(item);
    nav.appendChild(items);

    const section = node("section", null, { id: "score", class: "card", "aria-labelledby": "score-title" });
    section.appendChild(node("h2", "URBANO Score", { id: "score-title" }));
    section.appendChild(node("p", "Consulta de solo lectura.", { class: "muted" }));
    const head = node("div", null, { class: "section-head" });
    head.appendChild(node("h3", "Equipos", { id: "teams-title" }));
    const refresh = node("button", "Actualizar equipos", { type: "button", id: "btn-teams-refresh" });
    head.appendChild(refresh);
    section.appendChild(head);
    const status = node("p", "", { id: "teams-status", class: "muted", role: "status", "aria-live": "polite" });
    const list = node("ul", null, { id: "teams-list", class: "teams", "aria-labelledby": "teams-title" });
    section.appendChild(status);
    section.appendChild(list);

    let loading = false;
    async function loadTeams() {
      if (loading || mine !== epoch) return;
      loading = true;
      // aria-disabled, not disabled: a disabled button loses keyboard focus in the middle of the person's own action.
      refresh.setAttribute("aria-disabled", "true");
      list.replaceChildren();
      status.className = "muted";
      status.textContent = "Cargando equipos…";
      const answer = await requestAs(userId, TEAMS_PATH, mine);
      if (answer === STALE) return;
      loading = false;
      refresh.removeAttribute("aria-disabled");
      if (answer.status === 401 || answer.status === 403) {
        withdraw();
        return;
      }
      const names = answer.status === 200 ? teamNames(answer.body) : null;
      if (!names) {
        status.className = "muted status-error";
        status.textContent = "No se pudieron cargar los equipos.";
        return;
      }
      names.forEach((name) => list.appendChild(node("li", name)));
      status.textContent = names.length === 0 ? "No hay equipos para mostrar." : names.length === 1 ? "1 equipo." : names.length + " equipos.";
    }

    refresh.addEventListener("click", loadTeams);
    byId("gate").hidden = true;
    byId("portal").replaceChildren(nav, section);
    loadTeams();
  }

  // The server refused the data: the section and everything read for it go, and nothing is retried on its own.
  function withdraw() {
    newEpoch();
    clearPortal();
    showGate("El acceso a URBANO Score ya no está disponible", "El servidor rechazó la consulta de equipos.", true);
    byId("gate-title").focus();
  }

  // ---- sign-out -------------------------------------------------------------------------------------------------------------------

  // The one control. It is offered while there is a session to end; focus never stays on it once it is gone.
  function paintSignOut() {
    const button = byId("btn-signout");
    const offered = !!(account || leaving);
    const pending = !!(leaving && leaving.pending);
    if (!offered && document.activeElement === button) byId("btn-signin").focus();
    button.hidden = !offered;
    // aria-disabled, not disabled: the button keeps keyboard focus while Auth answers.
    if (pending) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
    button.textContent = pending ? "Cerrando sesión…" : leaving ? "Reintentar cierre de sesión" : "Cerrar sesión";
  }

  function showLeaving() {
    if (leaving.pending) {
      showGate("Cerrando sesión…", "El portal queda cerrado mientras se confirma.");
    } else {
      showGate(
        "No se pudo confirmar el cierre de sesión",
        "El portal queda cerrado, pero la sesión puede seguir abierta en este navegador. Usa «Reintentar cierre de sesión»."
      );
    }
    paintSignOut();
  }

  // Is the person this exit was asked for gone? Somebody else in their place, or nobody — and "nobody" counts only if Auth also
  // announced it.
  function isGone(state) {
    if (state.status === "unauthenticated") return leaving.announced;
    return typeof state.authUserId === "string" && state.authUserId !== "" && state.authUserId !== leaving.userId;
  }

  async function signOutThenRead() {
    try {
      await auth.signOut();
    } catch (error) {
      // whatever the call did, the identity read below is what decides
    }
    return auth.getState();
  }

  async function signOut() {
    if (leaving ? leaving.pending : !account) return; // one attempt at a time
    const attempt = leaving || { userId: account, announced: false, pending: false };
    attempt.pending = true;
    leaving = attempt;
    close(); // the section, its data and its requests go before Auth is asked anything
    showLeaving();
    let state = null;
    try {
      state = await bounded(signOutThenRead());
    } catch (error) {
      state = null;
    }
    if (leaving !== attempt) return; // confirmed in the meantime, or somebody else is signed in
    attempt.pending = false;
    if (state) serve(state);
    if (leaving === attempt) showLeaving();
  }

  // ---- start ----------------------------------------------------------------------------------------------------------------------

  function retry() {
    // While leaving, only a confirmed exit or another account moves the screen on.
    if (leaving) {
      showLeaving();
      resolveIdentity();
      return;
    }
    // The shared sign-in component keeps a failed start and a member lookup that found nothing: only a reload asks again.
    if (!subscribed || (servedIdentity && servedIdentity.startsWith("profile_incomplete"))) {
      window.location.reload();
      return;
    }
    close();
    showChecking();
    resolveIdentity();
  }

  async function start() {
    byId("btn-gate-retry").addEventListener("click", retry);
    byId("btn-signout").addEventListener("click", signOut);
    // A page restored from the back/forward cache must not show what an earlier session read.
    window.addEventListener("pagehide", () => {
      close();
      if (!leaving) showChecking();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) retry();
    });
    if (!auth) {
      showCheckFailed();
      return;
    }
    auth.attachSignInButton(byId("btn-signin"), byId("signin-status"), { accountEntry: "login-only" });
    try {
      await bounded(Promise.all([auth.onIdentityReset(onIdentityReset), auth.onIdentityChange(serve)]));
    } catch (error) {
      showCheckFailed();
      return;
    }
    subscribed = true;
    resolveIdentity();
  }

  start();
})();
