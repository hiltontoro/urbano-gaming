// URBANO Gaming — URBANO Cruza. /cruza creates; /cruza/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.cruza.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Cruza-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good. On another phone or browser, the signed-in account that
// holds the seat is asked whether to move it there; nothing moves without a tap.
//
// Every word a person can see or hear is in TEXTS, in Spanish and in English (/urbanoI18n.js; Spanish when it is not there).
// The crosswords themselves are Spanish only.
//
// Names are typed by people, and clues come from the server: they reach the page only as text (text nodes), never as markup.
//
// The server decides everything (which letters are right, what they score, whose turn it is, who won). This page never has the
// answers: it shows what has been found, keeps the letters placed and not yet sent, sends them, and counts down against the
// server's clock.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.cruza.v1:";
  var TOKEN_HEADER = "x-cruza-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  var PATH = "/cruza";
  var NAME = "URBANO Cruza";
  var SECONDS = [60, 120, 180];
  var GRACE_MS = 2000;
  var LOW_MS = 10000;
  var SEND_EARLY_MS = 300;
  var MY_POLL_MS = 4000;
  var THEIR_POLL_MS = 1500;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 250;
  var TIMEOUT_MS = 8000;

  var TEXTS = {
    es: {
      loading: "Cargando…",
      back: "← Volver al inicio",
      spanishOnly: "", // the page is in Spanish too: nothing to say
      rules: [
        "Los dos llenan el mismo crucigrama, por turnos.",
        "En tu turno ponés hasta 5 de tus letras.",
        "Cada letra correcta vale 1 punto. Completar una palabra suma sus letras.",
        "Las 5 correctas en un turno: 5 puntos más.",
        "Las que no van vuelven a tu mano.",
        "Si dejás pasar 3 turnos seguidos sin jugar, perdés.",
      ],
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
        SEAT_NOT_FOUND: "Ya no encontramos tu lugar en esta partida.",
        INVALID_LETTERS: "Esas letras ya no se pueden poner ahí.",
        NO_PUZZLES: "Todavía no hay crucigramas. Intentalo más tarde.",
        OFFLINE: "Sin conexión. Revisá tu internet e intentalo de nuevo.",
        NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
        UNEXPECTED: "Algo salió mal. Intentalo de nuevo.",
      },
      offline: "Sin conexión. Reintentando…",
      noAnswer: "El servidor no responde. Reintentando…",

      turnTime: "Tiempo por turno",
      oneMinute: "1 minuto",
      minutes: "{n} minutos",
      perTurn: "{time} por turno.",
      create: "Crear partida",
      challenged: "{name} te retó en {game}",
      accept: "Aceptar el reto",
      you: "Vos",
      waitingRival: "Esperando rival…",
      yourRival: "tu rival",

      fullTitle: "Esta sala ya está llena",
      fullHint: "Pedile a tu amigo un enlace nuevo o creá tu partida.",
      signInToContinue: "Si sos uno de los dos, iniciá sesión para seguir tu partida.",
      newGame: "Crear otra partida",
      moveTitle: "Ya estás en esta partida",
      moveText: "Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.",
      moveYes: "Seguir en este teléfono",
      moveNo: "Ahora no",
      seatStays: "Tu lugar sigue en el otro teléfono",

      createdTitle: "Partida creada",
      stay: "Quedate acá: el reloj empieza cuando tu amigo entre.",
      draw: "Cuando tu amigo entre, se sortea quién empieza.",
      whatsapp: "Enviar por WhatsApp",
      invitation: "Te reto en {game}: {link}",
      copyLink: "Copiar enlace",
      copied: "Enlace copiado.",
      copyFailed: "No se pudo copiar. Mantené presionado el enlace para copiarlo.",
      createdSpoken: "Partida creada. Compartí el enlace con tu amigo.",

      clockLabel: "Tiempo del turno",
      drawing: "Se sortea quién empieza…",
      youStartNow: "Ahora empezás vos…",
      theyStartNow: "Ahora empieza {name}…",
      theirTurn: "Turno de {name}",
      timeUp: "Se acabó tu tiempo…",
      yourTurn: "Tu turno: poné hasta 5 letras",

      youMissed: "Se te pasó el turno.",
      theyMissed: "{name} no jugó a tiempo.",
      youPassed: "Pasaste.",
      theyPassed: "{name} pasó.",
      youNone: "Ninguna letra iba ahí: vuelven a tu mano.",
      theyNone: "{name} no acertó ninguna letra.",
      youPutOne: "Pusiste 1 letra",
      youPutMany: "Pusiste {n} letras",
      theyPutOne: "{name} puso 1 letra",
      theyPutMany: "{name} puso {n} letras",
      youCompleted: " y completaste {words}",
      theyCompleted: " y completó {words}",
      pointOne: ": +1 punto.",
      pointMany: ": +{n} puntos.",
      wrongOne: " Una no iba ahí y volvió a tu mano.",
      wrongMany: " {n} no iban ahí y volvieron a tu mano.",

      previousClue: "Pista anterior",
      nextClue: "Pista siguiente",
      tapForClue: "Tocá una casilla para ver su pista.",
      gridLabel: "Crucigrama: {title}",
      cellAt: "Fila {row}, columna {col}",
      cellNumber: ", número {n}",
      cellHeld: ", tu letra {letter} sin enviar",
      cellBy: ", {letter} de {name}",
      cellEmpty: ", vacía",
      yourLetters: "Tus letras",
      noLetters: "No te quedan letras.",
      rivalHasOne: "{name} tiene 1 letra.",
      rivalHasMany: "{name} tiene {n} letras.",

      passQuestion: "¿Pasar sin poner letras?",
      passYes: "Sí, pasar",
      no: "No",
      send: "Listo",
      pass: "Pasar",
      clear: "Borrar",
      allClues: "Todas las pistas",
      across: "Horizontales",
      down: "Verticales",
      completeWord: ", completa",
      resignQuestion: "¿Rendirte? Gana {name}.",
      resignYes: "Sí, me rindo",
      resign: "Rendirme",
      gameHeading: "Partida: {title}",

      resultHeading: "Resultado",
      filledWon: "¡Crucigrama completo! Ganaste.",
      filledLost: "Crucigrama completo: ganó {name}.",
      filledTie: "Crucigrama completo: empate.",
      resignWon: "¡Ganaste! {name} se rindió.",
      resignLost: "Te rendiste: ganó {name}.",
      abandonedWon: "¡Ganaste! {name} dejó pasar tres turnos.",
      abandonedLost: "Dejaste pasar tres turnos: ganó {name}.",
      over: "Partida terminada.",
      series: "Serie",
      theyWantRematch: "{name} quiere la revancha.",
      rematchAsked: "Revancha pedida. Esperando a {name}…",
      rematch: "Revancha",
    },
    en: {
      loading: "Loading…",
      back: "← Back to home",
      spanishOnly: "The crosswords are in Spanish.",
      rules: [
        "You both fill the same crossword, taking turns.",
        "On your turn you place up to 5 of your letters.",
        "Each right letter is worth 1 point. Completing a word adds its letters.",
        "All 5 right in one turn: 5 extra points.",
        "The ones that don't belong go back to your hand.",
        "If you let 3 turns in a row go by without playing, you lose.",
      ],
      errors: {
        INVALID_NAME: "Your username can't be used in this game. Change it in your profile.",
        NAME_TAKEN: "Someone with your name is already in this game. If that's you, carry on from that phone; if not, change your username in your profile.",
        SIGN_IN_REQUIRED: "Sign in to play.",
        PROFILE_INCOMPLETE: "Finish creating your account to play.",
        ROOM_FULL: "This room is already full.",
        ROOM_NOT_FOUND: "There is no game with that code.",
        ROOM_CLOSED: "This room is already closed.",
        INVALID_TOKEN: "Your seat in this game is no longer valid.",
        PLAYER_NOT_FOUND: "Your seat in this game is no longer valid.",
        SEAT_NOT_FOUND: "We can't find your seat in this game anymore.",
        INVALID_LETTERS: "Those letters can't go there anymore.",
        NO_PUZZLES: "There are no crosswords yet. Try again later.",
        OFFLINE: "No connection. Check your internet and try again.",
        NO_STORAGE: "This browser can't save your seat. Don't close this tab.",
        UNEXPECTED: "Something went wrong. Try again.",
      },
      offline: "No connection. Retrying…",
      noAnswer: "The server is not answering. Retrying…",

      turnTime: "Time per turn",
      oneMinute: "1 minute",
      minutes: "{n} minutes",
      perTurn: "{time} per turn.",
      create: "Create game",
      challenged: "{name} challenged you to {game}",
      accept: "Accept the challenge",
      you: "You",
      waitingRival: "Waiting for your rival…",
      yourRival: "your rival",

      fullTitle: "This room is already full",
      fullHint: "Ask your friend for a new link or create your own game.",
      signInToContinue: "If you are one of the two players, sign in to continue your game.",
      newGame: "Create another game",
      moveTitle: "You are already in this game",
      moveText: "Your seat is on another phone or browser. If you continue here, the other one stops working.",
      moveYes: "Continue on this phone",
      moveNo: "Not now",
      seatStays: "Your seat stays on the other phone",

      createdTitle: "Game created",
      stay: "Stay here: the clock starts when your friend joins.",
      draw: "When your friend joins, a draw decides who starts.",
      whatsapp: "Send on WhatsApp",
      invitation: "I challenge you to {game}: {link}",
      copyLink: "Copy link",
      copied: "Link copied.",
      copyFailed: "Couldn't copy. Press and hold the link to copy it.",
      createdSpoken: "Game created. Share the link with your friend.",

      clockLabel: "Turn time",
      drawing: "Drawing who starts…",
      youStartNow: "This time you start…",
      theyStartNow: "This time {name} starts…",
      theirTurn: "{name}'s turn",
      timeUp: "Your time is up…",
      yourTurn: "Your turn: place up to 5 letters",

      youMissed: "You missed your turn.",
      theyMissed: "{name} did not play in time.",
      youPassed: "You passed.",
      theyPassed: "{name} passed.",
      youNone: "None of those letters go there: they are back in your hand.",
      theyNone: "{name} did not get any letter right.",
      youPutOne: "You placed 1 letter",
      youPutMany: "You placed {n} letters",
      theyPutOne: "{name} placed 1 letter",
      theyPutMany: "{name} placed {n} letters",
      youCompleted: " and completed {words}",
      theyCompleted: " and completed {words}",
      pointOne: ": +1 point.",
      pointMany: ": +{n} points.",
      wrongOne: " One did not go there and is back in your hand.",
      wrongMany: " {n} did not go there and are back in your hand.",

      previousClue: "Previous clue",
      nextClue: "Next clue",
      tapForClue: "Tap a square to see its clue.",
      gridLabel: "Crossword: {title}",
      cellAt: "Row {row}, column {col}",
      cellNumber: ", number {n}",
      cellHeld: ", your letter {letter}, not sent yet",
      cellBy: ", {letter} by {name}",
      cellEmpty: ", empty",
      yourLetters: "Your letters",
      noLetters: "You have no letters left.",
      rivalHasOne: "{name} has 1 letter.",
      rivalHasMany: "{name} has {n} letters.",

      passQuestion: "Pass without placing any letters?",
      passYes: "Yes, pass",
      no: "No",
      send: "Done",
      pass: "Pass",
      clear: "Clear",
      allClues: "All the clues",
      across: "Across",
      down: "Down",
      completeWord: ", complete",
      resignQuestion: "Give up? {name} wins.",
      resignYes: "Yes, I give up",
      resign: "Give up",
      gameHeading: "Game: {title}",

      resultHeading: "Result",
      filledWon: "Crossword complete! You won.",
      filledLost: "Crossword complete: {name} won.",
      filledTie: "Crossword complete: it's a tie.",
      resignWon: "You won! {name} gave up.",
      resignLost: "You gave up: {name} won.",
      abandonedWon: "You won! {name} missed three turns.",
      abandonedLost: "You missed three turns: {name} won.",
      over: "Game over.",
      series: "Series",
      theyWantRematch: "{name} wants a rematch.",
      rematchAsked: "Rematch requested. Waiting for {name}…",
      rematch: "Rematch",
    },
  };
  // The seat or the room is gone: say so and offer to start another game.
  var TERMINAL = { INVALID_TOKEN: true, ROOM_CLOSED: true, ROOM_NOT_FOUND: true, PLAYER_NOT_FOUND: true };
  // The game moved on while the command travelled: reading the room again explains it better than a message.
  var QUIET = { STALE_MATCH: true, STALE_TURN: true, MATCH_IN_PROGRESS: true, NOT_READY: true, NOT_PLAYING: true, NOT_YOUR_TURN: true };
  var ARROWS = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

  var app = {
    code: null,
    token: null,
    view: null,
    offset: 0, // server time minus this device's monotonic timer
    gone: false,
    reading: false,
    readAgain: false,
    busy: null,
    signature: null,
    screen: null,
    pollTimer: null,
    bannerTimer: null,
    notice: null, // the code of the banner on screen
    retrying: null,
    page: null, // draws the screen that is not the room's, so that a change of language draws it again
    behind: null, // on a room's link with no seat held here: draws what is there when the seat is not being asked about
    preview: null,
    heldSide: null, // the side of the seat the account was last found to hold here
    goneCode: null,
    signedOut: false,
    lookup: 0, // the latest question «does this account have a seat here?»: an older answer is dropped
    who: undefined, // the account the latest notice was about (null: signed out)
    declined: false, // «Ahora no»: a notice about the same account does not ask again
    epoch: 0, // the seat this page plays with: an answer that travelled for another one is dropped
    seconds: 60,
    turnKey: "", // match:turn, to drop what was placed on an earlier turn
    selected: null, // a cell number
    dir: "H",
    placed: [], // [{cell, letter, tile}] not sent yet; tile is the letter's place in the hand
    confirm: null, // "pass" | "resign"
    autoSent: null, // the turn already sent by the clock
    showClues: false,
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

  // ------------------------------------------------------------------ words

  function language() {
    return typeof UrbanoI18n !== "undefined" && UrbanoI18n.getLang() === "en" ? "en" : "es";
  }
  /** The text of `key` in the page's language, with {name} and the like filled in. */
  function t(key, vars) {
    var text = TEXTS[language()][key];
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, function (whole, name) {
      return String(vars[name]);
    });
  }
  /** What to say for a code the server or this page gave. */
  function message(code) {
    var errors = TEXTS[language()].errors;
    return Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : errors.UNEXPECTED;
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

  function roomPath() {
    return "/api/cruza/rooms/" + encodeURIComponent(app.code);
  }

  function notify(code) {
    var banner = doc.getElementById("status-banner");
    app.notice = code;
    banner.textContent = message(code);
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
      app.notice = null;
    }, 5000);
  }

  function setRetrying(code) {
    var line = doc.getElementById("offline");
    app.retrying = code;
    line.textContent = !code ? "" : code === "OFFLINE" ? t("offline") : t("noAnswer");
    line.hidden = !code;
  }

  function announce(text) {
    doc.getElementById("announce").textContent = text;
  }

  // ------------------------------------------------------------------ shared pieces

  function title(text) {
    var mark = el("img", { class: "cz-mark", src: "/cruza-mark.svg", alt: "" });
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
  /** `back`: with the way home above it. Every screen has it but the one of a game being played. */
  function show(node, back) {
    main.textContent = "";
    if (back) main.appendChild(el("a", { class: "cz-back", href: "/", "data-focus": "back" }, t("back")));
    main.appendChild(node);
  }
  /** A screen that is not the room's. */
  function page(draw) {
    app.page = draw;
    app.screen = "before";
    draw();
  }
  function focusHeading() {
    var heading = main.querySelector("[data-heading]");
    if (heading) heading.focus({ preventScroll: true });
  }
  function drawLoading() {
    show(card("", el("p", { class: "waiting" }, t("loading"))));
  }
  /** With the page in English, that the crossword will not be: said where a game is created or joined. */
  function spanishNote() {
    return t("spanishOnly") ? el("p", { class: "hint cz-spanish" }, t("spanishOnly")) : null;
  }

  function otherOf(side) {
    return side === "HOME" ? "AWAY" : "HOME";
  }
  function player(view, side) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].side === side) return view.players[i];
    return null;
  }
  function rivalName(view) {
    var rival = player(view, otherOf(view.you));
    return rival ? rival.displayName : t("yourRival");
  }

  function arena(home, away, you, winner, scores) {
    function side(which, name) {
      return el(
        "div",
        {
          class: "duel-side " + (which === "HOME" ? "duel-home" : "duel-away") + (name === null ? " ghost" : ""),
          "data-you": you === which,
          "data-won": winner === which,
        },
        el("span", { class: "name" }, name === null ? t("waitingRival") : name),
        scores ? el("span", { class: "pts" }, scores[which]) : null
      );
    }
    return el("div", { class: "duel-arena" }, side("HOME", home), el("span", { class: "duel-vs" }, "vs"), side("AWAY", away));
  }

  // ------------------------------------------------------------------ the crossword

  function cellMap(match) {
    var map = {};
    match.cells.forEach(function (one) {
      map[one.cell] = one;
    });
    return map;
  }
  function wordsAt(match, cell) {
    var at = { H: null, V: null };
    match.words.forEach(function (word) {
      if (word.cells.indexOf(cell) >= 0) at[word.dir] = word;
    });
    return at;
  }
  function currentWord(match) {
    if (app.selected === null) return null;
    var at = wordsAt(match, app.selected);
    return at[app.dir] || at.H || at.V;
  }
  function placedAt(cell) {
    for (var i = 0; i < app.placed.length; i++) if (app.placed[i].cell === cell) return app.placed[i];
    return null;
  }
  function isOpen(map, cell) {
    return Boolean(map[cell]) && !map[cell].by && !placedAt(cell);
  }
  /** The first empty cell of a word, or null. */
  function openIn(map, word) {
    for (var i = 0; i < word.cells.length; i++) if (isOpen(map, word.cells[i])) return word.cells[i];
    return null;
  }
  function selectWord(match, word) {
    var open = openIn(cellMap(match), word);
    app.dir = word.dir;
    app.selected = open === null ? word.cells[0] : open;
  }
  function firstOpenWord(match) {
    for (var i = 0; i < match.words.length; i++) if (!match.words[i].done) return match.words[i];
    return match.words[0];
  }
  function selectCell(match, cell) {
    var at = wordsAt(match, cell);
    if (app.selected === cell && at.H && at.V) app.dir = app.dir === "H" ? "V" : "H";
    else {
      app.selected = cell;
      if (!at[app.dir]) app.dir = at.H ? "H" : "V";
    }
  }
  /** The next or previous word still to be filled, in the order of the list. */
  function stepWord(match, step) {
    var current = currentWord(match);
    var at = current ? match.words.indexOf(current) : 0;
    for (var i = 1; i <= match.words.length; i++) {
      var word = match.words[(at + step * i + match.words.length * i) % match.words.length];
      if (!word.done) return selectWord(match, word);
    }
    selectWord(match, match.words[(at + step + match.words.length) % match.words.length]);
  }

  function opening(view) {
    return view.status === "PLAYING" && serverTime() < view.match.turnOpensAt;
  }
  function phaseOf(view) {
    if (view.status !== "PLAYING") return "over";
    if (opening(view)) return "opening";
    return serverTime() >= view.match.turnEndsAt ? "up" : "open";
  }
  /** Whether letters may be placed now. */
  function myTurn(view) {
    return view.status === "PLAYING" && view.match.turn === view.you && phaseOf(view) === "open";
  }

  // ------------------------------------------------------------------ playing

  function place(index) {
    var view = app.view;
    if (app.busy || !myTurn(view)) return;
    var match = view.match;
    var map = cellMap(match);
    if (app.placed.some(function (one) { return one.tile === index; })) return;
    var target = app.selected;
    if (target === null || !isOpen(map, target)) {
      var word = currentWord(match);
      target = word ? openIn(map, word) : null;
      if (target === null) {
        for (var i = 0; i < match.words.length && target === null; i++) {
          target = openIn(map, match.words[i]);
          if (target !== null) app.dir = match.words[i].dir;
        }
      }
    }
    if (target === null) return;
    app.selected = target;
    app.placed.push({ cell: target, letter: match.hand[index], tile: index });
    // On to the next empty cell of the word.
    var here = currentWord(match);
    for (var j = here.cells.indexOf(target) + 1; j < here.cells.length; j++) {
      if (isOpen(map, here.cells[j])) {
        app.selected = here.cells[j];
        break;
      }
    }
    app.confirm = null;
    render();
  }

  function takeBack(held) {
    app.placed.splice(app.placed.indexOf(held), 1);
  }

  function tapCell(cell) {
    var view = app.view;
    var match = view.match;
    var held = placedAt(cell);
    if (held && myTurn(view)) {
      takeBack(held);
      app.selected = cell;
      if (!wordsAt(match, cell)[app.dir]) app.dir = app.dir === "H" ? "V" : "H";
    } else selectCell(match, cell);
    render();
  }

  function move(step) {
    var view = app.view;
    var match = view.match;
    var map = cellMap(match);
    if (app.selected === null) return;
    var row = Math.floor(app.selected / match.cols);
    var col = app.selected % match.cols;
    for (;;) {
      row += step[0];
      col += step[1];
      if (row < 0 || col < 0 || row >= match.rows || col >= match.cols) return;
      var cell = row * match.cols + col;
      if (map[cell]) {
        app.selected = cell;
        var at = wordsAt(match, cell);
        app.dir = step[1] ? (at.H ? "H" : "V") : at.V ? "V" : "H";
        return render();
      }
    }
  }

  function send() {
    var match = app.view.match;
    app.confirm = null;
    command("play", "/api/cruza/room/play", {
      matchNumber: match.number,
      turnNumber: match.turnNumber,
      letters: app.placed.map(function (one) {
        return { cell: one.cell, letter: one.letter };
      }),
    });
  }

  function ask(question, yes, onYes) {
    return el(
      "div",
      { class: "cz-ask", role: "group", "aria-label": question },
      el("p", {}, question),
      el(
        "div",
        { class: "cz-actions" },
        el("button", { type: "button", class: "btn-primary", "data-focus": "yes", on: { click: onYes } }, yes),
        el(
          "button",
          {
            type: "button",
            class: "btn-secondary",
            "data-focus": "no",
            on: {
              click: function () {
                app.confirm = null;
                render();
              },
            },
          },
          t("no")
        )
      )
    );
  }

  // ------------------------------------------------------------------ the play screen

  function scoreBar(view) {
    function side(which) {
      var one = player(view, which);
      return el(
        "div",
        { class: "cz-side " + (which === "HOME" ? "is-home" : "is-away") + (view.match.turn === which ? " is-turn" : "") },
        el("span", { class: "cz-name" }, one.displayName, view.you === which ? el("span", { class: "cz-you" }, t("you")) : null),
        el("span", { class: "cz-score" }, view.match.scores[which])
      );
    }
    return el("div", { class: "cz-scores" }, side("HOME"), el("div", { class: "cz-clock", role: "timer", "aria-label": t("clockLabel"), "data-clock": true }), side("AWAY"));
  }

  function statusText(view) {
    var phase = phaseOf(view);
    // The first crossword draws who starts; after that they take it in turns.
    if (phase === "opening") {
      if (view.match.number === 1) return t("drawing");
      return view.match.turn === view.you ? t("youStartNow") : t("theyStartNow", { name: rivalName(view) });
    }
    if (view.match.turn !== view.you) return t("theirTurn", { name: rivalName(view) });
    return phase === "up" ? t("timeUp") : t("yourTurn");
  }

  function wordText(match, map, index) {
    for (var i = 0; i < match.words.length; i++) {
      if (match.words[i].index !== index) continue;
      return match.words[i].cells
        .map(function (cell) {
          return (map[cell] && map[cell].letter) || "";
        })
        .join("");
    }
    return "";
  }

  /** What the last turn did. */
  function lastText(view) {
    var last = view.match.last;
    if (!last) return "";
    var mine = last.side === view.you;
    var who = mine ? "" : player(view, last.side).displayName;
    if (last.missed) return mine ? t("youMissed") : t("theyMissed", { name: who });
    var count = last.cells.length;
    if (!count) {
      if (!last.wrong) return mine ? t("youPassed") : t("theyPassed", { name: who });
      return mine ? t("youNone") : t("theyNone", { name: who });
    }
    var map = cellMap(view.match);
    var words = last.words.map(function (index) {
      return wordText(view.match, map, index);
    });
    var text = mine ? t(count === 1 ? "youPutOne" : "youPutMany", { n: count }) : t(count === 1 ? "theyPutOne" : "theyPutMany", { name: who, n: count });
    if (words.length) text += t(mine ? "youCompleted" : "theyCompleted", { words: words.join(", ") });
    text += t(last.points === 1 ? "pointOne" : "pointMany", { n: last.points });
    if (last.wrong && mine) text += t(last.wrong === 1 ? "wrongOne" : "wrongMany", { n: last.wrong });
    return text;
  }

  /** A clue that is only a drawing is shown large: at text size an emoji is hard to make out. */
  function clueNode(clue) {
    var shown = /[0-9A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(clue) ? clue : el("span", { class: "cz-picture" }, clue);
    return el("span", { lang: "es" }, shown); // the crossword is Spanish whatever the page's language
  }

  function clueBar(view) {
    var match = view.match;
    var word = currentWord(match);
    function arrow(step, label, text) {
      return el(
        "button",
        {
          type: "button",
          class: "tile cz-step",
          "aria-label": label,
          "data-focus": step < 0 ? "previous" : "next",
          on: {
            click: function () {
              stepWord(app.view.match, step);
              render();
            },
          },
        },
        text
      );
    }
    return el(
      "div",
      { class: "cz-clue" },
      arrow(-1, t("previousClue"), "‹"),
      el(
        "p",
        { class: "cz-clue-text" },
        word
          ? [
              el("strong", {}, word.number + (word.dir === "H" ? " →" : " ↓")),
              " ",
              clueNode(word.clue),
              el("span", { class: "cz-length" }, " (" + word.cells.length + ")"),
            ]
          : t("tapForClue")
      ),
      arrow(1, t("nextClue"), "›")
    );
  }

  function grid(view) {
    var match = view.match;
    var map = cellMap(match);
    var word = currentWord(match);
    var fresh = match.last ? match.last.cells : [];
    var box = el("div", { class: "cz-grid", role: "group", "aria-label": t("gridLabel", { title: match.title }), style: "--cz-cols: " + match.cols });
    for (var row = 0; row < match.rows; row++) {
      for (var col = 0; col < match.cols; col++) {
        var cell = row * match.cols + col;
        box.appendChild(map[cell] ? square(cell, row, col) : el("div", { class: "cz-void", "aria-hidden": "true" }));
      }
    }
    return box;

    function square(cell, row, col) {
      var data = map[cell];
      var held = placedAt(cell);
      var letter = held ? held.letter : data.letter || "";
      var label = t("cellAt", { row: row + 1, col: col + 1 }) + (data.number ? t("cellNumber", { n: data.number }) : "") +
        (held ? t("cellHeld", { letter: letter }) : data.by ? t("cellBy", { letter: letter, name: player(view, data.by).displayName }) : letter ? ", " + letter : t("cellEmpty"));
      var classes = "cell cz-cell";
      if (data.by) classes += data.by === "HOME" ? " is-home" : " is-away";
      else if (held) classes += " is-held";
      else if (letter) classes += " is-shown";
      if (fresh.indexOf(cell) >= 0) classes += " is-fresh";
      if (word && word.cells.indexOf(cell) >= 0) classes += " in-word";
      if (cell === app.selected) classes += " is-selected";
      return el(
        "button",
        {
          type: "button",
          class: classes,
          "aria-label": label,
          "aria-current": cell === app.selected ? "true" : undefined,
          "data-cell": cell,
          "data-focus": "c" + cell,
          on: {
            click: function () {
              tapCell(cell);
            },
          },
        },
        data.number ? el("span", { class: "cz-number", "aria-hidden": "true" }, data.number) : null,
        el("span", { class: "cz-letter", "aria-hidden": "true" }, letter)
      );
    }
  }

  function rack(view) {
    var mine = myTurn(view);
    var tiles = view.match.hand.split("").map(function (letter, index) {
      var used = app.placed.some(function (one) {
        return one.tile === index;
      });
      if (used) return el("span", { class: "cz-slot", "aria-hidden": "true" });
      return el(
        "button",
        {
          type: "button",
          class: "tile cz-tile",
          disabled: !mine,
          "data-tile": letter,
          "data-focus": "t" + index,
          on: {
            click: function () {
              place(index);
            },
          },
        },
        letter
      );
    });
    var theirs = view.match.rivalHand;
    return [
      el("div", { class: "cz-rack", role: "group", "aria-label": t("yourLetters") }, tiles.length ? tiles : el("span", { class: "cz-empty" }, t("noLetters"))),
      el("p", { class: "cz-rival" }, t(theirs === 1 ? "rivalHasOne" : "rivalHasMany", { name: rivalName(view), n: theirs })),
    ];
  }

  function turnActions(view) {
    if (!myTurn(view)) return null;
    if (app.confirm === "pass") return ask(t("passQuestion"), t("passYes"), send);
    var count = app.placed.length;
    return el(
      "div",
      { class: "cz-actions" },
      el(
        "button",
        {
          type: "button",
          class: "btn-primary",
          disabled: app.busy === "play",
          "data-focus": "send",
          on: {
            click: function () {
              if (app.placed.length) return send();
              app.confirm = "pass";
              render();
            },
          },
        },
        count ? t("send") : t("pass")
      ),
      el(
        "button",
        {
          type: "button",
          class: "btn-secondary",
          disabled: !count,
          "data-focus": "clear",
          on: {
            click: function () {
              app.placed = [];
              render();
            },
          },
        },
        t("clear")
      )
    );
  }

  function clueList(view) {
    var match = view.match;
    function entry(word) {
      return el(
        "li",
        {},
        el(
          "button",
          {
            type: "button",
            class: "tile cz-entry" + (word.done ? " is-done" : ""),
            "data-focus": "w" + word.index,
            on: {
              click: function () {
                selectWord(app.view.match, word);
                render();
                var chosen = main.querySelector(".cz-cell.is-selected");
                if (chosen && chosen.scrollIntoView) chosen.scrollIntoView({ block: "center" });
              },
            },
          },
          el("strong", {}, word.number),
          " ",
          clueNode(word.clue),
          " (" + word.cells.length + ")",
          word.done ? el("span", { class: "sr-only" }, t("completeWord")) : null
        )
      );
    }
    var details = el(
      "details",
      { class: "cz-list", open: app.showClues },
      el("summary", { "data-focus": "clues" }, t("allClues")),
      ["H", "V"].map(function (dir) {
        var words = match.words.filter(function (word) {
          return word.dir === dir;
        });
        return [el("h3", {}, dir === "H" ? t("across") : t("down")), el("ul", {}, words.map(entry))];
      })
    );
    details.addEventListener("toggle", function () {
      app.showClues = details.open;
    });
    return details;
  }

  function resignControl(view) {
    if (app.confirm === "resign")
      return ask(t("resignQuestion", { name: rivalName(view) }), t("resignYes"), function () {
        app.confirm = null;
        command("resign", "/api/cruza/room/resign", { matchNumber: app.view.match.number });
      });
    return el(
      "button",
      {
        type: "button",
        class: "btn-ghost wide cz-resign",
        "data-focus": "resign",
        on: {
          click: function () {
            app.confirm = "resign";
            render();
          },
        },
      },
      t("resign")
    );
  }

  function renderPlay(view) {
    return card(
      "cz-card",
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, t("gameHeading", { title: view.match.title })),
      el("p", { class: "cz-theme", lang: "es" }, view.match.title),
      scoreBar(view),
      el("p", { class: "cz-status" + (view.match.turn === view.you ? " is-mine" : ""), "data-phase": phaseOf(view) }, statusText(view)),
      el("p", { class: "cz-last" }, lastText(view)),
      clueBar(view),
      grid(view),
      rack(view),
      turnActions(view),
      clueList(view),
      resignControl(view)
    );
  }

  // ------------------------------------------------------------------ the result

  function verdictOf(view) {
    var match = view.match;
    var won = match.winner === view.you;
    var rival = { name: rivalName(view) };
    var text = {
      FILLED: match.winner ? t(won ? "filledWon" : "filledLost", rival) : t("filledTie"),
      RESIGN: t(won ? "resignWon" : "resignLost", rival),
      ABANDONED: t(won ? "abandonedWon" : "abandonedLost", rival),
    }[match.endReason];
    return { tone: won ? "exp-celebrate" : "tone-neutral", text: text || t("over") };
  }

  function renderResult(view) {
    var match = view.match;
    var verdict = verdictOf(view);
    var me = player(view, view.you);
    var rival = player(view, otherOf(view.you));
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return card(
      match.winner ? "card-gold ug-win" : "card-glow",
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, t("resultHeading")),
      arena(home.displayName, away.displayName, view.you, match.winner, match.scores),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, t("series")), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, t("theyWantRematch", { name: rival.displayName })) : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, t("rematchAsked", { name: rival.displayName }))
        : button(
            t("rematch"),
            "btn-primary",
            function () {
              command("rematch", "/api/cruza/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "cruza", token: app.token, current: "cruza", code: app.code, match: match.number, rival: rival.displayName })
        : null,
      el("p", { class: "cz-theme cz-after", lang: "es" }, match.title),
      clueBar(view),
      grid(view),
      clueList(view)
    );
  }

  // ------------------------------------------------------------------ before the room

  /** Where a seat is taken: who plays (public/playGate.js) and, with an account, the button. */
  function seatForm(action, submitText, run, extra) {
    var submit = el("button", { type: "submit", class: "btn-primary wide" }, submitText);
    var form = el("form", { novalidate: true, "data-form": action }, extra || null, root.PlayGate.block(submit), submit);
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
      TEXTS[language()].rules.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  function minutesText(seconds) {
    return seconds === 60 ? t("oneMinute") : t("minutes", { n: seconds / 60 });
  }

  /** How long each turn lasts: three choices, marked without redrawing the form. */
  function timeChoice() {
    var group = el("div", { class: "cz-times", role: "radiogroup", "aria-label": t("turnTime") });
    function choose(index) {
      app.seconds = SECONDS[index];
      [].forEach.call(group.children, function (one, i) {
        one.setAttribute("aria-checked", i === index ? "true" : "false");
        one.setAttribute("tabindex", i === index ? "0" : "-1");
      });
    }
    SECONDS.forEach(function (seconds, index) {
      group.appendChild(
        el(
          "button",
          {
            type: "button",
            role: "radio",
            class: "btn-ghost tile",
            "aria-checked": seconds === app.seconds ? "true" : "false",
            tabindex: seconds === app.seconds ? "0" : "-1",
            on: {
              click: function () {
                choose(index);
              },
            },
          },
          seconds / 60 + " min"
        )
      );
    });
    // A radio group: the arrows move the choice.
    group.addEventListener("keydown", function (event) {
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      var next = (SECONDS.indexOf(app.seconds) + step + SECONDS.length) % SECONDS.length;
      choose(next);
      group.children[next].focus();
    });
    return [el("span", { class: "cz-label" }, t("turnTime")), group];
  }

  function drawCreate() {
    var typed = main.querySelector("#rs-code"); // kept when the screen is drawn again in the other language
    var code = typed ? typed.value : "";
    show(
      card("card-glow", title(NAME), root.OtroJuego ? root.OtroJuego.intro("cruza") : null, root.RoomShare.codeEntry(), spanishNote(), rules(), seatForm("create", t("create"), create, timeChoice())),
      true
    );
    if (code) main.querySelector("#rs-code").value = code;
  }

  /** Creating, joining and asking about a seat carry the account: the server takes the player's name from it. */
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

  function takeSeat(submit, path, body, onError) {
    if (app.busy) return;
    if (!root.PlayGate.signedIn()) return root.PlayGate.open();
    app.busy = "enter";
    submit.disabled = true;
    var sentAt = monotonic();
    asPlayer(path, body).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) {
        if (path === "/api/cruza/rooms" && root.OtroJuego) root.OtroJuego.created("cruza", result.body.state.code);
        return enter(result.body, sentAt);
      }
      onError(errorOf(result));
    });
  }

  function create(submit) {
    takeSeat(submit, "/api/cruza/rooms", { turnSeconds: app.seconds }, notify);
  }

  function join(submit) {
    takeSeat(submit, roomPath() + "/join", {}, function (code) {
      // The person asked to get in: whatever they answered before, the question may be asked again.
      app.declined = false;
      if (code === "ROOM_FULL") {
        // Another tab of this browser may have taken the seat.
        if (savedToken(app.code)) return resume();
        // Or this account did, on another phone.
        app.behind = drawFull;
        return offerSeat(function () {
          page(drawFull);
        });
      }
      if (code === "NAME_TAKEN")
        return offerSeat(function () {
          notify(code);
        });
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  /** From now on this page plays with `token` (or with none): answers still travelling for another seat are dropped. */
  function hold(token) {
    app.epoch += 1;
    app.lookup += 1;
    app.token = token;
    app.gone = false;
    app.page = app.behind = null;
    app.view = null;
    app.signature = null;
    app.turnKey = "";
    app.placed = [];
    app.confirm = null;
    app.selected = null;
    app.busy = null;
    app.reading = app.readAgain = false;
    root.clearTimeout(app.pollTimer);
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.code = body.state.code;
    hold(body.token);
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    root.history.replaceState(null, "", PATH + "/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  function drawChallenge() {
    var room = app.preview;
    var form = seatForm("join", t("accept"), join);
    show(
      card(
        "card-glow",
        title(t("challenged", { name: room.challenger, game: NAME })),
        arena(room.challenger, t("you"), null, null, null),
        hint(t("perTurn", { time: minutesText(room.turnSeconds) })),
        spanishNote(),
        rules(),
        form
      ),
      true
    );
    if (root.OtroJuego) root.OtroJuego.join(app.code, form);
  }

  function startChallenge() {
    var asked = ++app.lookup;
    // The room and, for someone signed in, whether a seat in it is already theirs.
    Promise.all([api("GET", roomPath()), heldSeat()]).then(function (answers) {
      var result = answers[0];
      var seat = answers[1];
      if (result.status === 200) {
        setRetrying(null);
        app.preview = result.body;
        app.behind = result.body.open ? drawChallenge : drawFull;
        if (asked !== app.lookup) {
          // Who is signed in changed while these travelled: ask again for whoever it is now.
          page(app.behind);
          return offerSeat();
        }
        return seat ? offerMove(seat) : page(app.behind);
      }
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      setRetrying(code);
      root.setTimeout(startChallenge, RETRY_MS);
    });
  }

  function newGame() {
    return el("a", { class: "btn-primary wide", href: PATH }, t("newGame"));
  }
  /** For someone signed out on a link that may be theirs: signing in is what lets the page ask about their seat. */
  function signInToRecover() {
    return app.signedOut ? [hint(t("signInToContinue")), root.PlayGate.block(null)] : null;
  }
  function drawFull() {
    show(card("", title(t("fullTitle")), hint(t("fullHint")), signInToRecover(), newGame()), true);
  }
  function drawGone() {
    show(card("", title(message(app.goneCode)), app.behind === drawGone ? signInToRecover() : null, newGame()), true);
  }

  /**
   * The seat or the room is gone. A refused seat may be this account's own, moved to another phone: the server is asked
   * before saying it is gone.
   */
  function leave(code) {
    var refused = code === "INVALID_TOKEN" || code === "PLAYER_NOT_FOUND";
    if (refused && app.token) {
      // Another tab of this browser may have saved a newer token.
      var saved = savedToken(app.code);
      if (saved && saved !== app.token) return resume();
    }
    hold(null);
    app.gone = true;
    setRetrying(null);
    if (app.code) forgetToken(app.code);
    app.goneCode = code;
    if (!refused || !app.code) return page(drawGone);
    app.declined = false; // a seat was just lost: this is a new question
    app.behind = drawGone;
    app.page = drawLoading;
    drawLoading();
    offerSeat(function () {
      page(drawGone);
    });
  }

  // ------------------------------------------------------------------ a seat held on another phone

  /**
   * The seat this account already holds in the room of the address, or null: also when nobody is signed in. Undefined when
   * the question cannot be answered. Asking moves nothing.
   */
  function heldSeat() {
    var path = roomPath() + "/seat";
    return root.PlayGate.token().then(function (account) {
      app.signedOut = !account;
      if (!account) return null;
      return api("POST", path, {}, account).then(function (result) {
        if (result.status === 0 || result.status === 429 || result.status >= 500) return undefined;
        return (result.status === 200 && result.body.seat) || null;
      });
    });
  }

  /** Asks whether the account holds a seat here: if it does, offers to move it to this screen; if not, `otherwise`. */
  function offerSeat(otherwise) {
    var asked = ++app.lookup;
    return heldSeat().then(function (seat) {
      // They may have gone on, or somebody else signed in, while the answer travelled.
      if (asked !== app.lookup || app.token || app.busy) return;
      if (seat) offerMove(seat);
      else if (otherwise) otherwise();
    });
  }

  function offerMove(seat) {
    app.heldSide = seat.side;
    page(drawMove);
    app.screen = "move";
    focusHeading();
  }

  function drawMove() {
    show(
      card(
        "card-glow",
        title(t("moveTitle")),
        hint(t("moveText")),
        button(t("moveYes"), "btn-primary", moveSeatHere, { "data-focus": "move", disabled: app.busy === "move" }),
        button(t("moveNo"), "btn-secondary", notNow, { "data-focus": "later", disabled: app.busy === "move" })
      ),
      true
    );
  }

  function notNow() {
    app.lookup += 1;
    app.declined = true;
    // The creator's own name must not come back as somebody's challenge.
    page(app.heldSide === "HOME" && app.behind === drawChallenge ? drawStays : app.behind);
    focusHeading();
  }

  /** The creator's own open room, on a phone that did not take the seat. */
  function drawStays() {
    show(card("", title(t("seatStays")), newGame()), true);
  }

  /** The person said so: the seat gets a new token, kept here, and the one the other device has stops working. */
  function moveSeatHere() {
    if (app.busy) return;
    app.busy = "move";
    drawMove(); // with the buttons off while it travels
    var sentAt = monotonic();
    asPlayer(roomPath() + "/seat", { take: true }).then(function (result) {
      app.busy = null;
      if (result.status === 200 && result.body.token) return enter(result.body, sentAt);
      var code = errorOf(result);
      // Not reached: the question stays, to try again. Refused: there is nothing to move, so back to what the link says.
      if (code === "OFFLINE" || code === "UNEXPECTED") {
        drawMove();
        focusHeading();
      } else page(app.behind);
      notify(code);
    });
  }

  /**
   * The question to move the seat is up. The notice may only be the page learning who was there all along, so it stays while
   * the account is asked again, and goes if that account holds no seat.
   */
  function askAgain() {
    var asked = app.lookup;
    heldSeat().then(function (seat) {
      if (asked !== app.lookup || app.token || app.busy || app.page !== drawMove) return;
      if (seat === null) page(app.behind);
      else if (seat) app.heldSide = seat.side;
    });
  }

  /** The account a sign-in state is about; null when there is none. */
  function accountOf(state) {
    return (state && (state.authUserId || state.displayName)) || null;
  }

  /** Somebody else is signed in, or somebody at last: what was asked or shown for the one before does not stand. */
  function onAccount(state) {
    var who = accountOf(state);
    // «Ahora no» was that account's answer: it does not stand for another one.
    if (app.who !== undefined && who !== app.who) app.declined = false;
    app.who = who;
    app.lookup += 1;
    if (!app.behind || app.token || app.busy) return;
    var signedIn = Boolean(state) && state.status === "authenticated";
    app.signedOut = !signedIn;
    // The same account has already said «Ahora no»: its screen stays.
    if (signedIn && app.declined) return;
    if (signedIn && app.page === drawMove) return askAgain();
    // The challenge stays as it is: its own account block follows the change.
    if (app.page !== drawChallenge) page(app.behind);
    if (signedIn) offerSeat();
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

  // ------------------------------------------------------------------ the room

  function inviteLink() {
    return root.location.origin + PATH + "/" + encodeURIComponent(app.code);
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
    var home = player(view, "HOME");
    return card(
      "card-glow",
      title(t("createdTitle")),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      arena(home.displayName, null, view.you, null, null),
      hint(t("perTurn", { time: minutesText(view.turnSeconds) })),
      // The match starts by itself when the friend joins, and the clock with it.
      el("p", { class: "cz-stay" }, t("stay")),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent(t("invitation", { game: NAME, link: link })),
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
      hint(t("draw"))
    );
  }

  var SCREENS = { waiting: renderWaiting, play: renderPlay, result: renderResult };

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "PLAYING") return "play";
    return "result";
  }

  function spoken(view, screen) {
    if (screen === "waiting") return t("createdSpoken") + " " + t("stay");
    if (screen === "result") return verdictOf(view).text;
    return (lastText(view) + " " + statusText(view)).trim();
  }

  /** A new turn drops what was placed and not sent; a new match starts at its first clue. */
  function followTurn(view) {
    var match = view.match;
    var key = match ? match.number + ":" + match.turnNumber + ":" + match.status : "";
    if (key === app.turnKey) return;
    var fresh = !match || app.turnKey.split(":")[0] !== String(match.number);
    app.turnKey = key;
    app.placed = [];
    app.confirm = null;
    if (!match) return;
    if (fresh) app.showClues = false;
    var word = fresh ? null : currentWord(match);
    if (!word || word.done) selectWord(match, firstOpenWord(match));
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    followTurn(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    var signature = JSON.stringify([shown, app.busy, app.selected, app.dir, app.placed, app.confirm, screen === "play" ? phaseOf(view) : null]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      show(SCREENS[screen](view), screen !== "play");
      app.signature = signature;
      var key = screen + ":" + (view.match ? view.match.number + (screen === "play" ? ":" + view.match.turnNumber + ":" + (phaseOf(view) === "opening") : "") : "");
      var heading = main.querySelector("[data-heading]");
      if (key !== app.screen) {
        if (app.screen !== null) announce(spoken(view, screen));
        app.screen = key;
      }
      if (focusKey) {
        var again = main.querySelector('[data-focus="' + focusKey.replace(/["\\]/g, "") + '"]');
        if (again && !again.disabled) again.focus({ preventScroll: true });
        else if (heading) heading.focus({ preventScroll: true });
      }
    }
    tick();
  }

  /** The language changed: the same screen, in the other one. */
  function redraw() {
    if (app.notice) doc.getElementById("status-banner").textContent = message(app.notice);
    setRetrying(app.retrying);
    if (app.page) return app.page();
    if (app.view && !app.gone) {
      app.signature = null;
      return render();
    }
    drawLoading();
  }

  function clockText(ms) {
    var seconds = Math.ceil(ms / 1000);
    return Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
  }

  /** The turn's countdown; at its end what is placed is sent. */
  function tick() {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING") return;
    var match = view.match;
    var clock = main.querySelector("[data-clock]");
    var waiting = opening(view);
    if (clock) {
      var left = waiting ? match.turnEndsAt - match.turnOpensAt : Math.max(0, match.turnEndsAt - serverTime());
      clock.textContent = clockText(left);
      clock.classList.toggle("is-low", !waiting && left < LOW_MS);
    }
    // The pause is over, or the time ran out: rebuild so that the letters can or cannot be placed.
    var line = main.querySelector("[data-phase]");
    if (line && line.getAttribute("data-phase") !== phaseOf(view)) return render();
    var due = serverTime() >= match.turnEndsAt - SEND_EARLY_MS && serverTime() < match.turnEndsAt + GRACE_MS;
    if (due && !waiting && match.turn === view.you && app.placed.length && !app.busy && app.autoSent !== app.turnKey) {
      app.autoSent = app.turnKey;
      send();
    }
  }

  function apply(view, sentAt) {
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
    app.view = view;
    render();
  }

  function pollDelay() {
    var view = app.view;
    if (!view) return RETRY_MS;
    if (view.status !== "PLAYING") return IDLE_POLL_MS;
    var match = view.match;
    var usual = match.turn === view.you ? MY_POLL_MS : THEIR_POLL_MS;
    // Just after the server lets the turn pass.
    var passes = match.turnEndsAt + GRACE_MS + 100 - serverTime();
    return Math.max(300, Math.min(usual, passes));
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
    var sentAt = monotonic();
    var epoch = app.epoch;
    api("GET", "/api/cruza/room").then(function (result) {
      if (epoch !== app.epoch) return; // the seat changed while this travelled
      app.reading = false;
      if (app.gone) return;
      var delay;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
      } else {
        var code = errorOf(result);
        if (TERMINAL[code]) return leave(code);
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
    if (app.busy || app.gone) return;
    app.busy = name;
    render();
    var sentAt = monotonic();
    var epoch = app.epoch;
    api("POST", path, body).then(function (result) {
      if (epoch !== app.epoch) return;
      app.busy = null;
      if (app.gone) return;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
        render();
        schedulePoll();
        return;
      }
      var code = errorOf(result);
      if (TERMINAL[code]) return leave(code);
      if (code === "INVALID_LETTERS") app.placed = [];
      if (!QUIET[code]) notify(code);
      render();
      refresh();
    });
  }

  // ------------------------------------------------------------------ the keyboard

  doc.addEventListener("keydown", function (event) {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING" || event.ctrlKey || event.metaKey || event.altKey) return;
    var target = event.target;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if (ARROWS[event.key]) {
      event.preventDefault();
      return move(ARROWS[event.key]);
    }
    if (!myTurn(view)) return;
    if (event.key === "Backspace") {
      event.preventDefault();
      var last = app.placed.pop();
      if (last) app.selected = last.cell;
      return render();
    }
    var letter = event.key.length === 1 ? event.key.toUpperCase() : "";
    if (!/^[A-ZÑ]$/.test(letter)) return;
    event.preventDefault();
    for (var i = 0; i < view.match.hand.length; i++) {
      var used = app.placed.some(function (one) {
        return one.tile === i;
      });
      if (view.match.hand[i] === letter && !used) return place(i);
    }
  });

  // ------------------------------------------------------------------ start

  function resume() {
    hold(savedToken(app.code));
    refresh();
  }

  var address = /^\/cruza\/([^/]+?)\/?$/.exec(root.location.pathname);
  function codeInAddress() {
    if (!address) return null;
    try {
      return decodeURIComponent(address[1]).trim().toUpperCase();
    } catch (e) {
      return address[1];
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
  if (typeof UrbanoI18n !== "undefined") UrbanoI18n.onChange(redraw);

  var code = codeInAddress();
  // Every way in: a room created on this page can lose its seat to another phone too.
  watchAccount();
  if (code === null) page(drawCreate);
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    drawLoading();
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
