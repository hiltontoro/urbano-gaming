/*
 * URBANO Gaming — administrative portal (UG-ADMIN-001). One tab per experience; none of them mixes with another. URBANO Score is
 * operated here on match day: pick a match, enter the score with its scorers and minutes, finalize, see who won with the email to
 * reach them, and record each handover. Everything else of Score (teams, rosters, venues, prizes, new matches) stays on its own
 * panel. The other tabs only link to the tool of that experience.
 *
 * Everything starts at, and falls back to, "no section and no data". The access answer only decides what is drawn: every route
 * re-checks the caller's authority on every request, and its 401/403 closes what it refused. The authority classes are read to
 * decide whether there is a section, whether it offers to save (OPERATIONAL) and whether it offers to finalize and to hand prizes
 * over (CONSEQUENTIAL_FINALIZER). They are never displayed or written to browser storage.
 *
 * A write cannot be taken back from here, so: one write at a time, only over a result that has been read, and only the content that
 * was reviewed is finalized. A finalize or a handover whose answer does not say whether it was recorded stays "unconfirmed": it is
 * never sent again until a fresh read has said what the server holds, and a prize is not to be handed over in the meantime.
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
  const SCORE_PATH = "/api/gaming/admin-portal/score";
  const HOSTS_PATH = "/api/gaming/host/review";
  const ACCESS_REQUESTS_PATH = "/api/gaming/admin-access";
  const REQUEST_STATES = { PENDING: "En revisión", APPROVED: "Aprobada", REJECTED: "Rechazada", WITHDRAWN: "Retirada" };
  const KNOWN_CLASSES = ["OPERATIONAL", "CONSEQUENTIAL_FINALIZER", "PRODUCT_GOVERNANCE"];
  const RECORD_ID = /^[A-Za-z0-9_-]+$/; // what may be put into a path
  const WAIT_MS = 10000;
  const STALE = Object.freeze({ kind: "stale" });

  // One tab per experience, host applications first. Those and Score are operated from here; every other tab links to that experience's own tool, which keeps
  // its own rules: the portal grants nothing and reads nothing from it.
  const TABS = [
    { id: "hosts", title: "Anfitriones" },
    { id: "score", title: "Score" },
    {
      id: "poker",
      title: "Poker",
      link: "Abrir pantalla de anfitrión de Poker",
      href: "/host.html?experience=poker&from=admin",
      detail: "Crear y conducir una mesa; crearla pide iniciar sesión. El control queda en la pestaña donde se crea; si la pestaña ya tiene una mesa abierta, se muestra esa primero; desde aquí no se listan mesas abiertas.",
      steps: ["Elegir el stack inicial y las ciegas", "Compartir el código de la mesa", "Repartir las manos y cerrar la mesa"],
    },
    {
      id: "trivia",
      title: "Trivia",
      link: "Abrir pantalla de anfitrión de Trivia",
      href: "/host.html?experience=trivia&from=admin",
      detail: "Crear y conducir una sala de trivia.",
      steps: ["Compartir el código de la sala", "Preparar preguntas, una por una o varias a la vez", "Lanzar cada pregunta y revelar la respuesta"],
    },
    {
      id: "quiz",
      title: "Quiz",
      link: "Abrir pantalla de anfitrión de Quiz",
      href: "/host.html?experience=quiz&from=admin",
      detail: "Crear una sala donde cada quien responde a su ritmo.",
      steps: ["Compartir el código de la sala", "Preparar las preguntas", "Cerrar el quiz y mostrar los resultados"],
    },
    {
      id: "duel",
      title: "Duelos",
      link: "Abrir pantalla de anfitrión de Duelos",
      href: "/host.html?experience=duel&from=admin",
      detail: "Retos uno contra uno entre dos personas de la sala.",
      steps: ["Compartir el código de la sala", "Elegir a los dos competidores", "Lanzar el duelo y resolverlo"],
    },
    {
      id: "minigames",
      title: "Minijuegos",
      link: "Abrir la sala de Minijuegos",
      href: "/sala.html",
      detail: "Juegos de grupo en persona: Papelitos, Impostor, Pizarrazo, Confesiones, Pura Paja y Sumazo.",
      steps: ["Abrir una sala", "Compartir el código", "Cada quien juega desde su teléfono"],
    },
    {
      id: "voting",
      title: "Votación",
      link: "Abrir la conducción del concurso",
      href: "/community-voting-round-operator.html",
      detail: "Conducir el concurso de votación.",
      steps: ["Abrir y cerrar las rondas", "Seguir los votos", "Anunciar los resultados"],
    },
    {
      id: "competitions",
      title: "Competiciones",
      link: "Abrir administración de torneos",
      href: "/competitions-admin.html",
      detail: "Crear torneos y llevar marcadores.",
      steps: ["Crear un torneo", "Registrar los marcadores"],
    },
  ];
  const WRITE_TIMEOUT_MS = 30000; // saving, finalizing and handing over are given longer than a read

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

  async function timedRequest(method, path, token, payload, parent, waitMs) {
    const own = new AbortController();
    const abort = () => own.abort();
    if (parent.aborted) abort();
    parent.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, waitMs || WAIT_MS);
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
      const answer = await timedRequest("POST", path, token, payload, requests.signal, WRITE_TIMEOUT_MS);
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
  async function checkAccess(userId, mine) {
    const answer = await requestAs(userId, ACCESS_PATH, mine);
    if (answer === STALE) return;
    if (answer.kind === "answer" && answer.status === 200 && isAccessConfirmation(answer.body)) {
      showPortal(userId, mine, answer.body.classes);
    } else if (answer.status === 403) {
      showAccessRequest(userId, mine);
    } else if (answer.status === 401) {
      showGate("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar.", true);
    } else {
      showCheckFailed();
    }
  }

  // ---- not authorized: ask for access ---------------------------------------------------------------------------------------------

  // A signed-in member the server does not recognise as an administrator. What is asked for is operational access to the portal and
  // nothing more; an administrator who governs the product decides. This only shows and sends: the server decides everything.
  const requestEntry = (value) =>
    isRecord(value) && isId(value.requestId) && Object.prototype.hasOwnProperty.call(REQUEST_STATES, value.state) ? value : null;

  async function showAccessRequest(userId, mine) {
    showGate("No autorizado", "Esta cuenta no tiene acceso administrativo. Puedes pedir acceso: un administrador de URBANO lo revisará. Cuando lo aprueben, usa «Volver a comprobar».", true);
    const box = node("section", null, { id: "access-request", class: "card", "aria-labelledby": "access-request-title" });
    const status = node("p", "", { id: "access-request-status", class: "muted", role: "status", "aria-live": "polite", tabindex: "-1" });
    const body = node("div");
    box.append(node("h2", "Pedir acceso", { id: "access-request-title" }), body, status);
    byId("portal").replaceChildren(box);
    let busy = false;
    const say = (message, isError) => {
      status.textContent = message;
      status.className = isError ? "notice" : "muted";
    };

    async function load() {
      say("Comprobando si ya tienes una solicitud…");
      const answer = await requestAs(userId, ACCESS_REQUESTS_PATH, mine);
      if (answer === STALE) return;
      if (answer.status === 401) return showGate("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar.", true);
      const found = answer.status === 200 && isRecord(answer.body) && "request" in answer.body ? answer.body.request : undefined;
      if (found === undefined || (found !== null && !requestEntry(found))) {
        body.replaceChildren();
        return say("No se pudo comprobar tu solicitud. Vuelve a intentarlo con «Volver a comprobar».", true);
      }
      say("");
      draw(found);
    }

    function draw(request) {
      if (request && request.state === "PENDING") {
        const withdraw = node("button", "Retirar solicitud", { type: "button", id: "btn-access-withdraw" });
        withdraw.addEventListener("click", () => send("/" + encodeURIComponent(request.requestId) + "/withdraw", {}, "Solicitud retirada."));
        body.replaceChildren(
          node("p", "Tu solicitud está en revisión. Aparecerá aquí cuando se decida; mientras, este portal sigue cerrado para tu cuenta."),
          node("p", "Enviada: " + (Number.isNaN(Date.parse(request.submittedAt)) ? "" : dateText(Date.parse(request.submittedAt))), { class: "muted" }),
          withdraw
        );
        return;
      }
      const intro = [];
      if (request && request.state === "APPROVED") intro.push(node("p", "Tu solicitud fue aprobada. Usa «Volver a comprobar» para entrar."));
      if (request && request.state === "REJECTED") {
        intro.push(node("p", "Tu última solicitud no fue aprobada" + (clean(request.decisionReason) ? ": " + clean(request.decisionReason) : "") + ". Puedes enviar otra."));
      }
      const contact = node("input", null, { type: "text", id: "access-contact", maxlength: "120", autocomplete: "off" });
      const purpose = node("textarea", null, { id: "access-purpose", maxlength: "500", rows: "4" });
      const duration = node("input", null, { type: "text", id: "access-duration", maxlength: "80", autocomplete: "off" });
      const labelled = (id, label, hint, element) => {
        const wrap = node("div", null, { class: "field" });
        wrap.append(node("label", label, { for: id }), node("p", hint, { class: "muted" }), element);
        return wrap;
      };
      const form = node("form", null, { id: "access-form", novalidate: "" });
      const submit = node("button", "Pedir acceso", { type: "submit", id: "btn-access-send" });
      form.append(
        labelled("access-contact", "Cómo contactarte", "Teléfono o correo (3–120 caracteres).", contact),
        labelled("access-purpose", "Para qué necesitas el acceso", "Cuéntanos qué vas a hacer en el portal (20–500 caracteres).", purpose),
        labelled("access-duration", "Por cuánto tiempo", "Por ejemplo «solo este mes» o «de forma permanente» (2–80 caracteres).", duration),
        node("p", "Se pide acceso operativo: ver y registrar resultados de Score. Finalizar resultados y gobernar el producto no se piden por aquí.", { class: "muted" }),
        submit
      );
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const payload = { contact: clean(contact.value), purpose: clean(purpose.value), duration: clean(duration.value) };
        const bad = payload.contact.length < 3 ? contact : payload.purpose.length < 20 ? purpose : payload.duration.length < 2 ? duration : null;
        if (bad) {
          say("Revisa lo que escribiste: cada campo tiene un mínimo de caracteres.", true);
          return bad.focus();
        }
        send("", payload, "Solicitud enviada.");
      });
      body.replaceChildren(...intro, form);
    }

    async function send(suffix, payload, done) {
      if (busy || mine !== epoch) return;
      busy = true;
      say("Enviando…");
      try {
        const answer = await postAs(userId, ACCESS_REQUESTS_PATH + suffix, payload, mine, () => true);
        if (answer === STALE) return;
        if (answer.kind === "unsent") return say("No se envió nada. Vuelve a intentarlo.", true);
        if (answer.status === 401) return showGate("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar.", true);
        const code = isRecord(answer.body) && typeof answer.body.code === "string" ? answer.body.code : "";
        if (answer.status === 400) return say("No se envió: revisa los campos e inténtalo de nuevo.", true);
        if (answer.status === 409 && code === "ALREADY_HAS_AUTHORITY") return say("Esta cuenta ya tiene acceso. Usa «Volver a comprobar».", true);
        // Whatever the answer, what the server holds is read again, so that what is on screen is what it says.
        await load();
        if (answer.status === 200 || answer.status === 201) say(done);
        else if (answer.status === 409 || answer.status === 404) say("La solicitud había cambiado. Abajo está como quedó.", true);
        else say("No se pudo confirmar el envío. Mira cómo aparece antes de repetirlo.", true);
      } finally {
        busy = false;
      }
    }

    load();
  }

  // ---- what the server said, checked before it is drawn ---------------------------------------------------------------------------

  const text = (value) => (typeof value === "string" ? value : "");
  const isWhole = (value) => Number.isInteger(value) && value >= 0;
  // Names are typed by members and staff. Whitespace is collapsed and invisible control and format characters (bidi overrides,
  // zero-width marks) are dropped, so that a name cannot add lines to a confirmation or reorder the sentence it is shown in.
  const clean = (value) => text(value).replace(/\s+/g, " ").replace(/(?![‌‍])[\p{Cc}\p{Cf}]/gu, "").replace(/ {2,}/g, " ").trim();

  // The entries of a well-formed listing answer, or null. One malformed entry rejects the whole answer.
  function entriesOf(body, key, entry) {
    if (!isRecord(body) || !Array.isArray(body[key])) return null;
    const entries = body[key].map(entry);
    return entries.includes(null) ? null : entries;
  }

  const teamEntry = (value) => (isRecord(value) && isId(value.teamId) && clean(value.name) ? { id: value.teamId, name: clean(value.name) } : null);
  const matchEntry = (value) =>
    isRecord(value) && isId(value.matchId) && isId(value.homeTeamId) && isId(value.awayTeamId) && !Number.isNaN(Date.parse(value.kickoffAt))
      ? {
          id: value.matchId,
          homeId: value.homeTeamId,
          awayId: value.awayTeamId,
          competition: clean(value.competition),
          nba: value.predictionContract === "SCORE_NBA_WINNER_MARGIN_TOTAL_V1",
          kickoff: Date.parse(value.kickoffAt),
          cancelled: !!value.cancelledAt,
          finalized: value.finalized === true,
        }
      : null;
  const playerEntry = (value) =>
    isRecord(value) && isId(value.playerId) && isId(value.teamId) && clean(value.name)
      ? { id: value.playerId, teamId: value.teamId, name: clean(value.name), active: value.active !== false }
      : null;
  const goalEntry = (value) =>
    isRecord(value) && isId(value.scorerPlayerId) && isWhole(value.minuteRegulation)
      ? { scorer: value.scorerPlayerId, minute: value.minuteRegulation, extra: isWhole(value.minuteStoppage) ? value.minuteStoppage : null, own: value.isOwnGoal === true }
      : null;

  // A saved result (draft or finalized) as the result route gives it, null when there is none, undefined when it cannot be read.
  function resultEntry(value) {
    if (value === null) return null;
    if (!isRecord(value) || !isId(value.matchResultId) || !text(value.contentDigest) || !isWhole(value.homeScore) || !isWhole(value.awayScore)) return undefined;
    const goals = entriesOf(value, "goalEvents", goalEntry);
    if (!goals) return undefined;
    return { id: value.matchResultId, digest: value.contentDigest, home: value.homeScore, away: value.awayScore, goals, correction: !!value.supersedesMatchResultId };
  }

  const qualificationEntry = (value) =>
    isRecord(value) && isId(value.prizeQualificationId) && isId(value.gamingMemberId) ? value : null;

  function statusOfPrize(q) {
    if (q.supersededAt) return "superseded";
    if (q.redeemedAt) return "redeemed";
    if (q.fulfilledByPrizeQualificationId) return "fulfilled";
    if (q.heldAt && !q.releasedAt) return "held";
    return "pending";
  }

  const goalsText = (goals) => JSON.stringify(goals.map((g) => [g.scorer, g.minute, g.extra, g.own]).sort());
  const sameContent = (form, saved) => !!saved && form.home === saved.home && form.away === saved.away && goalsText(form.goals) === goalsText(saved.goals);

  const dateText = (time) => {
    try {
      return new Date(time).toLocaleString("es", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    } catch (error) {
      return new Date(time).toISOString();
    }
  };

  // ---- the portal: one tab per experience -----------------------------------------------------------------------------------------

  function showPortal(userId, mine, classes) {
    let canWrite = classes.includes("OPERATIONAL");
    let canFinalize = classes.includes("CONSEQUENTIAL_FINALIZER");
    let writing = false; // one write at a time
    let sending = ""; // what the request that is out would change, as a notice would name it
    let matches = [];
    let teamNames = new Map();
    let match = null; // the selected match
    let seq = 0; // numbers each load of the selected match: an older answer is dropped
    let roster = null; // the players of both teams, or null while unknown
    let result = null; // { saveBase, draft, finalized } as last read, or null while unknown
    let venues = null; // the venue activations of the selected match, or null while unknown
    let winners = []; // the prize rows of the selected match
    const unsettled = new Map(); // match id -> the finalize whose answer never said whether it was recorded
    const doubtfulPrizes = new Map(); // prize id -> the handover whose answer never said whether it was recorded

    // ---- frame ------------------------------------------------------------------------------------------------------------------

    const nav = node("nav", null, { "aria-label": "Experiencias" });
    const list = node("ul");
    const panels = new Map();
    const links = new Map();
    TABS.forEach((tab) => {
      const item = node("li");
      const button = node("button", tab.title, { type: "button", id: "tab-" + tab.id });
      button.addEventListener("click", () => open(tab.id));
      item.appendChild(button);
      list.appendChild(item);
      links.set(tab.id, button);
    });
    nav.appendChild(list);

    function open(id) {
      if (id === "rooms") loadRooms();
      panels.forEach((panel, key) => (panel.hidden = key !== id));
      links.forEach((button, key) => (key === id ? button.setAttribute("aria-current", "page") : button.removeAttribute("aria-current")));
    }

    // Every tool tab reads the same way: what it is for, what can be done there, and one button into it.
    function steps(lines) {
      const element = node("ul", null, { class: "steps" });
      element.append(...lines.map((line) => node("li", line)));
      return element;
    }

    // ---- my open rooms -----------------------------------------------------------------------------------------------------------
    // Only the rooms this account opened. The tab is read when it is opened, and it says so if the server cannot keep the record yet.

    const ROOMS_PATH = "/api/gaming/my-rooms";
    const ROOM_NAMES = { TRIVIA: "Trivia", QUIZ: "Quiz", DUEL: "Duelos", POKER: "Poker" };
    const roomsItem = node("li");
    const roomsTab = node("button", "Mis salas", { type: "button", id: "tab-rooms" });
    roomsTab.addEventListener("click", () => open("rooms"));
    roomsItem.appendChild(roomsTab);
    list.appendChild(roomsItem);
    links.set("rooms", roomsTab);

    const roomsBox = node("section", null, { id: "rooms", class: "card", "aria-labelledby": "rooms-title" });
    const roomsStatus = node("p", "", { id: "rooms-status", class: "muted", role: "status", "aria-live": "polite" });
    const roomsList = node("ul", null, { id: "rooms-list", class: "applications" });
    const refreshRooms = node("button", "Actualizar", { type: "button", id: "btn-rooms-refresh" });
    refreshRooms.addEventListener("click", () => loadRooms());
    roomsBox.append(node("h2", "Mis salas abiertas", { id: "rooms-title" }), roomsStatus, roomsList, refreshRooms);
    panels.set("rooms", roomsBox);
    let roomsSeq = 0;

    async function loadRooms(after) {
      const mySeq = (roomsSeq += 1);
      roomsList.replaceChildren();
      roomsStatus.textContent = "Cargando salas…";
      const answer = await requestAs(userId, ROOMS_PATH, mine);
      if (answer === STALE || mySeq !== roomsSeq) return;
      if (answer.status === 401) return rejectSession();
      const body = answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.rooms)) {
        roomsStatus.textContent = "No se pudieron cargar las salas. Usa «Actualizar».";
        return;
      }
      if (body.available === false) {
        roomsStatus.textContent = "Este servidor todavía no guarda quién abrió cada sala.";
        return;
      }
      const rooms = body.rooms.filter((r) => r && ROOM_NAMES[r.experience] && RECORD_ID.test(String(r.id)));
      const count = rooms.length === 0 ? "No tienes salas abiertas." : rooms.length === 1 ? "1 sala abierta." : rooms.length + " salas abiertas.";
      roomsStatus.textContent = after ? after + " " + count : count;
      roomsList.append(...rooms.map(roomRow));
    }

    function roomRow(room) {
      const item = node("li", null, { class: "application" });
      const name = ROOM_NAMES[room.experience] + " · " + String(room.roomCode);
      const when = Number.isNaN(Date.parse(room.createdAt)) ? "" : " · " + new Date(room.createdAt).toLocaleString("es");
      const closeButton = node("button", "Cerrar", { type: "button", "aria-label": "Cerrar " + name });
      closeButton.addEventListener("click", () => closeRoom(room, name));
      item.append(node("p", name + when), closeButton);
      return item;
    }

    function closeRoom(room, name) {
      if (writing || !window.confirm("¿Cerrar " + name + "? Quienes estén dentro ya no podrán seguir jugando.")) return;
      writeOnce(async () => {
        roomsStatus.textContent = "Cerrando…";
        const answer = await postAs(userId, ROOMS_PATH + "/close", { kind: room.kind, id: room.id }, mine, () => {
          sending = "el cierre de " + name;
          return true;
        });
        if (answer === STALE) return;
        sending = "";
        if (answer.kind === "unsent") return (roomsStatus.textContent = "No se envió nada. Vuelve a intentarlo.");
        if (answer.status === 401) return rejectSession();
        if (answer.status === 409) return (roomsStatus.textContent = "Hay una mano en curso: termínala antes de cerrar la mesa.");
        // Whatever else happened, the list is read again so that what is on screen is what the server holds.
        await loadRooms(answer.status === 200 ? name + " cerrada." : "No se pudo confirmar el cierre.");
      });
    }

    TABS.filter((tab) => tab.href).forEach((tab) => {
      const panel = node("section", null, { id: tab.id, class: "card", "aria-labelledby": tab.id + "-title" });
      panel.append(
        node("h2", tab.title, { id: tab.id + "-title" }),
        node("p", tab.detail, { class: "muted" }),
        steps(tab.steps),
        node("a", tab.link, { href: tab.href, class: "open-tool" }),
        node("p", "Este portal no concede permisos: cada herramienta aplica sus propias reglas.", { class: "muted" })
      );
      panels.set(tab.id, panel);
    });

    // ---- URBANO Score ------------------------------------------------------------------------------------------------------------

    const live = (id, extra) => node("p", "", { id, class: "muted", role: "status", "aria-live": "polite", ...(extra || {}) });
    const button = (label, id, className) => node("button", label, { type: "button", id, ...(className ? { class: className } : {}) });
    const row = (...children) => {
      const element = node("div", null, { class: "row" });
      element.append(...children);
      return element;
    };

    const score = node("div", null, { id: "score" });
    const notice = node("p", "", { id: "score-notice", class: "notice", role: "status", "aria-live": "polite", tabindex: "-1" });

    const matchBox = node("section", null, { class: "card", "aria-labelledby": "match-title" });
    const matchSelect = node("select", null, { id: "match-select", "aria-labelledby": "match-title" });
    const refreshMatches = button("Actualizar partidos", "btn-matches-refresh");
    const showDone = node("input", null, { id: "show-done", type: "checkbox" });
    const showDoneLabel = node("label", null, { class: "goal-own-label", for: "show-done" });
    showDoneLabel.append(showDone, " Ver partidos terminados");
    const matchesStatus = live("matches-status");
    matchBox.append(
      node("h2", "1. Partido", { id: "match-title" }),
      node("p", "Solo partidos ya cargados. Aquí no se crean equipos ni partidos.", { class: "muted" }),
      matchSelect,
      showDoneLabel,
      row(refreshMatches),
      matchesStatus
    );

    const resultBox = node("section", null, { id: "result-box", class: "card", "aria-labelledby": "result-title" });
    const resultState = live("result-state");
    const homeName = node("span", "", { class: "team-name" });
    const awayName = node("span", "", { class: "team-name" });
    const goalsInput = (id, label) => node("input", null, { id, type: "text", inputmode: "numeric", autocomplete: "off", "aria-label": label, class: "goals-input" });
    const homeInput = goalsInput("r-home", "Goles del local");
    const awayInput = goalsInput("r-away", "Goles del visitante");
    const resultNote = node("p", "", { id: "result-note", class: "muted" });
    const scoreRow = node("div", null, { class: "scoreline" });
    scoreRow.append(homeName, homeInput, node("span", "–"), awayInput, awayName);
    const goalsList = node("div", null, { id: "goals" });
    const addGoal = button("+ Agregar gol", "btn-goal-add");
    const reasonBox = node("div", null, { id: "reason-box" });
    const reasonInput = node("input", null, { id: "r-reason", type: "text", maxlength: "300", autocomplete: "off" });
    reasonBox.append(node("label", "Motivo de la corrección", { for: "r-reason" }), reasonInput);
    const saveButton = button("Guardar borrador", "btn-save");
    const finalizeButton = button("Finalizar resultado", "btn-finalize", "primary");
    const reloadButton = button("Volver a cargar", "btn-result-reload");
    const checkButton = button("Comprobar estado", "btn-result-check", "primary");
    const resultMessage = live("result-message", { tabindex: "-1" });
    resultBox.append(
      node("h2", "2. Resultado y goleadores", { id: "result-title" }),
      resultNote,
      resultState,
      scoreRow,
      goalsList,
      row(addGoal),
      reasonBox,
      row(saveButton, finalizeButton, reloadButton, checkButton),
      resultMessage
    );

    const winnersBox = node("section", null, { id: "winners-box", class: "card", "aria-labelledby": "winners-title" });
    const winnersStatus = live("winners-status");
    const copyAll = button("Copiar todos los correos", "btn-copy-all", "primary");
    const refreshWinners = button("Actualizar ganadores", "btn-winners-refresh");
    const winnersMessage = live("winners-message", { tabindex: "-1" });
    const winnersList = node("ul", null, { id: "winners-list", class: "winners" });
    winnersBox.append(node("h2", "3. Ganadores", { id: "winners-title" }), winnersStatus, row(copyAll, refreshWinners), winnersMessage, winnersList);

    const advanced = node("p", null, { id: "score-panel", class: "muted" });
    advanced.append(
      node("span", "Equipos, plantillas, sedes, premios y partidos nuevos: "),
      node("a", "configuración avanzada de Score", { href: "/predictions-admin.html" })
    );
    // The way to create teams and matches goes first: below the three cards it was not seen.
    score.append(notice, advanced, matchBox, resultBox, winnersBox);
    panels.set("score", score);

    // ---- small helpers -----------------------------------------------------------------------------------------------------------

    function say(element, message, isError) {
      if (element.textContent !== message) element.textContent = message; // a live region speaks only when it changes
      element.classList.toggle("status-error", !!isError);
    }
    const teamName = (id) => teamNames.get(id) || "Equipo sin nombre";
    const matchName = (m) => teamName(m.homeId) + " vs " + teamName(m.awayId);
    const scoreline = (m, saved) => teamName(m.homeId) + " " + saved.home + " – " + saved.away + " " + teamName(m.awayId);
    const playerName = (id) => (roster && roster.find((p) => p.id === id) || { name: "Jugador no listado" }).name;
    const minuteText = (goal) => goal.minute + (goal.extra ? "+" + goal.extra : "") + "'";

    // aria-disabled, not disabled: a disabled button loses keyboard focus in the middle of the person's own action.
    const block = (element, blocked) => (blocked ? element.setAttribute("aria-disabled", "true") : element.removeAttribute("aria-disabled"));
    const blockedNow = (element) => element.getAttribute("aria-disabled") === "true";

    // ---- reading ------------------------------------------------------------------------------------------------------------------

    // One GET. "gone": the screen moved on. null: no usable answer. A refusal closes the section.
    async function read(path, parse) {
      const answer = await requestAs(userId, path, mine);
      if (answer === STALE) return "gone";
      if (answer.status === 401 || answer.status === 403) {
        closeSection("El acceso a URBANO Score ya no está disponible", "El servidor rechazó una consulta de URBANO Score." + doubt());
        return "gone";
      }
      return answer.status === 200 ? parse(answer.body) : null;
    }

    async function loadMatches() {
      say(matchesStatus, "Cargando partidos…");
      const listing = await read(SCORE_PATH + "/matches", (body) => {
        const found = entriesOf(body, "matches", matchEntry);
        const teams = entriesOf(body, "teams", teamEntry);
        return found && teams ? { found, teams } : null;
      });
      if (listing === "gone") return;
      if (!listing) return say(matchesStatus, "No se pudieron cargar los partidos. Usa «Actualizar partidos».", true);
      teamNames = new Map(listing.teams.map((team) => [team.id, team.name]));
      const now = Date.now();
      // The matches already played come first, newest first: they are the ones that need a result. Then what is coming.
      const played = listing.found.filter((m) => m.kickoff <= now).sort((a, b) => b.kickoff - a.kickoff);
      const coming = listing.found.filter((m) => m.kickoff > now).sort((a, b) => a.kickoff - b.kickoff);
      matches = [...played, ...coming];
      paintChoices();
      if (match) {
        match = matches.find((m) => m.id === match.id) || null;
        matchSelect.value = match ? match.id : "";
        if (!match) clearMatch();
      }
      paint();
    }

    // Finished matches (result finalized, or cancelled) are not offered unless asked for. The one being worked on stays listed.
    function paintChoices() {
      const now = Date.now();
      const done = (m) => m.finalized || m.cancelled;
      const offered = matches.filter((m) => showDone.checked || !done(m) || (match && m.id === match.id));
      const pending = matches.filter((m) => !done(m)).length;
      const hidden = matches.length - offered.length;
      const count = pending === 0 ? "No hay partidos pendientes." : pending === 1 ? "1 partido pendiente." : pending + " partidos pendientes.";
      say(matchesStatus, matches.length === 0 ? "No hay partidos cargados." : count + (hidden ? " Terminados sin mostrar: " + hidden + "." : ""));
      matchSelect.replaceChildren(node("option", "Elige un partido", { value: "" }));
      offered.forEach((m) => {
        const state = m.cancelled ? "cancelado" : m.finalized ? "terminado" : m.kickoff > now ? "próximo" : "falta el resultado";
        matchSelect.appendChild(node("option", matchName(m) + " · " + dateText(m.kickoff) + " · " + state, { value: m.id }));
      });
      matchSelect.value = match ? match.id : "";
    }

    function clearMatch() {
      seq += 1;
      match = null;
      roster = null;
      result = null;
      venues = null;
      winners = [];
      homeInput.value = "";
      awayInput.value = "";
      reasonInput.value = "";
      goalsList.replaceChildren();
      winnersList.replaceChildren();
      say(resultMessage, "");
      say(winnersMessage, "");
      say(winnersStatus, "");
    }

    async function selectMatch(next) {
      clearMatch();
      match = next;
      matchSelect.value = next ? next.id : "";
      paint();
      if (next) await loadResult();
    }

    // Reads the saved result (and the rosters) of the selected match and puts it in the form. keepForm leaves what is typed alone.
    async function loadResult(keepForm) {
      const current = match;
      const mySeq = (seq += 1);
      const outdated = () => mySeq !== seq || current !== match;
      result = null;
      say(resultState, "Cargando resultado…");
      paint();

      if (current.nba) roster = []; // an NBA result is only the final points
      if (!roster) {
        const rosters = [];
        for (const teamId of [current.homeId, current.awayId]) {
          const players = await read(SCORE_PATH + "/teams/" + encodeURIComponent(teamId) + "/players", (body) => entriesOf(body, "players", playerEntry));
          if (players === "gone" || outdated()) return false;
          if (!players) {
            say(resultState, "No se pudo cargar la plantilla. Usa «Volver a cargar».", true);
            paint();
            return false;
          }
          rosters.push(...players);
        }
        roster = rosters;
      }

      const view = await read(SCORE_PATH + "/matches/" + encodeURIComponent(current.id) + "/result", (body) => {
        if (!isRecord(body) || !text(body.saveBase)) return null;
        const draft = resultEntry(body.draft);
        const finalized = resultEntry(body.currentFinalized);
        return draft === undefined || finalized === undefined ? null : { saveBase: body.saveBase, draft, finalized };
      });
      if (view === "gone" || outdated()) return false;
      if (!view) {
        say(resultState, "No se pudo cargar el resultado. Usa «Volver a cargar».", true);
        paint();
        return false;
      }
      result = view;
      // A result just finalized changes the match's label at once, without reading the list again.
      if (view.finalized && !current.finalized) {
        current.finalized = true;
        paintChoices();
      }
      if (!keepForm) fillForm(view.draft || view.finalized);
      describeResult();
      paint();
      await loadWinners();
      return true;
    }

    function describeResult() {
      const parts = [];
      if (result.finalized) parts.push("Resultado finalizado: " + scoreline(match, result.finalized) + ".");
      if (result.draft) parts.push("Hay un borrador guardado" + (result.draft.correction ? " que corrige el resultado" : "") + ": " + scoreline(match, result.draft) + ".");
      else if (result.finalized) parts.push(match.nba ? "Por ahora un resultado finalizado de la NBA no se puede corregir." : "Para corregirlo, cambia los datos, escribe el motivo y finaliza.");
      else parts.push("Todavía no hay resultado.");
      say(resultState, parts.join(" "));
    }

    // ---- the form ------------------------------------------------------------------------------------------------------------------

    function goalRow(goal) {
      const element = node("div", null, { class: "goal" });
      const team = node("select", null, { class: "goal-team", "aria-label": "Equipo del jugador" });
      const player = node("select", null, { class: "goal-player", "aria-label": "Goleador" });
      const minute = node("input", null, { class: "goal-minute", type: "text", inputmode: "numeric", placeholder: "Minuto", "aria-label": "Minuto" });
      const extra = node("input", null, { class: "goal-extra", type: "text", inputmode: "numeric", placeholder: "+ agregado", "aria-label": "Minutos agregados" });
      const own = node("input", null, { class: "goal-own", type: "checkbox" });
      const ownLabel = node("label", null, { class: "goal-own-label" });
      ownLabel.append(own, node("span", " Autogol"));
      const remove = node("button", "Quitar", { type: "button", class: "goal-remove" });
      [match.homeId, match.awayId].forEach((id) => team.appendChild(node("option", teamName(id), { value: id })));
      const known = goal && roster.find((p) => p.id === goal.scorer);
      team.value = known ? known.teamId : match.homeId;
      const fill = () => {
        player.replaceChildren(node("option", "Goleador…", { value: "" }));
        roster
          .filter((p) => p.teamId === team.value)
          .forEach((p) => player.appendChild(node("option", p.name + (p.active ? "" : " (inactivo)"), { value: p.id })));
      };
      fill();
      if (goal) {
        if (!known) player.appendChild(node("option", "Jugador no listado", { value: goal.scorer }));
        player.value = goal.scorer;
        minute.value = String(goal.minute);
        extra.value = goal.extra === null ? "" : String(goal.extra);
        own.checked = goal.own;
      }
      team.addEventListener("change", () => {
        fill();
        paint();
      });
      [player, minute, extra, own].forEach((field) => field.addEventListener("input", paint));
      player.addEventListener("change", paint);
      own.addEventListener("change", paint);
      remove.addEventListener("click", () => {
        if (writing) return;
        element.remove();
        addGoal.focus();
        paint();
      });
      element.append(team, player, minute, extra, ownLabel, remove);
      goalsList.appendChild(element);
    }

    function fillForm(saved) {
      homeInput.value = saved ? String(saved.home) : "";
      awayInput.value = saved ? String(saved.away) : "";
      goalsList.replaceChildren();
      (saved ? saved.goals.slice().sort((a, b) => a.minute - b.minute || (a.extra || 0) - (b.extra || 0)) : []).forEach(goalRow);
    }

    // What is typed, as it would be sent; `problem` says why it cannot be.
    function readForm() {
      const whole = (value) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : null);
      const form = { home: whole(homeInput.value), away: whole(awayInput.value), goals: [], problem: "" };
      const fail = (message) => (form.problem = form.problem || message);
      if (form.home === null || form.away === null) fail("Escribe el marcador de los dos equipos (0 o más).");
      Array.from(goalsList.children).forEach((element, index) => {
        const value = (selector) => element.querySelector(selector).value.trim();
        const goal = {
          scorer: value(".goal-player"),
          minute: whole(value(".goal-minute")),
          extra: value(".goal-extra") === "" ? null : whole(value(".goal-extra")),
          own: element.querySelector(".goal-own").checked,
        };
        if (!goal.scorer) fail("Falta el goleador del gol " + (index + 1) + ".");
        if (goal.minute === null || goal.minute < 1 || goal.minute > 120) fail("El minuto del gol " + (index + 1) + " va de 1 a 120.");
        if (value(".goal-extra") !== "" && (goal.extra === null || goal.extra < 1)) fail("El tiempo agregado del gol " + (index + 1) + " no es válido.");
        form.goals.push(goal);
      });
      // The goals up to minute 90 (plus added time) must add up to the score; an own goal counts for the other team.
      if (match.nba) {
        if (!form.problem && form.home === form.away) fail("Un juego de la NBA no termina empatado. Escribe el marcador final, con la prórroga.");
      } else if (!form.problem) {
        const credited = { [match.homeId]: 0, [match.awayId]: 0 };
        form.goals.forEach((goal) => {
          const scorer = roster.find((p) => p.id === goal.scorer);
          if (!scorer || goal.minute > 90) return;
          const teamId = goal.own ? (scorer.teamId === match.homeId ? match.awayId : match.homeId) : scorer.teamId;
          credited[teamId] += 1;
        });
        if (credited[match.homeId] !== form.home || credited[match.awayId] !== form.away) {
          fail(
            "Los goles anotados suman " + credited[match.homeId] + " – " + credited[match.awayId] + " y el marcador dice " +
              form.home + " – " + form.away + ". Revisa los goleadores."
          );
        }
      }
      return form;
    }

    // Is there typed content that no saved result holds?
    function typedButUnsaved() {
      if (!result) return false;
      const form = readForm();
      const saved = result.draft || result.finalized;
      if (!saved) return homeInput.value !== "" || awayInput.value !== "" || goalsList.children.length > 0;
      return !sameContent(form, saved);
    }

    function paint() {
      const doubtful = match ? unsettled.get(match.id) : null;
      resultBox.hidden = !match;
      winnersBox.hidden = !(match && result && (result.finalized || winners.length > 0));
      if (!match) return;
      homeName.textContent = teamName(match.homeId);
      awayName.textContent = teamName(match.awayId);
      // A closed NBA result stays as it is: there is no correction yet.
      const closed = match.nba && !!(result && result.finalized);
      const editable = !!result && !!roster && canWrite && !doubtful && !closed;
      resultBox.querySelector("#result-title").textContent = match.nba ? "2. Resultado" : "2. Resultado y goleadores";
      resultNote.textContent = match.nba ? "Puntos finales, contando la prórroga." : "Marcador a los 90 minutos más el tiempo agregado.";
      homeInput.setAttribute("aria-label", match.nba ? "Puntos del local" : "Goles del local");
      awayInput.setAttribute("aria-label", match.nba ? "Puntos del visitante" : "Goles del visitante");
      resultBox.querySelectorAll(".scoreline input, #goals input, #goals select, #r-reason").forEach((field) => (field.disabled = !editable || writing));
      resultBox.querySelectorAll(".goal-remove").forEach((remove) => (remove.hidden = !editable));
      scoreRow.hidden = !result;
      goalsList.hidden = !result || match.nba;
      addGoal.hidden = !editable || match.nba;
      block(addGoal, writing);
      const correcting = !!(result && result.finalized);
      reasonBox.hidden = !(correcting && canFinalize && !doubtful && !match.nba);
      saveButton.hidden = !editable;
      finalizeButton.hidden = !(editable && canFinalize);
      finalizeButton.textContent = correcting ? "Finalizar corrección" : "Finalizar resultado";
      // With nothing changed and nothing saved as a draft there is nothing to save or to finalize.
      const unchanged = !!result && !result.draft && !!result.finalized && sameContent(readForm(), result.finalized);
      block(saveButton, writing || unchanged);
      block(finalizeButton, writing || unchanged);
      reloadButton.hidden = !(match && !result && !doubtful);
      checkButton.hidden = !doubtful;
      block(checkButton, writing);
      matchSelect.disabled = writing;
      block(refreshMatches, writing);
      block(copyAll, emailsToCopy().length === 0);
      block(refreshWinners, writing);
      winnersList.querySelectorAll("button[data-write]").forEach((action) => block(action, writing));
    }

    // ---- saving and finalizing -----------------------------------------------------------------------------------------------------

    // What closing the section would otherwise forget: a write that left and was never confirmed.
    function doubt() {
      const names = [];
      if (sending) names.push(sending);
      unsettled.forEach((target) => names.push(target.label));
      doubtfulPrizes.forEach((target) => names.push(target.label));
      return names.length === 0 ? "" : " No se pudo confirmar: " + [...new Set(names)].join("; ") + ". Compruébalo antes de repetirlo.";
    }

    function rejectSession() {
      closeSection("El servidor no aceptó tu sesión", "Cierra sesión y vuelve a entrar." + doubt());
    }

    // A write was refused: what the account may still do is asked again, and the actions it lost go.
    async function refused(element, message) {
      say(element, message, true);
      const answer = await requestAs(userId, ACCESS_PATH, mine);
      if (answer === STALE) return;
      if (answer.status === 401) return rejectSession();
      if (answer.status === 403) return closeSection("El acceso a URBANO Score ya no está disponible", "El servidor rechazó la escritura." + doubt());
      const confirmed = answer.kind === "answer" && answer.status === 200 && isAccessConfirmation(answer.body);
      canWrite = confirmed && answer.body.classes.includes("OPERATIONAL");
      canFinalize = confirmed && answer.body.classes.includes("CONSEQUENTIAL_FINALIZER");
      paint();
      paintWinners();
    }

    const serverSays = (answer) => (answer.body && typeof answer.body.error === "string" ? " " + clean(answer.body.error) : "");

    async function writeOnce(action) {
      if (writing || mine !== epoch) return;
      writing = true;
      paint();
      try {
        await action();
      } finally {
        writing = false;
        sending = "";
        if (mine === epoch) paint();
      }
    }

    // Saves what is typed as a draft and reads it back. True only when what was read back is what was typed.
    async function saveDraft(form) {
      const current = match;
      const label = "el borrador de " + matchName(current);
      say(resultMessage, "Guardando…");
      const answer = await postAs(
        userId,
        SCORE_PATH + "/matches/" + encodeURIComponent(current.id) + "/result",
        {
          homeScore: form.home,
          awayScore: form.away,
          officialGoalEvents: form.goals.map((g) => ({ scorerPlayerId: g.scorer, minuteRegulation: g.minute, minuteStoppage: g.extra, isOwnGoal: g.own })),
          saveBase: result.saveBase,
        },
        mine,
        () => {
          if (canWrite) sending = label;
          return canWrite;
        }
      );
      if (answer === STALE) return false;
      sending = "";
      const fail = (message) => {
        say(resultMessage, message, true);
        return false;
      };
      if (answer.kind === "unsent") return fail("No se envió nada. Vuelve a intentarlo.");
      if (answer.status === 401) return rejectSession(), false;
      if (answer.status === 403) {
        await refused(resultMessage, "El servidor rechazó el guardado: tu cuenta no puede guardar resultados.");
        return false;
      }
      if (answer.status === 400) return fail("No se guardó." + serverSays(answer));
      const saved = answer.status === 201 && isRecord(answer.body) && isRecord(answer.body.result) ? answer.body.result : null;
      if (!saved || !text(saved.contentDigest)) {
        // 409 (it changed meanwhile), or an answer that does not say: what is typed stays, and a read comes before any new write.
        result = null;
        say(resultState, "Hay que volver a cargar el resultado antes de guardar.", true);
        return fail(
          (answer.status === 409 ? "No se guardó: el resultado cambió mientras lo editabas." : "No se pudo confirmar si el borrador se guardó.") +
            " Lo que escribiste sigue en pantalla. Usa «Volver a cargar»."
        );
      }
      if (!(await loadResult(true))) return fail("El borrador se guardó, pero no se pudo leer de vuelta. Usa «Volver a cargar».");
      if (!result.draft || result.draft.digest !== saved.contentDigest) {
        fillForm(result.draft || result.finalized);
        return fail("El borrador cambió después de guardarlo. Revisa lo que aparece antes de finalizar.");
      }
      say(resultMessage, "Borrador guardado. Todavía no está finalizado.");
      return true;
    }

    function prizeNote() {
      if (!venues) return "ATENCIÓN: no se pudo comprobar qué premios tiene este partido.\n\n";
      if (venues.length === 0) return "ATENCIÓN: este partido no está activado en ninguna sede, así que nadie puede ganar un premio.\n\n";
      const bare = venues.filter((v) => v.tiers === 0).map((v) => v.name);
      return bare.length === 0 ? "" : "ATENCIÓN: no hay premios configurados en " + bare.join(", ") + ". Solo habrá ganadores de premios que existan al finalizar.\n\n";
    }

    async function loadVenues() {
      const current = match;
      const found = await read(SCORE_PATH + "/activations", (body) =>
        entriesOf(body, "activations", (a) =>
          isRecord(a) && isId(a.venueActivationId) && isId(a.matchId) && Array.isArray(a.prizeTiers)
            ? { id: a.venueActivationId, matchId: a.matchId, name: clean(a.venue && a.venue.name) || "Sede", tiers: a.prizeTiers.length }
            : null
        )
      );
      if (found === "gone" || current !== match) return false;
      venues = found ? found.filter((v) => v.matchId === current.id) : null;
      return true;
    }

    function save() {
      if (blockedNow(saveButton) || !result || !canWrite) return;
      const form = readForm();
      if (form.problem) return say(resultMessage, form.problem, true);
      writeOnce(() => saveDraft(form));
    }

    function finalize() {
      if (blockedNow(finalizeButton) || !result || !canWrite || !canFinalize || unsettled.has(match.id)) return;
      const form = readForm();
      if (form.problem) return say(resultMessage, form.problem, true);
      const correction = !!result.finalized;
      const reason = reasonInput.value.replace(/\s+/g, " ").trim();
      if (correction && !reason) {
        say(resultMessage, "Una corrección necesita un motivo. Escríbelo y vuelve a finalizar.", true);
        return reasonInput.focus();
      }
      writeOnce(async () => {
        // Only saved content can be finalized: what is typed is saved first, and that saved content is what is confirmed.
        if (!sameContent(form, result.draft) && !(await saveDraft(form))) return;
        const current = match;
        const draft = result.draft;
        if (!(await loadVenues()) || current !== match) return;
        const goals = draft.goals.length
          ? draft.goals.slice().sort((a, b) => a.minute - b.minute).map((g) => "  " + minuteText(g) + " " + playerName(g.scorer) + (g.own ? " (autogol)" : "")).join("\n")
          : "  Sin goles";
        const question =
          (correction ? "¿Finalizar esta CORRECCIÓN?" : "¿Finalizar este resultado?") + "\n\n" + scoreline(current, draft) + "\n" +
          (current.nba ? "Un resultado de la NBA no se puede corregir después." : goals) + "\n\n" +
          (correction ? "Motivo: " + reason + "\n\n" : "") + prizeNote() + "Los pronósticos se califican y los ganadores se crean en el momento.";
        if (!window.confirm(question)) return say(resultMessage, "No se finalizó nada. El borrador quedó guardado.");

        const label = "la finalización de " + scoreline(current, draft);
        say(resultMessage, "Finalizando…");
        const body = { matchResultId: draft.id, contentDigest: draft.digest };
        if (correction) body.reason = reason;
        const answer = await postAs(userId, SCORE_PATH + "/matches/" + encodeURIComponent(current.id) + "/result/finalize", body, mine, () => {
          if (canFinalize) sending = label;
          return canFinalize;
        });
        if (answer === STALE) return;
        sending = "";
        if (answer.kind === "unsent") return say(resultMessage, "No se envió nada. Vuelve a intentarlo.", true);
        if (answer.status === 401) return rejectSession();
        if (answer.status === 403) return refused(resultMessage, "El servidor rechazó la finalización: tu cuenta no puede finalizar resultados.");
        const confirmed = answer.status === 200 && isRecord(answer.body) && isRecord(answer.body.result) &&
          answer.body.result.matchResultId === draft.id && typeof answer.body.result.finalizedAt === "string";
        if (confirmed) {
          reasonInput.value = "";
          await loadResult();
          return say(resultMessage, (correction ? "Corrección finalizada: " : "Finalizado: ") + scoreline(current, draft) + ".");
        }
        if (answer.kind === "answer" && answer.status >= 400 && answer.status < 500 && answer.status !== 408) {
          await loadResult();
          return say(resultMessage, "No se finalizó." + serverSays(answer), true);
        }
        unsettled.set(current.id, { resultId: draft.id, label });
        say(
          resultMessage,
          "No se sabe si quedó finalizado " + scoreline(current, draft) + ". No lo vuelvas a escribir: usa «Comprobar estado».",
          true
        );
      });
    }

    function check() {
      const target = match && unsettled.get(match.id);
      if (!target || blockedNow(checkButton)) return;
      writeOnce(async () => {
        if (!(await loadResult())) return say(resultMessage, "No se pudo comprobar. Sigue sin confirmarse.", true);
        unsettled.delete(match.id);
        if (result.finalized && result.finalized.id === target.resultId) {
          reasonInput.value = "";
          return say(resultMessage, "Comprobado: el resultado sí quedó finalizado.");
        }
        say(resultMessage, "Al comprobar, el servidor todavía no lo muestra finalizado. Puedes volver a finalizar: el mismo resultado no se cuenta dos veces.", true);
      });
    }

    // ---- winners and handover -----------------------------------------------------------------------------------------------------

    const winnerName = (q) => clean(q.memberDisplayName) || "Jugador sin nombre";
    const prizeName = (q) => clean(q.prizeLabel) || "Premio";
    const emailOf = (q) => (typeof q.memberEmail === "string" && /^[^\s@<>,;]+@[^\s@<>,;]+$/.test(q.memberEmail) ? q.memberEmail : "");
    const emailsToCopy = () => [...new Set(winners.filter((q) => statusOfPrize(q) !== "superseded").map(emailOf).filter(Boolean))];

    async function loadWinners() {
      const current = match;
      const mySeq = seq;
      const outdated = () => mySeq !== seq || current !== match;
      say(winnersStatus, "Cargando ganadores…");
      if (!(await loadVenues()) || outdated()) return false;
      if (!venues) {
        say(winnersStatus, "No se pudieron cargar los ganadores. Usa «Actualizar ganadores».", true);
        paint();
        return false;
      }
      const found = [];
      let contacts = true;
      for (const venue of venues) {
        const rows = await read(SCORE_PATH + "/qualifications?venueActivationId=" + encodeURIComponent(venue.id), (body) => {
          const entries = entriesOf(body, "qualifications", qualificationEntry);
          if (entries && body.contactsAvailable === false) contacts = false;
          return entries;
        });
        if (rows === "gone" || outdated()) return false;
        if (!rows) {
          say(winnersStatus, "No se pudieron cargar los ganadores. Usa «Actualizar ganadores».", true);
          paint();
          return false;
        }
        found.push(...rows.map((q) => ({ ...q, venueName: venue.name })));
      }
      winners = found;
      // A fresh read settles a handover in doubt only when it shows it recorded or replaced; "pending" proves nothing by itself.
      winners.forEach((q) => {
        if (statusOfPrize(q) !== "pending") doubtfulPrizes.delete(q.prizeQualificationId);
      });
      const standing = winners.filter((q) => statusOfPrize(q) !== "superseded");
      const waiting = standing.filter((q) => statusOfPrize(q) === "pending").length;
      say(
        winnersStatus,
        standing.length === 0
          ? "Nadie ganó un premio en este partido."
          : (standing.length === 1 ? "1 ganador" : standing.length + " ganadores") + " · " + waiting + " por entregar" + (contacts ? "" : " · No se pudieron leer los correos."),
        !contacts
      );
      paintWinners();
      paint();
      return true;
    }

    function paintWinners() {
      winnersList.replaceChildren();
      winners.forEach((q) => {
        const status = statusOfPrize(q);
        const id = q.prizeQualificationId;
        const email = emailOf(q);
        const item = node("li", null, { class: "winner" });
        const who = node("div");
        who.append(node("strong", winnerName(q)), node("span", email || "Sin correo disponible", { class: "muted email" }));
        const what = node("div");
        what.append(node("span", prizeName(q)), node("span", q.venueName, { class: "muted" }));
        const contact = node("div", null, { class: "row" });
        if (email && status !== "superseded") {
          const copy = node("button", "Copiar", { type: "button", "aria-label": "Copiar el correo de " + winnerName(q) });
          copy.addEventListener("click", () => copyText(email, "Correo copiado: " + email));
          contact.append(copy, node("a", "Escribir", { href: "mailto:" + encodeURIComponent(email).replace(/%40/g, "@"), class: "write-mail" }));
        }
        const handover = node("div", null, { class: "row" });
        const tag = (label, kind) => handover.appendChild(node("span", label, { class: "tag " + kind }));
        if (status === "superseded") tag("Reemplazado por una corrección: no entregar", "off");
        else if (status === "redeemed") tag("Entregado", "ok");
        else if (status === "fulfilled") tag("Ya entregado antes", "ok");
        else if (status === "held") tag("En revisión: no entregar (se resuelve en configuración avanzada)", "warn");
        else if (doubtfulPrizes.has(id)) {
          tag("Sin confirmar: no entregar", "warn");
          const verify = node("button", "Comprobar estado", { type: "button", "data-write": "check" });
          verify.addEventListener("click", () => checkPrize(q));
          handover.appendChild(verify);
        } else if (canFinalize) {
          const redeem = node("button", "Marcar entregado", { type: "button", "data-write": "redeem", "data-redeem": id });
          redeem.addEventListener("click", () => redeemPrize(q));
          handover.appendChild(redeem);
        } else tag("Por entregar", "warn");
        item.append(who, what, contact, handover);
        winnersList.appendChild(item);
      });
    }

    async function copyText(value, done) {
      try {
        await navigator.clipboard.writeText(value);
        if (mine === epoch) say(winnersMessage, done);
      } catch (error) {
        if (mine === epoch) say(winnersMessage, "No se pudo copiar. Selecciona el correo y cópialo a mano.", true);
      }
    }

    function redeemPrize(q) {
      if (writing || !canFinalize || statusOfPrize(q) !== "pending") return;
      const id = q.prizeQualificationId;
      const what = prizeName(q) + " para " + winnerName(q);
      if (!window.confirm("¿Marcar como entregado?\n\nPremio: " + prizeName(q) + "\nGanador: " + winnerName(q) + (emailOf(q) ? "\nCorreo: " + emailOf(q) : "") + "\n\nEntrégalo solo cuando esta pantalla confirme que quedó registrado.")) return;
      writeOnce(async () => {
        const label = "la entrega de " + what;
        say(winnersMessage, "Registrando la entrega…");
        const answer = await postAs(userId, SCORE_PATH + "/qualifications/" + encodeURIComponent(id) + "/redeem", null, mine, () => {
          if (canFinalize) sending = label;
          return canFinalize;
        });
        if (answer === STALE) return;
        sending = "";
        if (answer.kind === "unsent") return say(winnersMessage, "No se envió nada. Vuelve a intentarlo.", true);
        if (answer.status === 401) return rejectSession();
        if (answer.status === 403) return refused(winnersMessage, "El servidor rechazó la entrega: tu cuenta no puede registrar entregas.");
        const done = answer.status === 200 && isRecord(answer.body) && isRecord(answer.body.result) &&
          answer.body.result.prizeQualificationId === id && typeof answer.body.result.alreadyRedeemed === "boolean"
          ? answer.body.result
          : null;
        if (done) {
          await loadWinners();
          return done.alreadyRedeemed
            ? say(winnersMessage, "Ya figuraba como entregado antes: " + what + ". Confirma con tu equipo antes de entregar nada.", true)
            : say(winnersMessage, "Entrega registrada: " + what + ". Ya puedes entregarlo.");
        }
        if (answer.kind === "answer" && answer.status >= 400 && answer.status < 500 && answer.status !== 408) {
          await loadWinners();
          return say(winnersMessage, "No se registró. No lo entregues." + serverSays(answer), true);
        }
        doubtfulPrizes.set(id, { label });
        paintWinners();
        say(winnersMessage, "No se sabe si quedó registrada la entrega de " + what + ". No lo entregues: usa «Comprobar estado».", true);
      });
    }

    function checkPrize(q) {
      if (writing) return;
      const id = q.prizeQualificationId;
      writeOnce(async () => {
        if (!(await loadWinners())) return say(winnersMessage, "No se pudo comprobar. No lo entregues.", true);
        const found = winners.find((entry) => entry.prizeQualificationId === id);
        if (!found) return say(winnersMessage, "Ese premio ya no aparece en la lista. No lo entregues.", true);
        const status = statusOfPrize(found);
        doubtfulPrizes.delete(id);
        paintWinners();
        if (status === "redeemed") return say(winnersMessage, "Figura como entregado. Confirma con tu equipo si ya se entregó antes de dar nada.", true);
        if (status === "pending") return say(winnersMessage, "Al comprobar, no figura como entregado. Puedes volver a marcarlo: el servidor lo registra una sola vez.", true);
        say(winnersMessage, "Ese premio ya no está disponible para entregar.", true);
      });
    }

    // ---- host applications --------------------------------------------------------------------------------------------------------

    // The same routes as host-applications-admin.html. The server decides who may review; this tab only shows what it answers.
    const hostsBox = node("section", null, { id: "hosts", class: "card", "aria-labelledby": "hosts-title" });
    const hostsStatus = live("hosts-status");
    const hostsMessage = live("hosts-message", { tabindex: "-1" });
    const hostsList = node("ul", null, { id: "hosts-list", class: "applications" });
    const hostViews = new Map(
      [["PENDING", "Pendientes"], ["ACTIVE", "Anfitriones activos"], ["HISTORY", "Historial"]].map(([view, label]) => [
        view,
        node("button", label, { type: "button", "data-view": view }),
      ])
    );
    const refreshHosts = button("Actualizar", "btn-hosts-refresh");
    hostsBox.append(
      node("h2", "Solicitudes de anfitrión", { id: "hosts-title" }),
      node("p", "Personas que piden organizar un torneo. Al aprobar pueden crear una competición privada de prueba; luego puedes quitarles el acceso.", { class: "muted" }),
      row(...hostViews.values(), refreshHosts),
      hostsStatus,
      hostsMessage,
      hostsList
    );
    panels.set("hosts", hostsBox);
    let hostView = "PENDING";
    let hostSeq = 0;

    const applicationEntry = (value) =>
      isRecord(value) && isId(value.publicCode) && ["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"].includes(value.state) ? value : null;
    const whenText = (value) => (Number.isNaN(Date.parse(value)) ? "" : dateText(Date.parse(value)));
    const applicantName = (a) => clean(a.applicantDisplayName) || "Persona sin nombre";

    async function loadHosts() {
      const view = hostView;
      const mySeq = (hostSeq += 1);
      hostViews.forEach((tab, key) => tab.setAttribute("aria-pressed", String(key === view)));
      hostsList.replaceChildren();
      say(hostsStatus, "Cargando solicitudes…");
      const answer = await requestAs(userId, HOSTS_PATH + "?view=" + view, mine);
      if (answer === STALE || mySeq !== hostSeq) return false;
      if (answer.status === 401) return rejectSession(), false;
      const found = answer.status === 200 ? entriesOf(answer.body, "applications", applicationEntry) : null;
      if (!found) {
        say(
          hostsStatus,
          answer.status === 403
            ? "Tu cuenta no tiene el permiso para revisar solicitudes de anfitrión."
            : answer.status === 503
              ? "La inscripción de anfitriones todavía no está abierta en este servidor."
              : "No se pudieron cargar las solicitudes. Usa «Actualizar».",
          true
        );
        return false;
      }
      if (view === "PENDING") links.get("hosts").textContent = found.length ? "Anfitriones (" + found.length + ")" : "Anfitriones";
      say(
        hostsStatus,
        found.length
          ? found.length === 1 ? "1 solicitud." : found.length + " solicitudes."
          : view === "PENDING" ? "No hay solicitudes por revisar." : view === "ACTIVE" ? "No hay anfitriones con acceso activo." : "Todavía no hay historial."
      );
      found.forEach(applicationCard);
      return true;
    }

    function applicationCard(a) {
      const who = applicantName(a);
      const item = node("li", null, { class: "application" });
      const facts = node("dl");
      const fact = (term, value) => {
        if (value) facts.append(node("dt", term), node("dd", value));
      };
      fact("Lugar", [clean(a.venueName), clean(a.cityArea)].filter(Boolean).join(" · "));
      fact("Canchas", isWhole(a.playingFields) ? String(a.playingFields) : "");
      fact("Equipos esperados", isWhole(a.expectedTeamCount) ? String(a.expectedTeamCount) : "");
      fact("Fecha prevista", clean(a.expectedWindow));
      fact("Sobre el lugar y su experiencia", clean(a.venueDescription));
      // Applications sent before contact details were required have none: say so, so nobody approves one thinking it can be reached.
      fact("Persona responsable", clean(a.contactName) || "Sin dato");
      fact("Teléfono", clean(a.contactPhone) || "Sin dato");
      fact("Correo", clean(a.contactEmail) || "Sin dato");
      fact("Dirección", clean(a.venueAddress) || "Sin dato");
      fact("Enviada", whenText(a.submittedAt));
      if (a.state === "APPROVED" || a.state === "REJECTED") {
        fact("Decidida", [whenText(a.decidedAt), clean(a.decidedByDisplayName)].filter(Boolean).join(" · "));
        fact("Motivo interno", clean(a.decisionReason));
      }
      fact("Retirada", whenText(a.withdrawnAt));
      if (a.state === "APPROVED") {
        fact(
          "Acceso",
          a.capabilityState === "REVOKED"
            ? "Quitado" + (a.capabilityRevokeReason ? ": " + clean(a.capabilityRevokeReason) : "")
            : a.capabilityState === "CONSUMED"
              ? "Ya creó su competición" + (a.competitionName ? ": " + clean(a.competitionName) : "")
              : "Disponible; todavía no crea su competición"
        );
      }
      const actions = node("div", null, { class: "row" });
      const slot = node("div");
      item.append(node("strong", who), facts, actions, slot);
      hostsList.appendChild(item);

      const action = (label, className, run) => {
        const element = node("button", label, { type: "button", "aria-label": label + ": " + who, ...(className ? { class: className } : {}) });
        element.addEventListener("click", run);
        actions.appendChild(element);
        return element;
      };
      // Rejecting and revoking need a reason, asked for inside the card.
      const askReason = (label, send) => {
        const input = node("input", null, { type: "text", maxlength: "500", autocomplete: "off", "aria-label": "Motivo interno" });
        const confirm = node("button", label, { type: "button", class: "confirm-reason" });
        const cancel = node("button", "Cancelar", { type: "button" });
        confirm.addEventListener("click", () => {
          const reason = input.value.replace(/\s+/g, " ").trim();
          if (!reason) {
            say(hostsMessage, "Escribe el motivo. Solo lo ve el equipo interno.", true);
            return input.focus();
          }
          send(reason);
        });
        cancel.addEventListener("click", () => slot.replaceChildren());
        slot.replaceChildren(node("p", "Motivo interno (obligatorio)", { class: "muted" }), input, row(confirm, cancel));
        input.focus();
      };

      if (a.state === "PENDING") {
        action("Aprobar", "primary", () => {
          if (writing || !window.confirm("¿Aprobar la solicitud de " + who + "?\n\nPodrá crear una competición privada de prueba.")) return;
          decideHost(a, "decide", { decision: "APPROVE" }, "la aprobación de " + who, "Solicitud aprobada: " + who + ".");
        });
        action("Rechazar", "", () =>
          askReason("Confirmar rechazo", (reason) => decideHost(a, "decide", { decision: "REJECT", reason }, "el rechazo de " + who, "Solicitud rechazada: " + who + "."))
        );
      } else if (a.state === "APPROVED" && a.capabilityState !== "REVOKED") {
        action("Quitar acceso", "", () =>
          askReason("Confirmar: quitar acceso", (reason) => decideHost(a, "revoke", { reason }, "el retiro de acceso de " + who, "Acceso quitado: " + who + "."))
        );
      }
    }

    function decideHost(a, operation, payload, label, done) {
      writeOnce(async () => {
        say(hostsMessage, "Guardando…");
        const answer = await postAs(userId, HOSTS_PATH + "/" + encodeURIComponent(a.publicCode) + "/" + operation, payload, mine, () => {
          sending = label;
          return true;
        });
        if (answer === STALE) return;
        sending = "";
        if (answer.kind === "unsent") return say(hostsMessage, "No se envió nada. Vuelve a intentarlo.", true);
        if (answer.status === 401) return rejectSession();
        if (answer.status === 403) return say(hostsMessage, "El servidor no permitió la decisión con tu cuenta (no puedes decidir tu propia solicitud).", true);
        if (answer.status === 400) return say(hostsMessage, "No se guardó: revisa el motivo.", true);
        // Whatever else happened, the list is read again so that what is on screen is what the server holds.
        await loadHosts();
        if (answer.status === 200) return say(hostsMessage, done);
        if (answer.status === 404 || answer.status === 409) return say(hostsMessage, "No se guardó: la solicitud había cambiado. Arriba está como quedó.", true);
        say(hostsMessage, "No se pudo confirmar " + label + ". Mira cómo aparece arriba antes de repetirlo.", true);
      });
    }

    hostViews.forEach((tab, view) =>
      tab.addEventListener("click", () => {
        if (writing) return;
        hostView = view;
        say(hostsMessage, "");
        loadHosts();
      })
    );
    refreshHosts.addEventListener("click", () => {
      if (!writing) loadHosts();
    });

    // ---- access requests: only for whoever governs the product -----------------------------------------------------------------------

    if (classes.includes("PRODUCT_GOVERNANCE")) {
      const accessItem = node("li");
      const accessTab = node("button", "Solicitudes de acceso", { type: "button", id: "tab-access" });
      accessTab.addEventListener("click", () => {
        open("access");
        loadAccess();
      });
      accessItem.appendChild(accessTab);
      list.appendChild(accessItem);
      links.set("access", accessTab);

      const accessBox = node("section", null, { id: "access", class: "card", "aria-labelledby": "access-title" });
      const accessStatus = live("access-status");
      const accessMessage = live("access-message", { tabindex: "-1" });
      const accessList = node("ul", null, { id: "access-list", class: "applications" });
      const accessViews = new Map(
        [["PENDING", "Pendientes"], ["HISTORY", "Historial"]].map(([view, label]) => [view, node("button", label, { type: "button", "data-view": view })])
      );
      const refreshAccess = button("Actualizar", "btn-access-refresh");
      accessBox.append(
        node("h2", "Solicitudes de acceso al portal", { id: "access-title" }),
        node("p", "Personas que piden usar este portal. Al aprobar reciben acceso operativo: no pueden finalizar resultados ni gobernar el producto. Nadie decide su propia solicitud.", { class: "muted" }),
        row(...accessViews.values(), refreshAccess),
        accessStatus,
        accessMessage,
        accessList
      );
      panels.set("access", accessBox);
      let accessView = "PENDING";
      let accessSeq = 0;
      const requestText = (value) => (Number.isNaN(Date.parse(value)) ? "" : dateText(Date.parse(value)));

      async function loadAccess() {
        const view = accessView;
        const mySeq = (accessSeq += 1);
        accessViews.forEach((tab, key) => tab.setAttribute("aria-pressed", String(key === view)));
        accessList.replaceChildren();
        say(accessStatus, "Cargando solicitudes…");
        const answer = await requestAs(userId, ACCESS_REQUESTS_PATH + "/review?view=" + view, mine);
        if (answer === STALE || mySeq !== accessSeq) return false;
        if (answer.status === 401) return rejectSession(), false;
        const found = answer.status === 200 ? entriesOf(answer.body, "requests", requestEntry) : null;
        if (!found) {
          say(
            accessStatus,
            answer.status === 403 ? "Tu cuenta ya no gobierna el producto: no puede revisar solicitudes." : "No se pudieron cargar las solicitudes. Usa «Actualizar».",
            true
          );
          return false;
        }
        if (view === "PENDING") links.get("access").textContent = found.length ? "Solicitudes de acceso (" + found.length + ")" : "Solicitudes de acceso";
        say(
          accessStatus,
          found.length
            ? found.length === 1 ? "1 solicitud." : found.length + " solicitudes."
            : view === "PENDING" ? "No hay solicitudes por revisar." : "Todavía no hay historial."
        );
        found.forEach(requestCard);
        return true;
      }

      function requestCard(r) {
        const who = clean(r.applicantDisplayName) || "Persona sin nombre";
        const item = node("li", null, { class: "application" });
        const facts = node("dl");
        const fact = (term, value) => {
          if (value) facts.append(node("dt", term), node("dd", value));
        };
        fact("Cómo contactarla", clean(r.contact));
        fact("Para qué lo necesita", clean(r.purpose));
        fact("Por cuánto tiempo", clean(r.duration));
        fact("Enviada", requestText(r.submittedAt));
        if (r.state !== "PENDING") {
          fact("Estado", REQUEST_STATES[r.state]);
          fact("Decidida", requestText(r.decidedAt));
          fact("Motivo", clean(r.decisionReason));
        }
        const actions = node("div", null, { class: "row" });
        const slot = node("div");
        item.append(node("strong", who), facts, actions, slot);
        accessList.appendChild(item);
        if (r.state !== "PENDING") return;

        const approve = node("button", "Aprobar", { type: "button", class: "primary", "aria-label": "Aprobar: " + who });
        approve.addEventListener("click", () => {
          if (writing || !window.confirm("¿Aprobar la solicitud de " + who + "?\n\nPodrá usar el portal con acceso operativo.")) return;
          decideAccess(r, { decision: "APPROVE" }, "la aprobación de " + who, "Solicitud aprobada: " + who + ".");
        });
        const reject = node("button", "Rechazar", { type: "button", "aria-label": "Rechazar: " + who });
        reject.addEventListener("click", () => {
          const input = node("input", null, { type: "text", maxlength: "500", autocomplete: "off", "aria-label": "Motivo" });
          const confirm = node("button", "Confirmar rechazo", { type: "button", class: "confirm-reason" });
          const cancel = node("button", "Cancelar", { type: "button" });
          confirm.addEventListener("click", () => {
            const reason = input.value.replace(/\s+/g, " ").trim();
            if (!reason) {
              say(accessMessage, "Escribe el motivo del rechazo.", true);
              return input.focus();
            }
            decideAccess(r, { decision: "REJECT", reason }, "el rechazo de " + who, "Solicitud rechazada: " + who + ".");
          });
          cancel.addEventListener("click", () => slot.replaceChildren());
          slot.replaceChildren(node("p", "Motivo (obligatorio)", { class: "muted" }), input, row(confirm, cancel));
          input.focus();
        });
        actions.append(approve, reject);
      }

      function decideAccess(r, payload, label, done) {
        writeOnce(async () => {
          say(accessMessage, "Guardando…");
          const answer = await postAs(userId, ACCESS_REQUESTS_PATH + "/review/" + encodeURIComponent(r.requestId) + "/decide", payload, mine, () => {
            sending = label;
            return true;
          });
          if (answer === STALE) return;
          sending = "";
          if (answer.kind === "unsent") return say(accessMessage, "No se envió nada. Vuelve a intentarlo.", true);
          if (answer.status === 401) return rejectSession();
          if (answer.status === 403) return say(accessMessage, "El servidor no permitió la decisión con tu cuenta (no puedes decidir tu propia solicitud).", true);
          if (answer.status === 400) return say(accessMessage, "No se guardó: revisa el motivo.", true);
          // Whatever else happened, the list is read again so that what is on screen is what the server holds.
          await loadAccess();
          if (answer.status === 200) return say(accessMessage, done);
          if (answer.status === 404 || answer.status === 409) return say(accessMessage, "No se guardó: la solicitud había cambiado. Arriba está como quedó.", true);
          say(accessMessage, "No se pudo confirmar " + label + ". Mira cómo aparece arriba antes de repetirlo.", true);
        });
      }

      accessViews.forEach((tab, view) =>
        tab.addEventListener("click", () => {
          if (writing) return;
          accessView = view;
          say(accessMessage, "");
          loadAccess();
        })
      );
      refreshAccess.addEventListener("click", () => {
        if (!writing) loadAccess();
      });
      // The number of open requests is shown on the tab from the start, so nobody has to open it to know.
      setTimeout(() => {
        if (mine === epoch && accessView === "PENDING") loadAccess();
      }, 0);
    }

    // ---- wiring -------------------------------------------------------------------------------------------------------------------

    matchSelect.addEventListener("change", () => {
      const next = matches.find((m) => m.id === matchSelect.value) || null;
      if (match && next !== match && typedButUnsaved() && !window.confirm("Hay datos sin guardar de " + matchName(match) + ". ¿Descartarlos?")) {
        matchSelect.value = match.id;
        return;
      }
      selectMatch(next);
    });
    showDone.addEventListener("change", paintChoices);
    refreshMatches.addEventListener("click", () => {
      if (!blockedNow(refreshMatches)) loadMatches();
    });
    addGoal.addEventListener("click", () => {
      if (blockedNow(addGoal) || !roster) return;
      goalRow(null);
      goalsList.lastElementChild.querySelector(".goal-team").focus();
      paint();
    });
    [homeInput, awayInput].forEach((field) => field.addEventListener("input", paint));
    saveButton.addEventListener("click", save);
    finalizeButton.addEventListener("click", finalize);
    reloadButton.addEventListener("click", () => {
      if (!match) return;
      if (homeInput.value !== "" && !window.confirm("Cargar reemplaza lo escrito con lo guardado. ¿Continuar?")) return;
      say(resultMessage, "");
      loadResult();
    });
    checkButton.addEventListener("click", check);
    copyAll.addEventListener("click", () => {
      const emails = emailsToCopy();
      if (emails.length) copyText(emails.join(", "), emails.length === 1 ? "1 correo copiado." : emails.length + " correos copiados.");
    });
    refreshWinners.addEventListener("click", () => {
      if (!writing) loadWinners();
    });

    open("hosts");
    paint();
    byId("gate").hidden = true;
    byId("portal").replaceChildren(nav, ...panels.values());
    loadMatches();
    loadHosts();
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
    button.classList.toggle("leaving", !!leaving);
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
