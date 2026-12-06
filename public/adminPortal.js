/*
 * URBANO Gaming — administrative portal (UG-ADMIN-001). One screen: URBANO Score (teams and their rosters, listed and added to) and
 * a link to Poker's host tool.
 *
 * Everything starts at, and falls back to, "no section and no data". The access answer only decides what is drawn: every route
 * re-checks the caller's authority on every request, and its 401/403 closes what it refused. The authority classes are read to
 * decide two things — whether there is a section, and whether it offers writes (OPERATIONAL) — and only the second is kept, as one
 * yes or no for as long as the section lives. The classes are never displayed or written to browser storage.
 *
 * The server accepts repeated names and a write cannot be taken back from here, so: one write at a time, only onto a listing that
 * has been read, and a write whose answer does not say whether it was saved stays "unconfirmed" in that view: it is never sent again
 * from there, only looked for (by reading the listing again) until it shows up.
 *
 * Every identity change starts a new "epoch": the previous person's section is removed synchronously, their requests are aborted,
 * and any answer that still arrives for an older epoch is discarded. An answer is also drawn only if the signed-in person is still
 * the one it was requested for, which covers a change made elsewhere before this page has been told about it. A write is sent only
 * after checking that the signed-in person is still the one on screen.
 *
 * Signing out is the portal's own control (UG-ADMIN-001A). The click closes the portal at once and keeps it closed until the exit is
 * confirmed or somebody else is signed in. Confirmed means that Auth announced that nobody is signed in AND the identity read says
 * the same: the library can answer "no session" for a session it could not refresh and still holds.
 */
