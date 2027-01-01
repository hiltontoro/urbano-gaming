// URBANO Gaming — URBANO Radar. /radar creates; /radar/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.radar.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Radar-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good. With no good token, a signed-in player who already holds a
// seat in the room (taken on another phone or browser) is asked whether to go on here: nothing moves without a tap.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
//
// The server decides everything (whose turn it is, what a shot found, when time ran out) and never sends the rival's figures
// while the match is on. This page only shows it, and counts down against the server's clock.
//
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish on a page that does not load it.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.radar.v1:";
  var TOKEN_HEADER = "x-radar-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  var SIZE = 8;
  var LETTERS = "ABCDEFGH";
  // The four boats, in the order they are sent: the server numbers them f1 to f4 in that order.
  var BOATS = [
    { kind: "portaaviones", length: 4 },
    { kind: "submarino", length: 3 },
    { kind: "lancha", length: 2 },
    { kind: "velero", length: 2 },
  ];
  var LENGTHS = BOATS.map(function (boat) {
    return boat.length;
  });
  var MISSED_TO_LOSE = 3;
  var GRACE_MS = 1000;
  var PLAY_POLL_MS = 1500;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 250;
  var TIMEOUT_MS = 8000;

  // Every word a person can see or hear, in the two languages of the site. The server answers with codes, worded here.
  var WORDS = {
    es: {
      boats: {
        portaaviones: { name: "Portaaviones", the: "el portaaviones" },
        submarino: { name: "Submarino", the: "el submarino" },
        lancha: { name: "Lancha", the: "la lancha" },
        velero: { name: "Velero", the: "el velero" },
      },
      errors: {
        INVALID_NAME: "Tu nombre de usuario no se puede usar en este juego. Cambialo en tu perfil.",
        NAME_TAKEN: "Ya hay alguien con tu nombre en esta partida. Si sos vos, seguí desde ese teléfono; si no, cambiá tu nombre de usuario en tu perfil.",
        SIGN_IN_REQUIRED: "Iniciá sesión para jugar.",
        PROFILE_INCOMPLETE: "Terminá de crear tu cuenta para jugar.",
        ROOM_FULL: "Esta sala ya está llena.",
        ROOM_NOT_FOUND: "No existe una partida con ese código.",
        ROOM_CLOSED: "Esta sala ya se cerró.",
        INVALID_TOKEN: "Tu lugar en esta partida ya no es válido.",
        PLAYER_NOT_FOUND: "Tu lugar en esta partida ya no es válido.",
        SEAT_NOT_FOUND: "No encontramos tu lugar en esta partida.",
        INVALID_SETUP: "Ese acomodo no es válido. Revisá tus barcos.",
        SETUP_ALREADY_COMMITTED: "Ya habías escondido tus barcos.",
        ALREADY_FIRED: "Ya disparaste en esa casilla.",
        NOT_YOUR_TURN: "Ya no es tu turno.",
        OFFLINE: "Sin conexión. Revisá tu internet e intentalo de nuevo.",
        NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
        UNEXPECTED: "Algo salió mal. Intentalo de nuevo.",
      },
      // What a cell of a board says of itself.
      marks: { "is-miss": "agua", "is-hit": "tocado", "is-found": "barco hundido", "is-ship": "tu barco", "is-theirs": "barco de tu rival" },
      rules: [
        "Cada uno esconde 4 barcos: portaaviones (4 casillas), submarino (3), lancha (2) y velero (2).",
        "Por turnos, disparan a una casilla del otro.",
        "Gana quien hunda primero los 4 barcos.",
        "60 segundos por turno; si dejás pasar 3 seguidos, perdés.",
      ],
      loading: "Cargando…",
      home: "← Volver al inicio",
      offline: "Sin conexión. Reintentando…",
      serverDown: "El servidor no responde. Reintentando…",
      rivalFallback: "tu rival",
      waitingRival: "Esperando rival…",
      you: "Vos",
      overlap: "Ahí choca con otro barco.",
      arranged: "Barcos acomodados. Podés moverlos o continuar.",
      ownBoard: "Tu tablero",
      hiddenTitle: "Barcos escondidos",
      waitingForRival: "Esperando a que {rival} esconda los suyos…",
      hideTitle: "Escondé tus barcos",
      rivalHidden: "{rival} ya escondió los suyos ✓",
      boatToPlace: "Barco a colocar",
      boatLabel: "{boat}, {cells} casillas",
      boatPlaced: ", colocado",
      vertical: "Vertical ↕ (cambiar)",
      horizontal: "Horizontal ↔ (cambiar)",
      arrange: "Acomodar por mí",
      setupHint: "Tocá una casilla para poner el barco. Tocá un barco puesto para quitarlo.",
      ready: "¡Listo!",
      youFired: "Disparaste en {cell}: {result}",
      rivalFired: "{rival} disparó en {cell}: {result}",
      youSank: "¡hundiste {boat}!",
      sankYours: "hundió tu {boat}.",
      hit: "¡tocado!",
      miss: "agua.",
      drawing: "Sorteando quién empieza…",
      drawingSpoken: "Sorteando quién empieza.",
      yourTurn: "Tu turno",
      yourTurnSpoken: "Tu turno.",
      rivalTurn: "Turno de {rival}",
      rivalTurnSpoken: "Turno de {rival}.",
      timeLeft: "Tiempo restante",
      missed: "Dejaste pasar {count} de {max} turnos. A los {max} seguidos perdés.",
      rivalMissed: "{rival} dejó pasar {count} de {max} turnos.",
      rivalBoard: "Tablero de {rival}",
      sunkCount: "Hundidos {count} de {total}",
      legend: "• agua  ·  ✕ tocado  ·  al hundirlo, el barco aparece",
      fireAt: "Disparar en {cell}",
      pickCell: "Elegí una casilla",
      waitTurn: "Esperá tu turno",
      lostCount: "Te hundieron {count} de {total}",
      voided: "Partida anulada: nadie estaba jugando.",
      wonForfeit: "¡Ganaste! {rival} dejó pasar 3 turnos.",
      won: "¡Ganaste!",
      lostForfeit: "Ganó {rival}: dejaste pasar 3 turnos.",
      lost: "Ganó {rival}",
      result: "Resultado",
      series: "Serie",
      rivalHid: "Lo que escondió {rival}",
      rivalBoats: "Barcos de {rival}",
      wantsRematch: "{rival} quiere la revancha.",
      rematchAsked: "Revancha pedida. Esperando a {rival}…",
      rematch: "Revancha",
      create: "Crear partida",
      challenged: "{rival} te retó en URBANO Radar",
      accept: "Aceptar el reto",
      another: "Crear otra partida",
      fullTitle: "Esta sala ya está llena",
      fullHint: "Pedile a tu amigo un enlace nuevo o creá tu partida.",
      signInToContinue: "Si sos uno de los dos, iniciá sesión para seguir tu partida.",
      copyFailed: "No se pudo copiar. Mantené presionado el enlace para copiarlo.",
      copied: "Enlace copiado.",
      createdTitle: "Partida creada",
      share: "Te reto en URBANO Radar: ",
      whatsapp: "Enviar por WhatsApp",
      copyLink: "Copiar enlace",
      startsWhen: "Cuando tu amigo entre, los dos esconden sus barcos.",
      createdSpoken: "Partida creada. Compartí el enlace con tu amigo.",
      hideSpoken: "Escondé tus barcos.",
      leaveNote: "Si tu rival no vuelve, podés salir: esta partida no cuenta.",
      leave: "Salir de la partida",
      seatTitle: "Ya estás en esta partida",
      seatText: "Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.",
      seatTake: "Seguir en este teléfono",
      seatLater: "Ahora no",
      seatStays: "Tu lugar sigue en el otro teléfono",
    },
    en: {
      boats: {
        portaaviones: { name: "Carrier", the: "the carrier" },
        submarino: { name: "Submarine", the: "the submarine" },
        lancha: { name: "Speedboat", the: "the speedboat" },
        velero: { name: "Sailboat", the: "the sailboat" },
      },
      errors: {
        INVALID_NAME: "Your username can't be used in this game. Change it in your profile.",
        NAME_TAKEN: "Someone with your name is already in this game. If that's you, carry on from that phone; if not, change your username in your profile.",
        SIGN_IN_REQUIRED: "Sign in to play.",
        PROFILE_INCOMPLETE: "Finish creating your account to play.",
        ROOM_FULL: "This room is already full.",
        ROOM_NOT_FOUND: "There's no game with that code.",
        ROOM_CLOSED: "This room has already closed.",
        INVALID_TOKEN: "Your seat in this game is no longer valid.",
        PLAYER_NOT_FOUND: "Your seat in this game is no longer valid.",
        SEAT_NOT_FOUND: "We couldn't find your seat in this game.",
        INVALID_SETUP: "That layout isn't valid. Check your boats.",
        SETUP_ALREADY_COMMITTED: "You had already hidden your boats.",
        ALREADY_FIRED: "You already fired at that square.",
        NOT_YOUR_TURN: "It's not your turn anymore.",
        OFFLINE: "No connection. Check your internet and try again.",
        NO_STORAGE: "This browser can't save your seat. Don't close this tab.",
        UNEXPECTED: "Something went wrong. Try again.",
      },
      marks: { "is-miss": "miss", "is-hit": "hit", "is-found": "sunk boat", "is-ship": "your boat", "is-theirs": "your rival's boat" },
      rules: [
        "Each of you hides 4 boats: carrier (4 squares), submarine (3), speedboat (2) and sailboat (2).",
        "Take turns firing at one square of the other's board.",
        "The first to sink all 4 boats wins.",
        "60 seconds per turn; let 3 in a row go by and you lose.",
      ],
      loading: "Loading…",
      home: "← Back to home",
      offline: "No connection. Retrying…",
      serverDown: "The server isn't responding. Retrying…",
      rivalFallback: "your rival",
      waitingRival: "Waiting for a rival…",
      you: "You",
      overlap: "That would overlap another boat.",
      arranged: "Boats placed. You can move them or continue.",
      ownBoard: "Your board",
      hiddenTitle: "Boats hidden",
      waitingForRival: "Waiting for {rival} to hide theirs…",
      hideTitle: "Hide your boats",
      rivalHidden: "{rival} has hidden theirs ✓",
      boatToPlace: "Boat to place",
      boatLabel: "{boat}, {cells} squares",
      boatPlaced: ", placed",
      vertical: "Vertical ↕ (change)",
      horizontal: "Horizontal ↔ (change)",
      arrange: "Place them for me",
      setupHint: "Tap a square to place the boat. Tap a placed boat to take it off.",
      ready: "Ready!",
      youFired: "You fired at {cell}: {result}",
      rivalFired: "{rival} fired at {cell}: {result}",
      youSank: "you sank {boat}!",
      sankYours: "sank your {boat}.",
      hit: "hit!",
      miss: "miss.",
      drawing: "Drawing who goes first…",
      drawingSpoken: "Drawing who goes first.",
      yourTurn: "Your turn",
      yourTurnSpoken: "Your turn.",
      rivalTurn: "{rival}'s turn",
      rivalTurnSpoken: "{rival}'s turn.",
      timeLeft: "Time left",
      missed: "You let {count} of {max} turns go by. Let {max} in a row go by and you lose.",
      rivalMissed: "{rival} let {count} of {max} turns go by.",
      rivalBoard: "{rival}'s board",
      sunkCount: "{count} of {total} sunk",
      legend: "• miss  ·  ✕ hit  ·  a sunk boat shows up",
      fireAt: "Fire at {cell}",
      pickCell: "Pick a square",
      waitTurn: "Wait for your turn",
      lostCount: "You lost {count} of {total}",
      voided: "Game cancelled: nobody was playing.",
      wonForfeit: "You won! {rival} let 3 turns go by.",
      won: "You won!",
      lostForfeit: "{rival} won: you let 3 turns go by.",
      lost: "{rival} won",
      result: "Result",
      series: "Series",
      rivalHid: "What {rival} hid",
      rivalBoats: "{rival}'s boats",
      wantsRematch: "{rival} wants a rematch.",
      rematchAsked: "Rematch requested. Waiting for {rival}…",
      rematch: "Rematch",
      create: "Create game",
      challenged: "{rival} challenged you to URBANO Radar",
      accept: "Accept the challenge",
      another: "Create another game",
      fullTitle: "This room is already full",
      fullHint: "Ask your friend for a new link or create your own game.",
      signInToContinue: "If you are one of the two players, sign in to continue your game.",
      copyFailed: "Couldn't copy. Press and hold the link to copy it.",
      copied: "Link copied.",
      createdTitle: "Game created",
      share: "I challenge you to URBANO Radar: ",
      whatsapp: "Send by WhatsApp",
      copyLink: "Copy link",
      startsWhen: "When your friend joins, you both hide your boats.",
      createdSpoken: "Game created. Share the link with your friend.",
      hideSpoken: "Hide your boats.",
      leaveNote: "If your rival doesn't come back, you can leave: this game doesn't count.",
      leave: "Leave the game",
      seatTitle: "You are already in this game",
      seatText: "Your seat is on another phone or browser. If you continue here, the other one stops working.",
      seatTake: "Continue on this phone",
      seatLater: "Not now",
      seatStays: "Your seat stays on the other phone",
    },
  };
  // The seat or the room is gone: say so and offer to start another game.
  var TERMINAL = { INVALID_TOKEN: true, ROOM_CLOSED: true, ROOM_NOT_FOUND: true, PLAYER_NOT_FOUND: true };
  // The game moved on while the command travelled: reading the room again explains it better than a message.
  var QUIET = { STALE_MATCH: true, MATCH_IN_PROGRESS: true, NOT_READY: true, NOT_PLAYING: true };

  var app = {
    code: null,
    token: null,
    view: null,
    offset: 0, // server time minus this device's monotonic timer
    gone: false,
    reading: false,
    readAgain: false,
    question: null, // {behind, side} while «Ya estás en esta partida» is up
    busy: null,
    unsure: null, // when an answer to a command was lost: it may have been taken, so leaving is not offered until a later read
    draft: null, // {match, cells: [per figure: list of cells or null], piece, vertical}
    target: null, // {row, col}: the cell chosen and not yet fired at
    signature: null,
    screen: null,
    pollTimer: null,
    bannerTimer: null,
    before: null, // builds the screen that stands instead of the room, so that it can be built again
    beforeHome: false, // whether that screen offers the way back to the site
    here: null, // shows what the link says again, when it may give way to «Ya estás en esta partida»
    stays: false, // that screen is the note that one's own seat is on the other phone
    prompts: false, // whether that screen asks someone signed out to sign in
    signedOut: false,
    asked: 0, // the latest question about a seat: an older answer is dropped
    notices: 0, // account notices heard: an answer that travelled across one is asked for again
    who: undefined, // the account the latest notice was about (null: signed out)
    declined: false, // «Ahora no»: a notice about the same account does not ask again
    notice: null, // the code of the message on the banner
    retrying: null, // the code behind the reconnecting line
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

  // ------------------------------------------------------------------ words

  function i18n() {
    return typeof UrbanoI18n === "undefined" ? null : UrbanoI18n;
  }

  function words() {
    var module = i18n();
    return (module && WORDS[module.getLang()]) || WORDS.es;
  }

  /** A sentence in the chosen language. What goes into it (a username) is put in as it is, never read as part of it. */
  function t(key, values) {
    return words()[key].replace(/\{(\w+)\}/g, function (whole, name) {
      return values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole;
    });
  }

  function messageOf(code) {
    var errors = words().errors;
    return errors[code] || errors.UNEXPECTED;
  }

  // ------------------------------------------------------------------ small tools

  /** Builds an element. Strings among the children become text nodes: nothing here is ever parsed as HTML. */
  function el(tag, props) {
    var node = doc.createElement(tag);
    for (var key in props || {}) {
      var value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "on") for (var event in value) node.addEventListener(event, value[event]);
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (one) {
        append(node, one);
      });
    } else if (typeof child === "object") node.appendChild(child);
    else node.appendChild(doc.createTextNode(String(child)));
  }

  function monotonic() {
    return root.performance && root.performance.now ? root.performance.now() : Date.now();
  }
  function serverTime() {
    return monotonic() + app.offset;
  }

  function savedToken(code) {
    try {
      return root.localStorage.getItem(STORE_PREFIX + code) || memory[code] || null;
    } catch (e) {
      return memory[code] || null;
    }
  }
  function saveToken(code, token) {
    memory[code] = token;
    try {
      root.localStorage.setItem(STORE_PREFIX + code, token);
      return true;
    } catch (e) {
      return false;
    }
  }
  function forgetToken(code) {
    delete memory[code];
    try {
      root.localStorage.removeItem(STORE_PREFIX + code);
    } catch (e) {
      // nothing was stored
    }
  }

  /** Resolves to {status, body}; status 0 means the server was not reached. */
  function api(method, path, body, account) {
    var headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (account) headers.Authorization = "Bearer " + account;
    if (app.token) headers[TOKEN_HEADER] = app.token;
    var abort = typeof root.AbortController === "function" ? new root.AbortController() : null;
    var timer = abort
      ? root.setTimeout(function () {
          abort.abort();
        }, TIMEOUT_MS)
      : null;
    return root
      .fetch(path, {
        method: method,
        headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        signal: abort ? abort.signal : undefined,
      })
      .then(function (response) {
        return response.json().then(
          function (json) {
            return { status: response.status, body: json || {} };
          },
          function () {
            return { status: response.status, body: {} };
          }
        );
      })
      .catch(function () {
        return { status: 0, body: {} };
      })
      .then(function (result) {
        if (timer) root.clearTimeout(timer);
        return result;
      });
  }

  function errorOf(result) {
    return result.status === 0 ? "OFFLINE" : result.body.error || "UNEXPECTED";
  }

  function notify(code) {
    var banner = doc.getElementById("status-banner");
    app.notice = code;
    banner.textContent = messageOf(code);
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      app.notice = null;
      banner.hidden = true;
    }, 5000);
  }

  function setRetrying(code) {
    app.retrying = code || null;
    var line = doc.getElementById("offline");
    line.textContent = !code ? "" : t(code === "OFFLINE" ? "offline" : "serverDown");
    line.hidden = !code;
  }

  function announce(text) {
    doc.getElementById("announce").textContent = text;
  }

  // ------------------------------------------------------------------ shared pieces

  function title(text) {
    var mark = el("img", { class: "radar-mark", src: "/radar-mark.svg", alt: "" });
    return el("h2", { tabindex: "-1", "data-heading": true, "data-focus": "heading" }, mark, " ", text);
  }
  function card(extra) {
    var section = el("section", { class: "card" + (extra ? " " + extra : "") });
    for (var i = 1; i < arguments.length; i++) append(section, arguments[i]);
    return section;
  }
  function hint(text) {
    return el("p", { class: "hint" }, text);
  }
  function button(text, kind, onClick, extra) {
    var props = { type: "button", class: kind + " wide", on: { click: onClick } };
    for (var key in extra || {}) props[key] = extra[key];
    return el("button", props, text);
  }

  /** `home` puts the way back to the site above the screen: never while a game is being set up or played. */
  function show(node, home) {
    main.textContent = "";
    if (home) main.appendChild(el("a", { class: "back-link ug-back", href: "/" }, t("home")));
    main.appendChild(node);
  }

  function focusHeading() {
    var heading = main.querySelector("[data-heading]");
    if (heading) heading.focus({ preventScroll: true });
  }
  function focusKey() {
    var active = doc.activeElement;
    return active && main.contains(active) ? active.getAttribute("data-focus") : null;
  }
  /** After a screen is rebuilt, the focus goes back to what had it. */
  function refocus(key) {
    if (!key) return;
    var again = main.querySelector('[data-focus="' + key.replace(/["\\]/g, "") + '"]');
    if (again && !again.disabled) again.focus({ preventScroll: true });
    else focusHeading();
  }

  /** A screen that stands instead of the room. `draw` builds it, now and again if the language or the account changes. */
  function showBefore(draw, noHome) {
    var held = main.contains(doc.activeElement);
    app.before = draw;
    app.beforeHome = !noHome;
    app.here = null;
    app.question = null;
    app.stays = false;
    app.prompts = false;
    app.signature = null;
    app.screen = null; // the room drawn next is met for the first time: nothing to announce about it
    show(draw(), app.beforeHome);
    if (held) focusHeading();
  }

  /** The same screen built again: a half-typed code and the focus stay. */
  function redraw() {
    var field = doc.getElementById("rs-code");
    var typed = field ? field.value : "";
    var key = focusKey();
    show(app.before(), app.beforeHome);
    field = doc.getElementById("rs-code");
    if (field && typed) field.value = typed;
    refocus(key);
  }

  function player(view, side) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].side === side) return view.players[i];
    return null;
  }
  function rivalSide(view) {
    return view.you === "HOME" ? "AWAY" : "HOME";
  }
  function rivalName(view) {
    var rival = player(view, rivalSide(view));
    return rival ? rival.displayName : t("rivalFallback");
  }

  /** Home on the left in red, visitor on the right in blue. */
  function arena(home, away, you, winner) {
    function side(which, name) {
      return el(
        "div",
        {
          class: "duel-side " + (which === "HOME" ? "duel-home" : "duel-away") + (away === null && which === "AWAY" ? " ghost" : ""),
          "data-you": you === which,
          "data-won": winner === which,
        },
        el("span", { class: "name" }, name === null ? t("waitingRival") : name)
      );
    }
    return el("div", { class: "duel-arena" }, side("HOME", home), el("span", { class: "duel-vs" }, "vs"), side("AWAY", away));
  }
  function roomArena(view, winner) {
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return arena(home ? home.displayName : "", away ? away.displayName : null, view.you, winner);
  }

  // ------------------------------------------------------------------ the boats

  // Each boat seen from above, bow to the right, 100 units per cell. Drawn for this game: [class, path].
  var SVG_NS = "http://www.w3.org/2000/svg";
  var ART = {
    portaaviones: [
      ["hull", "M8 24 L46 16 H322 L393 41 Q399 50 393 59 L322 84 H46 L8 76 Z"],
      ["dash", "M36 58 H340"],
      ["deck", "M114 32 L98 29 L86 19 H80 L86 29 H76 L72 24 H69 L71 32 L69 40 H72 L76 35 H86 L80 45 H86 L98 35 Z"],
      ["deck", "M180 32 L164 29 L152 19 H146 L152 29 H142 L138 24 H135 L137 32 L135 40 H138 L142 35 H152 L146 45 H152 L164 35 Z"],
      ["deck", "M236 66 H290 Q298 66 298 72 V80 H228 V72 Q228 66 236 66 Z"],
    ],
    submarino: [
      ["hull", "M44 36 L10 14 H30 L68 32 Z M44 64 L10 86 H30 L68 68 Z"],
      ["hull", "M14 50 Q20 30 66 28 H232 Q284 30 294 50 Q284 70 232 72 H66 Q20 70 14 50 Z"],
      ["deck", "M128 50 a40 14 0 1 0 80 0 a40 14 0 1 0 -80 0 Z"],
      ["line", "M180 50 H198 M6 38 V62"],
    ],
    lancha: [
      ["deck", "M0 40 H12 V60 H0 Z"],
      ["hull", "M10 24 H112 Q168 27 195 50 Q168 73 112 76 H10 Q6 50 10 24 Z"],
      ["deck", "M52 36 H94 Q100 36 100 42 V58 Q100 64 94 64 H52 Q46 64 46 58 V42 Q46 36 52 36 Z"],
      ["line", "M116 32 Q144 50 116 68"],
    ],
    velero: [
      ["hull", "M8 50 Q34 24 104 25 Q168 30 196 50 Q168 70 104 75 Q34 76 8 50 Z"],
      ["sail", "M112 50 Q76 8 26 28 Q74 30 112 50 Z"],
      ["sail", "M112 50 H182 Q146 26 112 50 Z"],
      ["line", "M112 50 L26 28"],
      ["deck", "M105 50 a7 7 0 1 0 14 0 a7 7 0 1 0 -14 0 Z"],
    ],
  };

  /** Which boat a figure is: by its size, and for the two small ones by its number. */
  function boatOf(form) {
    if (form.cells.length === 4) return BOATS[0];
    if (form.cells.length === 3) return BOATS[1];
    return form.formId === "f4" ? BOATS[3] : BOATS[2];
  }
  function boatWords(boat) {
    return words().boats[boat.kind];
  }

  function boatArt(kind, length, vertical) {
    var svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", vertical ? "0 0 100 " + length * 100 : "0 0 " + length * 100 + " 100");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    var group = doc.createElementNS(SVG_NS, "g");
    if (vertical) group.setAttribute("transform", "translate(100 0) rotate(90)");
    ART[kind].forEach(function (part) {
      var path = doc.createElementNS(SVG_NS, "path");
      path.setAttribute("class", part[0]);
      path.setAttribute("d", part[1]);
      group.appendChild(path);
    });
    svg.appendChild(group);
    return svg;
  }

  /** A boat lying over its cells of a board. `tone` says whose and how it stands. */
  function boatOn(form, tone) {
    var boat = boatOf(form);
    var rows = form.cells.map(function (c) {
      return c.row;
    });
    var cols = form.cells.map(function (c) {
      return c.col;
    });
    var row = Math.min.apply(null, rows);
    var col = Math.min.apply(null, cols);
    var vertical = Math.max.apply(null, rows) > row;
    var length = form.cells.length;
    var holder = el("span", { class: "boat " + tone, "aria-hidden": "true", "data-boat": boat.kind });
    // Line 1 of the grid holds the letters and the numbers, so cell (0, 0) starts at line 2.
    holder.style.gridRow = row + 2 + " / " + (row + 2 + (vertical ? length : 1));
    holder.style.gridColumn = col + 2 + " / " + (col + 2 + (vertical ? 1 : length));
    holder.appendChild(boatArt(boat.kind, length, vertical));
    return holder;
  }

  // ------------------------------------------------------------------ the board

  function cellName(row, col) {
    return LETTERS.charAt(col) + (row + 1);
  }
  function keyOf(row, col) {
    return row * SIZE + col;
  }
  function cellSet(forms) {
    var set = {};
    (forms || []).forEach(function (form) {
      (form.cells || form).forEach(function (c) {
        set[keyOf(c.row, c.col)] = true;
      });
    });
    return set;
  }

  // A sunk boat shows itself, so its cells carry no mark.
  var MARKS = { "is-miss": "•", "is-hit": "✕" };

  /**
   * An 8×8 board. `look(row, col)` names the classes of a cell; `tap` (optional) makes the cells it accepts into buttons.
   * `boats` (optional) are drawn over their cells, as [{form, tone}].
   */
  function board(label, look, tap, small, boats) {
    var grid = el("div", { class: "board" + (small ? " small" : ""), role: "group", "aria-label": label });
    grid.appendChild(el("span", { class: "axis", "aria-hidden": "true" }));
    for (var c = 0; c < SIZE; c++) grid.appendChild(el("span", { class: "axis", "aria-hidden": "true" }, LETTERS.charAt(c)));
    for (var r = 0; r < SIZE; r++) {
      grid.appendChild(el("span", { class: "axis", "aria-hidden": "true" }, r + 1));
      for (var col = 0; col < SIZE; col++) grid.appendChild(cell(r, col, look(r, col), tap));
    }
    (boats || []).forEach(function (one) {
      grid.appendChild(boatOn(one.form, one.tone));
    });
    return grid;
  }

  function cell(row, col, classes, tap) {
    var mark = "";
    var said = [];
    var spokenOf = words().marks;
    classes.forEach(function (name) {
      if (MARKS[name]) mark = MARKS[name];
      if (spokenOf[name]) said.push(spokenOf[name]);
    });
    var label = cellName(row, col) + (said.length ? ", " + said.join(", ") : "");
    var handler = tap ? tap(row, col) : null;
    if (!tap) return el("span", { class: "cell " + classes.join(" "), role: "img", "aria-label": label }, mark);
    return el(
      "button",
      {
        type: "button",
        class: classes.join(" "),
        "aria-label": label,
        "data-focus": "cell-" + row + "-" + col,
        disabled: !handler,
        on: handler ? { click: handler } : null,
      },
      mark
    );
  }

  // ------------------------------------------------------------------ hiding the figures

  function draftFor(number) {
    if (!app.draft || app.draft.match !== number) app.draft = { match: number, cells: [null, null, null, null], piece: 0, vertical: false };
    return app.draft;
  }

  /** The cells of a figure starting at (row, col), pushed back inside the board if it would stick out. */
  function span(row, col, length, vertical) {
    var cells = [];
    var startRow = vertical ? Math.min(row, SIZE - length) : row;
    var startCol = vertical ? col : Math.min(col, SIZE - length);
    for (var i = 0; i < length; i++) cells.push({ row: startRow + (vertical ? i : 0), col: startCol + (vertical ? 0 : i) });
    return cells;
  }

  function fits(draft, piece, cells) {
    var taken = cellSet(
      draft.cells.filter(function (other, i) {
        return other && i !== piece;
      })
    );
    return cells.every(function (c) {
      return !taken[keyOf(c.row, c.col)];
    });
  }

  function firstFree(draft) {
    for (var i = 0; i < LENGTHS.length; i++) if (!draft.cells[i]) return i;
    return draft.piece;
  }

  function tapSetup(draft, row, col) {
    // A tap on a figure already there picks it up again.
    for (var i = 0; i < draft.cells.length; i++) {
      if (draft.cells[i] && cellSet([draft.cells[i]])[keyOf(row, col)]) {
        draft.cells[i] = null;
        draft.piece = i;
        return render();
      }
    }
    var cells = span(row, col, LENGTHS[draft.piece], draft.vertical);
    if (!fits(draft, draft.piece, cells)) {
      announce(t("overlap"));
      return;
    }
    draft.cells[draft.piece] = cells;
    draft.piece = firstFree(draft);
    render();
  }

  /** A random layout: longest first, tried again on overlap. The server checks whatever is sent. */
  function arrange(draft) {
    draft.cells = [null, null, null, null];
    for (var i = 0; i < LENGTHS.length; i++) {
      for (var attempt = 0; attempt < 500 && !draft.cells[i]; attempt++) {
        var cells = span(Math.floor(Math.random() * SIZE), Math.floor(Math.random() * SIZE), LENGTHS[i], Math.random() < 0.5);
        if (fits(draft, i, cells)) draft.cells[i] = cells;
      }
    }
    render();
    announce(t("arranged"));
  }

  /** While leaving costs nothing, whoever is left waiting may go: a game that never started is recorded nowhere. */
  function leaveBlock() {
    if (app.unsure !== null) return null;
    return el("div", { class: "leave" }, hint(t("leaveNote")), button(t("leave"), "btn-ghost", leaveGame, { "data-focus": "leave", disabled: !!app.busy }));
  }

  function renderSetup(view) {
    var match = view.match;
    if (match.yourForms) {
      var mine = cellSet(match.yourForms);
      return card(
        "card-glow",
        title(t("hiddenTitle")),
        roomArena(view),
        el("div", { class: "submitted-note", role: "status" }, t("waitingForRival", { rival: rivalName(view) })),
        board(
          t("ownBoard"),
          function (row, col) {
            return mine[keyOf(row, col)] ? ["is-ship"] : [];
          },
          null,
          false,
          match.yourForms.map(function (form) {
            return { form: form, tone: "boat-own" };
          })
        )
        // No way out from here: the rival's «¡Listo!» starts the turns, and turns let go by lose.
      );
    }
    var draft = draftFor(match.number);
    var placed = cellSet(draft.cells.filter(Boolean));
    var rival = player(view, rivalSide(view));
    var complete = draft.cells.every(Boolean);
    return card(
      "card-glow",
      title(t("hideTitle")),
      roomArena(view),
      rival && rival.ready ? el("div", { class: "submitted-note", role: "status" }, t("rivalHidden", { rival: rival.displayName })) : null,
      el(
        "div",
        { class: "pieces", role: "radiogroup", "aria-label": t("boatToPlace") },
        BOATS.map(function (boat, i) {
          var picture = boatArt(boat.kind, boat.length, false);
          picture.setAttribute("width", boat.length * 17);
          picture.setAttribute("height", 17);
          var name = boatWords(boat).name;
          return el(
            "button",
            {
              type: "button",
              // `tile`: keeps siteShell.css from padding it down to a word button.
              class: "btn-secondary tile",
              role: "radio",
              "aria-checked": draft.piece === i ? "true" : "false",
              "aria-label": t("boatLabel", { boat: name, cells: boat.length }) + (draft.cells[i] ? t("boatPlaced") : ""),
              "data-focus": "piece-" + i,
              on: {
                click: function () {
                  draft.piece = i;
                  render();
                },
              },
            },
            picture,
            el("span", { class: "boat-name" + (draft.cells[i] ? " placed" : ""), "aria-hidden": "true" }, name),
            draft.cells[i] ? el("span", { class: "tick", "aria-hidden": "true" }, "✓") : null
          );
        })
      ),
      el(
        "div",
        { class: "tools" },
        button(
          t(draft.vertical ? "vertical" : "horizontal"),
          "btn-secondary",
          function () {
            draft.vertical = !draft.vertical;
            render();
          },
          { "data-focus": "turn-piece" }
        ),
        button(
          t("arrange"),
          "btn-secondary",
          function () {
            arrange(draft);
          },
          { "data-focus": "arrange" }
        )
      ),
      board(
        t("ownBoard"),
        function (row, col) {
          return placed[keyOf(row, col)] ? ["is-ship"] : [];
        },
        function (row, col) {
          return function () {
            tapSetup(draft, row, col);
          };
        },
        false,
        draft.cells
          .map(function (cells, i) {
            return cells ? { form: { formId: "f" + (i + 1), cells: cells }, tone: "boat-own" } : null;
          })
          .filter(Boolean)
      ),
      hint(t("setupHint")),
      button(
        t("ready"),
        "btn-primary",
        function () {
          command("setup", "/api/radar/room/setup", {
            matchNumber: match.number,
            forms: draft.cells.map(function (cells, i) {
              return { formId: "f" + (i + 1), cells: cells };
            }),
          });
        },
        { disabled: !complete || app.busy === "setup", "data-focus": "ready" }
      ),
      leaveBlock()
    );
  }

  // ------------------------------------------------------------------ playing

  function shotsBy(view, side) {
    var map = {};
    view.match.shots.forEach(function (shot) {
      if (shot.side === side) map[keyOf(shot.row, shot.col)] = shot.result;
    });
    return map;
  }

  /** How a cell of the board that `shooter` fires at looks, apart from any figure drawn on it. */
  function shotClasses(shots, found, row, col) {
    var key = keyOf(row, col);
    if (found[key]) return ["is-found"];
    if (!shots[key]) return [];
    return [shots[key] === "MISS" ? "is-miss" : "is-hit"];
  }

  function started(view) {
    return serverTime() >= view.match.turnOpensAt;
  }

  function lastShotText(view) {
    var shot = view.match.shots[view.match.shots.length - 1];
    if (!shot) return null;
    var found = null;
    if (shot.result === "SUNK") {
      var sunk = view.match.found[shot.side].filter(function (form) {
        return cellSet([form])[keyOf(shot.row, shot.col)];
      })[0];
      var boat = boatWords(boatOf(sunk));
      found = shot.side === view.you ? t("youSank", { boat: boat.the }) : t("sankYours", { boat: boat.name.toLowerCase() });
    }
    return t(shot.side === view.you ? "youFired" : "rivalFired", {
      rival: rivalName(view),
      cell: cellName(shot.row, shot.col),
      result: found || t(shot.result === "HIT" ? "hit" : "miss"),
    });
  }

  function renderPlay(view) {
    var match = view.match;
    var mine = match.turn === view.you && started(view);
    var myShots = shotsBy(view, view.you);
    var myFound = cellSet(match.found[view.you]);
    var theirShots = shotsBy(view, rivalSide(view));
    var theirFound = cellSet(match.found[rivalSide(view)]);
    var own = cellSet(match.yourForms);
    var target = app.target && !myShots[keyOf(app.target.row, app.target.col)] ? app.target : null;
    var missed = match.missed[view.you];
    var theirMissed = match.missed[rivalSide(view)];
    var last = lastShotText(view);
    var rival = rivalName(view);

    return card(
      "card-glow",
      el(
        "h2",
        { class: "turn" + (mine ? " mine" : ""), tabindex: "-1", "data-heading": true, "data-focus": "heading", "data-opening": !started(view) },
        !started(view) ? t("drawing") : mine ? t("yourTurn") : t("rivalTurn", { rival: rival })
      ),
      el("div", { class: "clock", id: "radar-clock", role: "timer", "aria-label": t("timeLeft") }),
      last ? el("div", { class: "submitted-note", role: "status" }, last) : null,
      missed
        ? el("div", { class: "warning", role: "status" }, t("missed", { count: missed, max: MISSED_TO_LOSE }))
        : theirMissed
          ? hint(t("rivalMissed", { rival: rival, count: theirMissed, max: MISSED_TO_LOSE }))
          : null,
      el(
        "div",
        { class: "meta" },
        el("span", {}, t("rivalBoard", { rival: rival })),
        el("span", {}, t("sunkCount", { count: match.found[view.you].length, total: LENGTHS.length }))
      ),
      board(
        t("rivalBoard", { rival: rival }),
        function (row, col) {
          var classes = shotClasses(myShots, myFound, row, col);
          if (target && target.row === row && target.col === col) classes.push("is-selected");
          return classes;
        },
        function (row, col) {
          if (!mine || myShots[keyOf(row, col)] || app.busy) return null;
          return function () {
            app.target = { row: row, col: col };
            render();
          };
        },
        false,
        match.found[view.you].map(function (form) {
          return { form: form, tone: "boat-sunk" };
        })
      ),
      el("p", { class: "legend" }, t("legend")),
      button(
        target ? t("fireAt", { cell: cellName(target.row, target.col) }) : t(mine ? "pickCell" : "waitTurn"),
        "btn-primary",
        function () {
          app.target = null;
          command("fire", "/api/radar/room/fire", { matchNumber: match.number, row: target.row, col: target.col });
        },
        { disabled: !mine || !target || app.busy === "fire", "data-focus": "fire" }
      ),
      el(
        "div",
        { class: "meta" },
        el("span", {}, t("ownBoard")),
        el("span", {}, t("lostCount", { count: match.found[rivalSide(view)].length, total: LENGTHS.length }))
      ),
      board(
        t("ownBoard"),
        function (row, col) {
          var classes = shotClasses(theirShots, theirFound, row, col);
          if (own[keyOf(row, col)]) classes.unshift("is-ship");
          return classes;
        },
        null,
        true,
        match.yourForms.map(function (form) {
          var lost = form.cells.every(function (c) {
            return theirFound[keyOf(c.row, c.col)];
          });
          return { form: form, tone: lost ? "boat-lost" : "boat-own" };
        })
      )
    );
  }

  // ------------------------------------------------------------------ the result

  function verdictOf(view) {
    var match = view.match;
    if (match.status === "VOIDED") return { tone: "tone-neutral", text: t("voided") };
    var forfeit = match.endReason === "FORFEIT";
    var rival = rivalName(view);
    if (match.winner === view.you) {
      return { tone: "exp-celebrate", text: forfeit ? t("wonForfeit", { rival: rival }) : t("won") };
    }
    return { tone: "tone-neutral", text: t(forfeit ? "lostForfeit" : "lost", { rival: rival }) };
  }

  function renderResult(view) {
    var match = view.match;
    var verdict = verdictOf(view);
    var me = player(view, view.you);
    var rival = player(view, rivalSide(view));
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    var myShots = shotsBy(view, view.you);
    var myFound = cellSet(match.found[view.you]);
    var theirForms = cellSet(match.rivalForms);
    return card(
      // Gold is for a winner: a game nobody won keeps the purple glow.
      match.winner ? "card-gold ug-win" : "card-glow",
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, t("result")),
      roomArena(view, match.winner),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, t("series")), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      match.rivalForms
        ? [
            el("div", { class: "meta" }, el("span", {}, t("rivalHid", { rival: rivalName(view) }))),
            board(
              t("rivalBoats", { rival: rivalName(view) }),
              function (row, col) {
                var classes = shotClasses(myShots, myFound, row, col);
                if (theirForms[keyOf(row, col)]) classes.unshift("is-theirs");
                return classes;
              },
              null,
              true,
              match.rivalForms.map(function (form) {
                var sunk = form.cells.every(function (c) {
                  return myFound[keyOf(c.row, c.col)];
                });
                return { form: form, tone: sunk ? "boat-sunk" : "boat-own" };
              })
            ),
          ]
        : null,
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, t("wantsRematch", { rival: rival.displayName })) : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, t("rematchAsked", { rival: rival.displayName }))
        : button(
            t("rematch"),
            "btn-primary",
            function () {
              command("rematch", "/api/radar/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "radar", token: app.token, current: "radar", code: app.code, match: match.number, rival: rival.displayName })
        : null
    );
  }

  // ------------------------------------------------------------------ before the room

  /** Where a seat is taken: who plays (public/playGate.js) and, with an account, the button. */
  function seatForm(action, submitText, run) {
    var submit = el("button", { type: "submit", class: "btn-primary wide" }, submitText);
    var form = el("form", { novalidate: true, "data-form": action }, root.PlayGate.block(submit), submit);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      run(submit);
    });
    return form;
  }

  function rules() {
    return el(
      "ul",
      { class: "rules" },
      words().rules.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  function startCreate() {
    showBefore(function () {
      return card(
        "card-glow",
        title("URBANO Radar"),
        root.OtroJuego ? root.OtroJuego.intro("radar") : null,
        root.RoomShare.codeEntry(),
        rules(),
        seatForm("create", t("create"), create)
      );
    });
  }

  function roomPath() {
    return "/api/radar/rooms/" + encodeURIComponent(app.code);
  }

  /** Creating, joining and moving a seat carry the account: the server takes the player's name from it. */
  function asPlayer(path, body) {
    return root.PlayGate.token()
      .then(function (account) {
        return api("POST", path, body, account);
      })
      .then(function (result) {
        if (result.status === 401 || result.status === 403) root.PlayGate.refresh();
        return result;
      });
  }

  function takeSeat(submit, path, onError) {
    if (app.busy) return;
    if (!root.PlayGate.signedIn()) return root.PlayGate.open();
    app.busy = "enter";
    submit.disabled = true;
    var sentAt = monotonic();
    asPlayer(path, {}).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) {
        if (path === "/api/radar/rooms" && root.OtroJuego) root.OtroJuego.created("radar", result.body.state.code);
        return enter(result.body, sentAt);
      }
      onError(errorOf(result));
    });
  }

  function create(submit) {
    takeSeat(submit, "/api/radar/rooms", notify);
  }

  function join(submit) {
    takeSeat(submit, roomPath() + "/join", function (code) {
      if (code === "ROOM_FULL" || code === "NAME_TAKEN") {
        // Another tab of this browser may have taken the seat.
        if (savedToken(app.code)) return resume();
        // Or the seat is this account's own, taken on another phone.
        if (code === "ROOM_FULL") return offerIfMine(renderFull, renderFull);
        return offerIfMine(app.here, function () {
          notify(code);
        });
      }
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.code = body.state.code;
    app.token = body.token;
    app.gone = false;
    app.view = null; // a seat just taken: there is no older picture to compare with
    app.here = app.question = null;
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    root.history.replaceState(null, "", "/radar/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  /** What the link of an open room says. `held` is the account's seat there when it has just turned that seat down. */
  function invitation(challenger) {
    return function (held) {
      // The creator's own name must not come back as somebody's challenge.
      if (held === "HOME") return showStays(challenger);
      showInvite(challenger);
    };
  }

  /** The invitation of an open room. */
  function showInvite(challenger) {
    var form;
    showBefore(function () {
      form = seatForm("join", t("accept"), join);
      return card("card-glow", title(t("challenged", { rival: challenger })), arena(challenger, t("you"), null, null), rules(), form);
    });
    app.here = invitation(challenger);
    if (root.OtroJuego) root.OtroJuego.join(app.code, form);
  }

  /** The creator's own open room, on a phone that did not take the seat. */
  function showStays(challenger) {
    showBefore(function () {
      return card("", title(t("seatStays")), newGame());
    });
    app.here = invitation(challenger);
    app.stays = true;
  }

  /** A link with no seat kept on this phone. The account may hold one all the same, so that is asked before inviting. */
  function openLink() {
    var notices = app.notices;
    Promise.all([api("GET", roomPath()), mySeat()]).then(function (answers) {
      var result = answers[0];
      var side = answers[1];
      if (result.status !== 200) {
        var code = errorOf(result);
        if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
        setRetrying(code);
        root.setTimeout(openLink, RETRY_MS);
        return;
      }
      setRetrying(null);
      var behind = result.body.open ? invitation(result.body.challenger) : renderFull;
      // Who is signed in may have changed while these travelled: show the link, and ask for whoever it is now.
      if (notices !== app.notices) {
        behind();
        return offerIfMine(behind);
      }
      if (side) offerSeat(behind, side);
      else behind();
    });
  }

  function newGame() {
    return el("a", { class: "btn-primary wide", href: "/radar" }, t("another"));
  }
  /** A link that may be one's own game, opened signed out: signing in is what lets the page ask about the seat. */
  function signInToRecover() {
    return app.signedOut ? [hint(t("signInToContinue")), root.PlayGate.block(null)] : null;
  }
  function renderFull() {
    showBefore(function () {
      return card("", title(t("fullTitle")), hint(t("fullHint")), signInToRecover(), newGame());
    });
    app.here = renderFull;
    app.prompts = true;
  }
  function showGone(code) {
    var seatRefused = code === "INVALID_TOKEN" || code === "PLAYER_NOT_FOUND";
    showBefore(function () {
      return card("", title(messageOf(code)), seatRefused ? signInToRecover() : null, newGame());
    });
    if (!seatRefused) return;
    app.here = function () {
      showGone(code);
    };
    app.prompts = true;
  }
  function leave(code) {
    app.gone = true;
    app.view = null;
    app.busy = null;
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    if (app.code) forgetToken(app.code);
    app.token = null;
    showGone(code);
  }

  // ------------------------------------------------------------------ a seat held on another phone

  /** The side this account holds in the room of the address, or null: also when nobody is signed in. Only reads. */
  function mySeat() {
    var path = roomPath() + "/seat";
    return root.PlayGate.token().then(function (account) {
      app.signedOut = !account;
      if (!account) return null;
      return api("POST", path, {}, account).then(function (result) {
        // Not reached, or turned away for now: whether there is a seat is not known.
        if (result.status === 0 || result.status === 429 || result.status >= 500) return undefined;
        return result.status === 200 && result.body.seat ? result.body.seat.side : null;
      });
    });
  }

  /** If the account holds a seat here, offers to move it (`behind` shows where «Ahora no» leads); if not, `otherwise`. */
  function offerIfMine(behind, otherwise) {
    var code = app.code;
    var asked = ++app.asked;
    var notices = app.notices;
    mySeat().then(function (side) {
      // They may have gone on, or asked again, while the answer travelled.
      if (asked !== app.asked || app.code !== code || app.token || app.busy) return;
      // Or an account notice arrived meanwhile: the answer may be about whoever was there before.
      if (notices !== app.notices) return offerIfMine(behind, otherwise);
      if (side) offerSeat(behind, side);
      else if (otherwise) otherwise();
    });
  }

  /** «Ya estás en esta partida». `side` is the seat the account holds. */
  function offerSeat(behind, side) {
    showBefore(function () {
      return card(
        "card-glow",
        title(t("seatTitle")),
        el("p", { class: "seat-text" }, t("seatText")),
        button(
          t("seatTake"),
          "btn-primary",
          function () {
            takeBack(behind);
          },
          { "data-focus": "seat-take", disabled: app.busy === "seat" }
        ),
        button(
          t("seatLater"),
          "btn-secondary",
          function () {
            app.asked += 1;
            app.declined = true;
            behind(side);
          },
          { "data-focus": "seat-later", disabled: app.busy === "seat" }
        )
      );
    });
    app.question = { behind: behind, side: side };
    announce(t("seatTitle") + ". " + t("seatText"));
  }

  /** The person said so: the seat gets a new token, kept here, and the one the other phone has stops working. */
  function takeBack(behind) {
    if (app.busy) return;
    app.busy = "seat";
    [].forEach.call(main.querySelectorAll("button"), function (one) {
      one.disabled = true;
    });
    var sentAt = monotonic();
    asPlayer(roomPath() + "/seat", { take: true }).then(function (result) {
      app.busy = null;
      if (result.status === 200 && result.body.token) return enter(result.body, sentAt);
      var code = errorOf(result);
      notify(code);
      if (code === "SEAT_NOT_FOUND") behind(); // there is nothing to move any more
      else redraw(); // not reached, or signed out meanwhile: the question stays
    });
  }

  /**
   * The seat question is up. The notice may only be the page learning who was there all along, so nothing is redrawn while the
   * account is asked again: the question goes if that account holds no seat, or if nobody is signed in.
   */
  function askAgain(status) {
    var question = app.question;
    if (status !== "authenticated") return question.behind();
    var code = app.code;
    var asked = ++app.asked;
    mySeat().then(function (side) {
      if (asked !== app.asked || app.code !== code || app.token || app.busy || app.question !== question) return;
      if (side === null) question.behind();
      else if (side && side !== question.side) offerSeat(question.behind, side);
    });
  }

  /** The account a sign-in state is about; null when there is none. */
  function accountOf(state) {
    return (state && (state.authUserId || state.displayName)) || null;
  }

  /** Somebody signs in (or out) while a link's screen is open. */
  function onAccount(state) {
    var who = accountOf(state);
    app.notices += 1;
    // «Ahora no» was that account's answer: it does not stand for another one.
    if (app.who !== undefined && who !== app.who) app.declined = false;
    app.who = who;
    if (app.token || app.busy) return;
    var status = state && state.status;
    app.signedOut = status === "unauthenticated";
    if (app.question) return askAgain(status);
    if (!app.here) return;
    // The invitation's own account block follows by itself; the other screens show or drop the request to sign in.
    if (app.prompts) redraw();
    // The same account has already said «Ahora no»: its screen stays.
    if (status === "authenticated" && app.declined) return;
    // The note about one's seat was for whoever was there: the invitation comes back for anyone else.
    if (app.stays) app.here();
    if (status === "authenticated") offerIfMine(app.here);
  }

  /** The saved token no longer opens the seat: it may only have moved, to another tab or to another phone. */
  function refused(code) {
    if (code !== "INVALID_TOKEN" && code !== "PLAYER_NOT_FOUND") return leave(code);
    var stored = savedToken(app.code);
    if (stored && stored !== app.token) {
      // Another tab of this browser keeps a newer one.
      app.token = stored;
      app.busy = null;
      return refresh();
    }
    if (app.code) forgetToken(app.code);
    dropSeat();
    showBefore(function () {
      return card("", el("p", { class: "waiting" }, t("loading")));
    }, true);
    var gone = function () {
      leave(code);
    };
    offerIfMine(gone, gone);
  }

  /** Nothing more is read or drawn for the seat this page plays. Whether its token is kept is the caller's business. */
  function dropSeat() {
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    app.token = null;
    app.view = null;
    app.busy = null;
    app.draft = null;
    app.target = null;
  }

  /** «Salir de la partida». The seat stays saved, so the same link brings the game back. */
  function leaveGame() {
    dropSeat();
    app.code = null;
    root.history.replaceState(null, "", "/radar");
    startCreate();
  }

  // ------------------------------------------------------------------ the room

  function inviteLink() {
    return root.location.origin + "/radar/" + encodeURIComponent(app.code);
  }

  function copy(text, status) {
    function manual() {
      status.textContent = t("copyFailed");
    }
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return manual();
    clipboard.writeText(text).then(function () {
      status.textContent = t("copied");
    }, manual);
  }

  function renderWaiting(view) {
    var link = inviteLink();
    var status = el("p", { class: "hint", role: "status" });
    return card(
      "card-glow",
      title(t("createdTitle")),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent(t("share") + link),
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "whatsapp",
        },
        t("whatsapp")
      ),
      button(
        t("copyLink"),
        "btn-secondary",
        function () {
          copy(link, status);
        },
        { "data-focus": "copy" }
      ),
      status,
      hint(t("startsWhen")),
      leaveBlock()
    );
  }

  var SCREENS = { waiting: renderWaiting, setup: renderSetup, play: renderPlay, result: renderResult };

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "SETUP") return "setup";
    if (view.status === "PLAYING") return "play";
    return "result";
  }

  function spoken(view, screen) {
    if (screen === "waiting") return t("createdSpoken");
    if (screen === "setup") return t("hideSpoken");
    if (screen === "result") return verdictOf(view).text;
    if (!started(view)) return t("drawingSpoken");
    var last = lastShotText(view);
    return (last ? last + " " : "") + (view.match.turn === view.you ? t("yourTurnSpoken") : t("rivalTurnSpoken", { rival: rivalName(view) }));
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    var signature = JSON.stringify([shown, app.busy, app.unsure, app.target, app.draft, screen === "play" && started(view)]);
    if (signature !== app.signature) {
      var focused = focusKey();
      app.before = null;
      app.here = app.question = null;
      show(SCREENS[screen](view), screen === "waiting" || screen === "result");
      app.signature = signature;
      var key = [screen, view.match ? view.match.number : 0, screen === "play" ? [view.match.turn, view.match.shots.length, started(view)] : ""].join(":");
      if (key !== app.screen) {
        if (app.screen !== null) announce(spoken(view, screen));
        app.screen = key;
      }
      refocus(focused);
    }
    tick();
  }

  /** What is on screen is said again in the language just chosen. */
  function relabel() {
    if (app.notice) doc.getElementById("status-banner").textContent = messageOf(app.notice);
    if (app.retrying) setRetrying(app.retrying);
    if (app.before) return redraw();
    if (app.view) {
      app.signature = null;
      return render();
    }
    var waiting = main.querySelector(".waiting");
    if (waiting) waiting.textContent = t("loading");
  }

  /** The clock of the turn. */
  function tick() {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING") return;
    var clock = doc.getElementById("radar-clock");
    var opening = !started(view);
    var left = Math.max(0, (opening ? view.match.turnOpensAt : view.match.turnClosesAt) - serverTime());
    var seconds = Math.ceil(left / 1000);
    var text = opening ? String(Math.max(1, seconds)) : Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
    if (clock) clock.textContent = text;
    // The first turn has just opened: rebuild so that the board can be tapped.
    if (!opening && main.querySelector(".turn[data-opening]")) render();
  }

  function apply(view, sentAt) {
    if (!app.token) return; // the seat was left while this travelled
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
    // Only a read asked for after the answer was lost says how things stand.
    if (app.unsure !== null && sentAt >= app.unsure) app.unsure = null;
    if (!view.match || view.status !== "PLAYING" || view.match.turn !== view.you) app.target = null;
    app.view = view;
    render();
  }

  function pollDelay() {
    var view = app.view;
    if (!view) return RETRY_MS;
    if (view.status !== "PLAYING") return IDLE_POLL_MS;
    var boundary = view.match.turnClosesAt + GRACE_MS + 100;
    return Math.max(300, Math.min(PLAY_POLL_MS, boundary - serverTime()));
  }

  function schedulePoll(delay) {
    root.clearTimeout(app.pollTimer);
    if (app.gone || !app.token || doc.hidden) return;
    app.pollTimer = root.setTimeout(refresh, delay === undefined ? pollDelay() : delay);
  }

  function refresh() {
    if (app.gone || !app.token) return;
    if (app.reading) {
      app.readAgain = true;
      return;
    }
    app.reading = true;
    root.clearTimeout(app.pollTimer);
    var used = app.token;
    var sentAt = monotonic();
    api("GET", "/api/radar/room").then(function (result) {
      app.reading = false;
      if (app.gone) return;
      if (app.token !== used) {
        // The seat was left or taken again meanwhile: this answer is about a token no longer in use.
        app.readAgain = false;
        return schedulePoll(0);
      }
      var delay;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
      } else {
        var code = errorOf(result);
        if (TERMINAL[code]) return refused(code);
        setRetrying(code);
        delay = RETRY_MS;
      }
      if (app.readAgain) {
        app.readAgain = false;
        refresh();
      } else schedulePoll(delay);
    });
  }

  /** One command at a time; the answer to it is the room as it now is. */
  function command(name, path, body) {
    if (app.busy || app.gone || !app.token) return;
    app.busy = name;
    render();
    var used = app.token;
    var sentAt = monotonic();
    api("POST", path, body).then(function (result) {
      if (app.gone || app.token !== used) return;
      app.busy = null;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
        render();
        schedulePoll();
        return;
      }
      var code = errorOf(result);
      if (TERMINAL[code]) return refused(code);
      // No answer, or one that says nothing: the command may have been taken all the same.
      if (result.status === 0 || result.status >= 500 || !result.body.error) app.unsure = monotonic();
      if (!QUIET[code]) notify(code);
      render();
      refresh();
    });
  }

  // ------------------------------------------------------------------ start

  function resume() {
    app.token = savedToken(app.code);
    refresh();
  }

  function codeInAddress() {
    var found = /^\/radar\/([^/]+)\/?$/.exec(root.location.pathname);
    if (!found) return null;
    try {
      return decodeURIComponent(found[1]).trim().toUpperCase();
    } catch (e) {
      return found[1];
    }
  }

  function watchAccount() {
    if (typeof UrbanoAuth === "undefined" || !UrbanoAuth.onIdentityChange) return;
    try {
      // Who is there as the page loads, so that the first notice can be told apart from a change of account.
      if (typeof UrbanoAuth.getState === "function") {
        Promise.resolve(UrbanoAuth.getState({ remembered: true })).then(
          function (state) {
            if (app.who === undefined) app.who = accountOf(state);
          },
          function () {}
        );
      }
      Promise.resolve(UrbanoAuth.onIdentityChange(onAccount)).catch(function () {});
    } catch (e) {
      // without accounts there is no seat to move
    }
  }

  doc.addEventListener("visibilitychange", function () {
    if (doc.hidden) root.clearTimeout(app.pollTimer);
    else refresh();
  });
  root.addEventListener("online", refresh);
  root.addEventListener("pageshow", function (event) {
    if (event.persisted) refresh();
  });
  root.setInterval(tick, TICK_MS);
  if (i18n() && i18n().onChange) i18n().onChange(relabel);
  else {
    // Nothing here could change the language, so the switch does not offer to.
    var switcher = doc.querySelector(".lang-switch");
    if (switcher) switcher.hidden = true;
  }
  watchAccount();

  var placeholder = main.querySelector(".waiting");
  if (placeholder) placeholder.textContent = t("loading");
  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else openLink();
  }
})(window);