(function () {
  "use strict";

  const ACCESS_PATH = "/api/gaming/admin-portal/access";
  const TEAMS_PATH = "/api/gaming/admin-portal/score/teams";
  const KNOWN_CLASSES = ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"];
  const WRITE_CLASS = "OPERATIONAL";
  const RECORD_ID = /^[A-Za-z0-9_-]+$/; // what may be put into a path
  const WAIT_MS = 10000;
  const STALE = Object.freeze({ kind: "stale" });

  // The only tool of another experience that this portal links to: Poker's host screen, with the rules it has today (creating a table
  // asks for no sign-in). The portal grants nothing and reads nothing from it.
  const EXPERIENCES = [
    {
      title: "Poker: herramienta de anfitrión",
      href: "/host.html?experience=poker",
      detail:
        "Pantalla de anfitrión para crear y conducir una mesa, con sus reglas actuales: no pide ingreso. El control queda en la pestaña donde se crea; si la pestaña ya tiene una sala abierta, se muestra esa primero; desde aquí no se listan mesas abiertas.",
    },
  ];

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

  async function timedRequest(method, path, token, payload, parent) {
    const own = new AbortController();
    const abort = () => own.abort();
    if (parent.aborted) abort();
    parent.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, WAIT_MS);
    try {
      const headers = { Accept: "application/json", Authorization: "Bearer " + token };
      if (payload) headers["Content-Type"] = "application/json";
      const response = await fetch(path, {
        method,
        cache: "no-store",
        headers,
        signal: own.signal,
        ...(payload ? { body: JSON.stringify(payload) } : {}),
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
      const answer = await timedRequest("GET", path, token, null, requests.signal);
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

  const samePerson = (state, userId) => state.status === "authenticated" && state.authUserId === userId;

  // One POST made for one person. {kind: "unsent"}: nothing left this page. {kind: "unknown"}: it left, and there is no usable
  // answer. The token sent is the one read both before and after confirming who is signed in. `mayLeave` is asked last, with nothing
  // awaited between it and the request: writes may have been closed while the identity was being read.
  async function postAs(userId, path, payload, mine, mayLeave) {
    let token;
    try {
      token = await bounded(auth.getAccessToken());
      if (mine !== epoch) return STALE;
      const state = await bounded(auth.getState());
      if (mine !== epoch) return STALE;
      if (!samePerson(state, userId)) {
        serve(state);
        return STALE;
      }
      const current = await bounded(auth.getAccessToken());
      if (mine !== epoch) return STALE;
      if (!token || current !== token || !mayLeave()) return { kind: "unsent" };
    } catch (error) {
      return mine === epoch ? { kind: "unsent" } : STALE;
    }
    try {
      const answer = await timedRequest("POST", path, token, payload, requests.signal);
      if (mine !== epoch) return STALE;
      // Refusals carry nothing to draw.
      if (answer.status === 400 || answer.status === 401 || answer.status === 403) return answer;
      const state = await bounded(auth.getState());
      if (mine !== epoch) return STALE;
      if (!samePerson(state, userId)) {
        serve(state);
        return STALE;
      }
      return answer;
    } catch (error) {
      return mine === epoch ? { kind: "unknown" } : STALE;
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

  const isId = (value) => typeof value === "string" && RECORD_ID.test(value);
  const isName = (value) => typeof value === "string" && value.trim() !== "";

  const teamEntry = (value) =>
    isRecord(value) && isId(value.teamId) && isName(value.name) ? { id: value.teamId, name: value.name } : null;
  const playerEntry = (teamId) => (value) =>
    isRecord(value) && isId(value.playerId) && value.teamId === teamId && isName(value.name) && typeof value.active === "boolean"
      ? { id: value.playerId, name: value.name, active: value.active }
      : null;

  // The entries of a well-formed listing answer, or null. One malformed entry rejects the whole answer.
  function entriesOf(body, key, entry) {
    if (!isRecord(body) || !Array.isArray(body[key])) return null;
    const entries = body[key].map(entry);
    return entries.includes(null) ? null : entries;
  }

  async function checkAccess(userId, mine) {
    const answer = await requestAs(userId, ACCESS_PATH, mine);
    if (answer === STALE) return;
    if (answer.kind === "answer" && answer.status === 200 && isAccessConfirmation(answer.body)) {
      showScore(userId, mine, answer.body.classes.includes(WRITE_CLASS));
    } else if (answer.status === 403) {
      showGate("Esta cuenta no tiene acceso administrativo", "", true);
    } else if (answer.status === 401) {
      showGate("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar.", true);
    } else {
      showCheckFailed();
    }
  }

  // ---- URBANO Score: teams and rosters --------------------------------------------------------------------------------------------

  // One thing read from the server: the teams, or one team's roster. `fresh` means that it has been read successfully and that no
  // write of unknown outcome has happened since. `uncertain` keeps, for each name whose write may or may not have been saved, the ids
  // that already carried that name before it was sent.
  const listing = (properties) => ({
    seq: 0,
    loading: false,
    fresh: false,
    failed: false,
    entries: [],
    uncertain: new Map(),
    checkedAt: "", // clock time of the last successful read
    message: "",
    error: false,
    ...properties,
  });

  const teamsListing = () =>
    listing({
      path: TEAMS_PATH,
      key: "teams",
      entry: teamEntry,
      created: (body) => isRecord(body) && teamEntry(body.team) !== null,
      done: (name) => "Equipo «" + name + "» creado.",
      noun: "equipo",
      nouns: "equipos",
      refreshName: "Actualizar equipos",
      loadingText: "Cargando equipos…",
      failedText: "No se pudieron cargar los equipos.",
      countText: (count) => (count === 0 ? "No hay equipos para mostrar." : count === 1 ? "1 equipo." : count + " equipos."),
    });

  const clock = () => {
    const now = new Date();
    return [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  };

  const UNCHECKED = "No se pudo comprobar el permiso de escritura: las acciones quedan cerradas. Actualiza para volver a comprobarlo.";

  const rosterListing = (teamId, teamName) =>
    listing({
      where: " (plantilla de " + teamName + ")",
      path: TEAMS_PATH + "/" + encodeURIComponent(teamId) + "/players",
      key: "players",
      entry: playerEntry(teamId),
      created: (body) => isRecord(body) && playerEntry(teamId)(body.player) !== null,
      done: (name) => "Jugador «" + name + "» agregado.",
      noun: "jugador",
      nouns: "jugadores",
      refreshName: "Actualizar plantilla",
      loadingText: "Cargando plantilla…",
      failedText: "No se pudo cargar la plantilla.",
      countText: (count) => (count === 0 ? "Este equipo todavía no tiene jugadores." : count === 1 ? "1 jugador." : count + " jugadores."),
    });

  // The part of the section that shows one listing, with its own add form when writes are offered.
  function listingView(options) {
    const view = { current: null, form: null, ...options };
    view.box = node("div", null, { id: view.prefix + "-box" });
    const head = node("div", null, { class: "section-head" });
    view.title = node("h3", view.heading, { id: view.prefix + "-title", tabindex: "-1" });
    view.refresh = node("button", view.refreshName, { type: "button", id: "btn-" + view.prefix + "-refresh" });
    head.append(view.title, view.refresh);
    view.slot = node("div");
    view.writeStatus = node("p", "", { id: view.prefix + "-write-status", class: "muted", role: "status", "aria-live": "polite" });
    view.status = node("p", "", { id: view.prefix + "-status", class: "muted", role: "status", "aria-live": "polite" });
    view.list = node("ul", null, { id: view.prefix + "-list", class: "entries", "aria-labelledby": view.prefix + "-title" });
    view.box.append(head, view.slot, view.writeStatus, view.status, view.list);
    return view;
  }

  function showScore(userId, mine, writable) {
    const teams = teamsListing();
    const rosters = new Map(); // team id -> its listing, kept so that an unconfirmed write is remembered across selections
    const teamButtons = new Map();
    let canWrite = false;
    let writing = false; // one write at a time, in the whole section
    let busy = null; // { target, text } while a write is being sent or looked up
    let sending = null; // what the POST that is out carries, as a notice would name it
    let selected = null; // the team whose roster is shown
    let accessSeq = 0;

    const nav = node("nav", null, { "aria-label": "Secciones" });
    const items = node("ul");
    [["URBANO Score", { href: "#score", "aria-current": "page" }], ["Otras experiencias", { href: "#experiences" }]].forEach(
      ([text, attributes]) => {
        const item = node("li");
        item.appendChild(node("a", text, attributes));
        items.appendChild(item);
      }
    );
    nav.appendChild(items);

    const section = node("section", null, { id: "score", class: "card", "aria-labelledby": "score-title" });
    const mode = node("p", "", { id: "score-mode", class: "muted" });
    const notice = node("p", "", { id: "score-notice", class: "notice", role: "status", "aria-live": "polite", tabindex: "-1" });
    section.append(node("h2", "URBANO Score", { id: "score-title" }), mode, scorePanelNote(), notice);

    const teamsView = listingView({
      prefix: "teams",
      heading: "Equipos",
      refreshName: teams.refreshName,
      inputId: "team-name",
      buttonId: "btn-team-create",
      fieldLabel: "Nombre del equipo nuevo",
      action: "Crear equipo",
    });
    teamsView.current = teams;
    teamsView.box.insertBefore(node("p", "Elige un equipo para ver su plantilla.", { class: "muted" }), teamsView.list);
    const rosterView = listingView({
      prefix: "roster",
      heading: "Plantilla",
      refreshName: "Actualizar plantilla",
      inputId: "player-name",
      buttonId: "btn-player-add",
      fieldLabel: "Nombre del jugador",
      action: "Agregar jugador",
    });
    rosterView.box.hidden = true;
    const views = [teamsView, rosterView];
    section.append(teamsView.box, rosterView.box);

    function say(element, text, isError) {
      if (element.textContent !== text) element.textContent = text; // a live region speaks only when it changes
      element.classList.toggle("status-error", !!isError);
    }

    // What the last write onto a listing left to say.
    function writeText(view) {
      const target = view.current;
      if (busy && busy.target === target) return { text: busy.text, error: false };
      if (target.uncertain.size === 0) return { text: target.message, error: target.error };
      return { text: (target.message ? target.message + " " : "") + unconfirmedText(target), error: true };
    }

    // What is known, and what is not, about the names whose write may or may not have been saved.
    function unconfirmedText(target) {
      const names = [...target.uncertain.keys()];
      const these = names.map((name) => "«" + name + "»").join(", ") + (names.length === 1 ? " sigue" : " siguen") + " sin confirmar";
      if (target.loading) return these + ". Consultando el listado…";
      const how =
        " No se puede repetir desde esta vista; usa «" + target.refreshName + "» para volver a comprobar." +
        " Recargar la página olvida este envío y este bloqueo.";
      if (!target.fresh) return these + " y no se pudo consultar el listado, así que no hay nada verificado." + how;
      const count = target.entries.length + " " + (target.entries.length === 1 ? target.noun : target.nouns);
      const earlier = names
        .filter((name) => target.uncertain.get(name).size > 0)
        .map((name) => " Ya había otro «" + name + "» antes del envío y no cuenta.")
        .join("");
      return (
        these + ". A las " + target.checkedAt + " se leyó el listado (" + count + ") y " +
        (names.length === 1 ? "no aparece" : "ninguno aparece") + " como nuevo." + earlier +
        " Eso no prueba que no se guardó: puede terminar de guardarse después." + how
      );
    }

    // Buttons, fields and write messages. The lists themselves are drawn only when they are read.
    function paintControls() {
      // aria-disabled, not disabled: a disabled button loses keyboard focus in the middle of the person's own action.
      const block = (element, blocked) =>
        blocked ? element.setAttribute("aria-disabled", "true") : element.removeAttribute("aria-disabled");
      teamButtons.forEach((button, id) => {
        block(button, writing);
        if (selected && selected.id === id) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      });
      views.forEach((view) => {
        const target = view.current;
        if (!target) return;
        block(view.refresh, writing || target.loading);
        if (view.form) {
          const typed = view.form.input.value.trim();
          // The same operation is never sent again from here while it is unconfirmed; any other name is a different operation.
          block(view.form.button, writing || !target.fresh || target.uncertain.has(typed));
          view.form.input.readOnly = writing;
        }
        const { text, error } = writeText(view);
        say(view.writeStatus, text, error);
      });
    }

    function paintList(view) {
      const target = view.current;
      say(
        view.status,
        target.loading ? target.loadingText : target.failed ? target.failedText : target.countText(target.entries.length),
        target.failed
      );
      view.list.replaceChildren();
      if (view === teamsView) {
        teamButtons.clear();
        target.entries.forEach((entry) => {
          const item = node("li", null, { class: "team" });
          const pick = node("button", entry.name, { type: "button", class: "team-pick" });
          pick.addEventListener("click", () => select(entry));
          item.appendChild(pick);
          teamButtons.set(entry.id, pick);
          view.list.appendChild(item);
        });
      } else {
        target.entries.forEach((entry) => {
          const item = node("li", entry.name);
          if (!entry.active) item.appendChild(node("span", " (inactivo)", { class: "muted" }));
          view.list.appendChild(item);
        });
      }
    }

    // Draws a listing if it is the one on screen.
    function paint(target) {
      views.filter((view) => view.current === target).forEach(paintList);
      paintControls();
    }

    // A name that was in doubt and now shows up as a new entry is settled.
    function settle(target) {
      const found = [];
      target.uncertain.forEach((before, name) => {
        if (target.entries.some((entry) => entry.name === name && !before.has(entry.id))) found.push(name);
      });
      found.forEach((name) => {
        target.uncertain.delete(name);
        clearField(target, name);
      });
      if (found.length > 0) {
        const seen =
          "A las " + target.checkedAt + " el listado ya muestra «" + found.join("», «") + "» (" +
          (found.length === 1 ? "no figuraba" : "no figuraban") + " antes): no hace falta repetirlo.";
        // The confirmation of the write just made stays next to it.
        target.message = target.message && !target.error ? target.message + " " + seen : seen;
        target.error = false;
      }
    }

    // Empties the add field of the listing on screen, if it still holds that name.
    function clearField(target, name) {
      views.forEach((view) => {
        if (view.current === target && view.form && view.form.input.value.trim() === name) view.form.input.value = "";
      });
    }

    // "ok", "failed", "superseded" (a newer read of the same listing is out) or "gone" (the section no longer exists).
    async function load(target) {
      const seq = (target.seq += 1);
      target.loading = true;
      target.fresh = false;
      target.failed = false;
      target.entries = [];
      paint(target);
      const answer = await requestAs(userId, target.path, mine);
      if (answer === STALE) return "gone";
      if (answer.status === 401 || answer.status === 403) {
        withdraw();
        return "gone";
      }
      if (seq !== target.seq) return "superseded";
      target.loading = false;
      const entries = answer.status === 200 ? entriesOf(answer.body, target.key, target.entry) : null;
      if (entries) {
        target.entries = entries;
        target.fresh = true;
        target.checkedAt = clock();
        settle(target);
        if (target === teams) keepSelection();
      } else {
        target.failed = true;
      }
      paint(target);
      return entries ? "ok" : "failed";
    }

    // The selection lasts only while the team is still listed.
    function keepSelection() {
      if (!selected || teams.entries.some((entry) => entry.id === selected.id)) return;
      selected = null;
      rosterView.current = null;
      rosterView.box.hidden = true;
    }

    function select(team) {
      if (writing || mine !== epoch) return;
      if (selected && selected.id === team.id) {
        rosterView.title.focus(); // already shown: just go there, keeping what is typed
        return;
      }
      selected = team;
      if (!rosters.has(team.id)) rosters.set(team.id, rosterListing(team.id, team.name));
      const target = rosters.get(team.id);
      target.message = "";
      rosterView.current = target;
      rosterView.title.textContent = "Plantilla de " + team.name;
      rosterView.box.hidden = false;
      if (rosterView.form) {
        rosterView.form.input.value = "";
        rosterView.form.input.removeAttribute("aria-invalid");
      }
      load(target);
      rosterView.title.focus(); // below the whole team list on a phone: bring it into view
    }

    // ---- writes -------------------------------------------------------------------------------------------------------------------

    function buildForm(view) {
      const element = node("form", null, { class: "add-form", novalidate: "" });
      const input = node("input", null, {
        id: view.inputId,
        type: "text",
        autocomplete: "off",
        "aria-describedby": view.prefix + "-write-status",
      });
      const button = node("button", view.action, { type: "submit", id: view.buttonId, "aria-describedby": view.prefix + "-write-status" });
      const row = node("div", null, { class: "add-row" });
      row.append(input, button);
      element.append(node("label", view.fieldLabel, { for: view.inputId }), row);
      element.addEventListener("submit", (event) => {
        event.preventDefault();
        submit(view);
      });
      input.addEventListener("input", () => {
        input.removeAttribute("aria-invalid");
        if (view.current) view.current.message = "";
        paintControls();
      });
      return { element, input, button };
    }

    // The add forms exist only while writes are offered.
    function setCanWrite(allowed) {
      canWrite = allowed;
      mode.textContent = allowed ? "Puedes consultar, crear equipos y agregar jugadores." : "Consulta de solo lectura.";
      views.forEach((view) => {
        if (allowed && !view.form) {
          view.form = buildForm(view);
          view.slot.appendChild(view.form.element);
        } else if (!allowed && view.form) {
          const focused = view.form.element.contains(document.activeElement);
          view.form.element.remove();
          view.form = null;
          if (focused) notice.focus();
        }
      });
      paintControls();
    }

    function submit(view) {
      const target = view.current;
      if (writing || !canWrite || !target || !view.form || mine !== epoch) return;
      if (!target.fresh) {
        // While it is loading, its status line already says so. After a failed read, say what unlocks the form.
        if (target.failed && target.uncertain.size === 0) {
          target.message = "Primero hay que cargar el listado: usa «" + target.refreshName + "».";
          target.error = true;
        }
        paintControls();
        return;
      }
      const name = view.form.input.value.trim();
      if (name === "") {
        view.form.input.setAttribute("aria-invalid", "true");
        target.message = "Escribe un nombre.";
        target.error = true;
        view.form.input.focus();
        paintControls();
        return;
      }
      if (target.uncertain.has(name)) {
        target.message = "No se envió «" + name + "».";
        target.error = true;
        paintControls();
        return;
      }
      writing = true;
      send(target, name).finally(() => {
        writing = false;
        busy = null;
        if (mine === epoch) paintControls();
      });
    }

    function report(target, message, isError) {
      busy = null;
      target.message = message;
      target.error = !!isError;
      paintControls();
    }

    function progress(target, text) {
      busy = { target, text };
      paintControls();
    }

    async function send(target, name) {
      target.message = "";
      const before = new Set(target.entries.filter((entry) => entry.name === name).map((entry) => entry.id));
      progress(target, "Enviando «" + name + "»…");
      const answer = await postAs(userId, target.path, { name }, mine, () => {
        if (canWrite) sending = "«" + name + "»" + (target.where || "");
        return canWrite;
      });
      if (answer === STALE) return;
      sending = null;
      if (answer.kind === "unsent") return report(target, "No se envió «" + name + "»." + (canWrite ? " Vuelve a intentarlo." : ""), true);
      if (answer.status === 401) return rejectSession("«" + name + "» no se guardó. Cierra sesión y vuelve a entrar.");
      if (answer.status === 403) return permissionRefused(target, name);
      if (answer.status === 400) return report(target, "El servidor rechazó el envío: «" + name + "» no se guardó.", true);
      if (answer.status === 201 && target.created(answer.body)) {
        clearField(target, name);
        report(target, target.done(name));
        await load(target);
        return;
      }
      // Anything else does not say whether it was saved: it stays unconfirmed in this view, and only a listing that shows it settles it.
      target.uncertain.set(name, before);
      target.fresh = false;
      progress(target, "No se pudo confirmar si «" + name + "» se guardó. Consultando el listado…");
      await load(target);
    }

    // ---- losing the permission --------------------------------------------------------------------------------------------------

    // A write was refused: the forms go at once, then the server is asked what is still allowed.
    function permissionRefused(target, name) {
      say(notice, "El servidor rechazó la escritura: tu cuenta no puede crear equipos ni agregar jugadores.", true);
      setCanWrite(false);
      report(target, "«" + name + "» no se guardó.", true);
      notice.focus();
      checkPermission(); // not awaited: the write is over, and reading stays available while the answer comes
    }

    async function checkPermission() {
      const seq = (accessSeq += 1);
      const answer = await requestAs(userId, ACCESS_PATH, mine);
      if (answer === STALE || seq !== accessSeq) return;
      if (answer.status === 401) return rejectSession("Cierra sesión y vuelve a entrar.");
      if (answer.status === 403) return withdraw();
      const confirmed = answer.kind === "answer" && answer.status === 200 && isAccessConfirmation(answer.body);
      const allowed = confirmed && answer.body.classes.includes(WRITE_CLASS);
      if (allowed) say(notice, "", false);
      else if (canWrite || (confirmed && notice.textContent === UNCHECKED)) {
        say(notice, confirmed ? "Tu cuenta ya no puede crear equipos ni agregar jugadores." : UNCHECKED, true);
      }
      setCanWrite(allowed);
    }

    // Reading again also asks what is still allowed.
    async function reread(view) {
      const target = view.current;
      if (writing || !target || target.loading || mine !== epoch) return;
      target.message = "";
      if ((await load(target)) === "gone") return;
      await checkPermission();
    }

    // What closing the section would otherwise forget: writes that left and were never confirmed.
    function doubt() {
      const names = new Set(sending === null ? [] : [sending]);
      [teams, ...rosters.values()].forEach((target) =>
        target.uncertain.forEach((_before, name) => names.add("«" + name + "»" + (target.where || "")))
      );
      if (names.size === 0) return "";
      return (
        " No se pudo confirmar si " + [...names].join(", ") + " se " + (names.size === 1 ? "guardó" : "guardaron") +
        ": compruébalo en el listado antes de repetirlo."
      );
    }

    // The server refused the data: the section and everything read for it go, and nothing is retried on its own.
    function withdraw() {
      closeSection("El acceso a URBANO Score ya no está disponible", "El servidor rechazó una consulta de URBANO Score." + doubt());
    }

    function rejectSession(detail) {
      closeSection("El servidor no aceptó tu sesión", detail + doubt());
    }

    views.forEach((view) => view.refresh.addEventListener("click", () => reread(view)));
    setCanWrite(writable);
    byId("gate").hidden = true;
    byId("portal").replaceChildren(nav, section, experiencesSection());
    load(teams);
  }

  // What this section does not cover (matches, results, prizes) stays on Score's own panel, with that panel's access checks. A link only.
  function scorePanelNote() {
    const note = node("p", null, { id: "score-panel", class: "muted" });
    note.append(
      node("a", "Panel completo de URBANO Score", { href: "/predictions-admin.html" }),
      node("span", " Partidos, resultados y premios se administran allí, con sus propios permisos.")
    );
    return note;
  }

  // Links only: nothing is read from, or granted to, the other experiences.
  function experiencesSection() {
    const section = node("section", null, { id: "experiences", class: "card", "aria-labelledby": "experiences-title" });
    section.appendChild(node("h2", "Otras experiencias", { id: "experiences-title" }));
    section.appendChild(node("p", "Este portal no concede permisos: cada herramienta aplica sus propias reglas.", { class: "muted" }));
    const list = node("ul", null, { class: "experiences" });
    EXPERIENCES.forEach((experience) => {
      const item = node("li");
      item.appendChild(node("a", experience.title, { href: experience.href }));
      item.appendChild(node("p", experience.detail, { class: "muted" }));
      list.appendChild(item);
    });
    section.appendChild(list);
    return section;
  }

  // Closes the section after the server refused something, and moves focus to the explanation.
  function closeSection(title, detail) {
    newEpoch();
    clearPortal();
    showGate(title, detail, true);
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
