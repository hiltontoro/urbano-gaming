// URBANO Gaming — chess. /ajedrez creates; /ajedrez/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.chess.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Chess-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good. Someone whose account holds a seat that this phone does not
// (another phone or browser) is offered to move it here; nothing moves without a tap.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
//
// The server decides everything (which moves are legal, whose clock runs, who won): it sends the moves you may make, and this
// page only shows them, sends the one you choose and counts down against the server's clock.
//
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish on a page that does not load it.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.chess.v1:";
  var TOKEN_HEADER = "x-chess-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  var PATH = "/ajedrez";
  var TIMES = [5, 10, 15];
  var FILES = "abcdefgh";
  var PROMOTIONS = ["q", "r", "b", "n"];
  var GRACE_MS = 1000;
  var LOW_MS = 30000;
  var PLAY_POLL_MS = 1200;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 250;
  var TIMEOUT_MS = 8000;

  // Every word of this page that a person sees or hears, in the site's two languages (urbanoI18n.js). Usernames are put
  // into them as they are.
  var TEXT = {
    es: {
      name: "Ajedrez",
      pageTitle: "Ajedrez — URBANO Gaming",
      loading: "Cargando…",
      back: "← Volver al inicio",
      pieces: { p: "peón", r: "torre", n: "caballo", b: "alfil", q: "dama", k: "rey" },
      rules: [
        "El ajedrez de siempre: gana quien da jaque mate.",
        "Cada jugador tiene su reloj; si se te acaba el tiempo, perdés.",
        "Los relojes arrancan cuando los dos ya hicieron su primera jugada.",
        "Tocá una pieza y después la casilla a donde va.",
      ],
      timePerPlayer: "Tiempo por jugador",
      minutesPerPlayer: "Minutos por jugador",
      create: "Crear partida",
      accept: "Aceptar el reto",
      challengedBy: "{rival} te retó en Ajedrez",
      you: "Vos",
      minutesEach: "{minutes} minutos por jugador.",
      another: "Crear otra partida",
      full: "Esta sala ya está llena",
      fullHelp: "Pedile a tu amigo un enlace nuevo o creá tu partida.",
      yourGame: "¿Es tu partida? Entrá con tu cuenta.",
      seatTitle: "Ya estás en esta partida",
      seatText: "Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.",
      seatTake: "Seguir en este teléfono",
      seatLater: "Ahora no",
      seatStays: "Tu lugar sigue en el otro teléfono",
      waitingRival: "Esperando rival…",
      board: "Tablero",
      yourPiece: "tu {piece}",
      rivalPiece: "{piece} de {rival}",
      selected: "elegida",
      canMove: "podés mover aquí",
      inCheck: "en jaque",
      white: "blancas",
      black: "negras",
      drawing: "Sorteando colores… ",
      swapping: "Revancha: cambian los colores. ",
      playingColor: "Jugás con las {color}.",
      checkYourTurn: "¡Jaque! Tu turno",
      yourTurn: "Tu turno",
      checkTheirTurn: "Jaque. Turno de {rival}",
      theirTurn: "Turno de {rival}",
      yourRival: "tu rival",
      youTag: " (vos)",
      yourTime: "Tu tiempo",
      rivalTime: "Tiempo de tu rival",
      choosePiece: "Elegí la pieza",
      promotion: "Tu peón llegó. ¿En qué se convierte?",
      cancel: "Cancelar",
      drawSent: "Ofreciste tablas. Esperando a {rival}…",
      drawReceived: "{rival} te ofrece tablas.",
      drawAccept: "Aceptar tablas",
      drawDecline: "Seguir jugando",
      resignAsk: "¿Seguro que te rendís?",
      resignYes: "Sí, me rindo",
      resignNo: "No, seguir",
      offerDraw: "Ofrecer tablas",
      resign: "Rendirme",
      clocksWait: "Los relojes arrancan cuando los dos hayan movido.",
      leaveHelp: "Si tu rival no vuelve, podés salir: esta partida no cuenta.",
      leave: "Salir de la partida",
      result: "Resultado",
      series: "Serie",
      wantsRematch: "{rival} quiere la revancha.",
      rematchAsked: "Revancha pedida. Esperando a {rival}…",
      rematch: "Revancha",
      // Decided games say it from each side: [the winner's, the loser's].
      verdicts: {
        CHECKMATE: ["¡Jaque mate! Ganaste.", "Jaque mate: ganó {rival}."],
        RESIGN: ["¡Ganaste! {rival} se rindió.", "Te rendiste: ganó {rival}."],
        TIMEOUT: ["¡Ganaste! A {rival} se le acabó el tiempo.", "Se te acabó el tiempo: ganó {rival}."],
        STALEMATE: "Tablas: rey ahogado.",
        REPETITION: "Tablas: la misma posición tres veces.",
        FIFTY_MOVES: "Tablas: 50 jugadas sin capturas ni mover peones.",
        MATERIAL: "Tablas: no quedan piezas para dar mate.",
        AGREEMENT: "Tablas de común acuerdo.",
        TIMEOUT_MATERIAL: "Tablas: se acabó el tiempo, pero no había piezas para dar mate.",
      },
      over: "Partida terminada.",
      created: "Partida creada",
      challengeLink: "Te reto en Ajedrez: {link}",
      whatsapp: "Enviar por WhatsApp",
      copyLink: "Copiar enlace",
      copied: "Enlace copiado.",
      copyFailed: "No se pudo copiar. Mantené presionado el enlace para copiarlo.",
      waitingHelp: "Cuando tu amigo entre, se sortean los colores. El tiempo no corre hasta que los dos hayan movido.",
      createdSpoken: "Partida creada. Compartí el enlace con tu amigo.",
      moved: "{rival} movió de {from} a {to}. ",
      retryOffline: "Sin conexión. Reintentando…",
      retryServer: "El servidor no responde. Reintentando…",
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
        ILLEGAL_MOVE: "Esa jugada no se puede.",
        NOT_YOUR_TURN: "Ya no es tu turno.",
        OFFLINE: "Sin conexión. Revisá tu internet e intentá de nuevo.",
        NO_STORAGE: "Este navegador no puede guardar tu lugar. No cerrés esta pestaña.",
        UNEXPECTED: "Algo salió mal. Intentá de nuevo.",
      },
    },
    en: {
      name: "Chess",
      pageTitle: "Chess — URBANO Gaming",
      loading: "Loading…",
      back: "← Back to home",
      pieces: { p: "pawn", r: "rook", n: "knight", b: "bishop", q: "queen", k: "king" },
      rules: [
        "Classic chess: whoever gives checkmate wins.",
        "Each player has their own clock; if your time runs out, you lose.",
        "The clocks start once both players have made their first move.",
        "Tap a piece, then the square it goes to.",
      ],
      timePerPlayer: "Time per player",
      minutesPerPlayer: "Minutes per player",
      create: "Create game",
      accept: "Accept the challenge",
      challengedBy: "{rival} challenged you to Chess",
      you: "You",
      minutesEach: "{minutes} minutes per player.",
      another: "Create another game",
      full: "This room is already full",
      fullHelp: "Ask your friend for a new link or create your own game.",
      yourGame: "Is this your game? Sign in with your account.",
      seatTitle: "You are already in this game",
      seatText: "Your seat is on another phone or browser. If you continue here, the other one stops working.",
      seatTake: "Continue on this phone",
      seatLater: "Not now",
      seatStays: "Your seat stays on the other phone",
      waitingRival: "Waiting for a rival…",
      board: "Board",
      yourPiece: "your {piece}",
      rivalPiece: "{rival}'s {piece}",
      selected: "selected",
      canMove: "you can move here",
      inCheck: "in check",
      white: "white",
      black: "black",
      drawing: "Drawing colors… ",
      swapping: "Rematch: colors swap. ",
      playingColor: "You play {color}.",
      checkYourTurn: "Check! Your turn",
      yourTurn: "Your turn",
      checkTheirTurn: "Check. {rival}'s turn",
      theirTurn: "{rival}'s turn",
      yourRival: "your rival",
      youTag: " (you)",
      yourTime: "Your time",
      rivalTime: "Your rival's time",
      choosePiece: "Choose the piece",
      promotion: "Your pawn made it across. What does it become?",
      cancel: "Cancel",
      drawSent: "You offered a draw. Waiting for {rival}…",
      drawReceived: "{rival} offers you a draw.",
      drawAccept: "Accept draw",
      drawDecline: "Keep playing",
      resignAsk: "Are you sure you want to resign?",
      resignYes: "Yes, I resign",
      resignNo: "No, keep playing",
      offerDraw: "Offer a draw",
      resign: "Resign",
      clocksWait: "The clocks start once you've both moved.",
      leaveHelp: "If your rival doesn't come back, you can leave: this game doesn't count.",
      leave: "Leave the game",
      result: "Result",
      series: "Series",
      wantsRematch: "{rival} wants a rematch.",
      rematchAsked: "Rematch requested. Waiting for {rival}…",
      rematch: "Rematch",
      verdicts: {
        CHECKMATE: ["Checkmate! You win.", "Checkmate: {rival} wins."],
        RESIGN: ["You win! {rival} resigned.", "You resigned: {rival} wins."],
        TIMEOUT: ["You win! {rival} ran out of time.", "You ran out of time: {rival} wins."],
        STALEMATE: "Draw: stalemate.",
        REPETITION: "Draw: the same position three times.",
        FIFTY_MOVES: "Draw: 50 moves with no capture or pawn move.",
        MATERIAL: "Draw: not enough pieces left to checkmate.",
        AGREEMENT: "Draw by agreement.",
        TIMEOUT_MATERIAL: "Draw: time ran out, but there weren't enough pieces to checkmate.",
      },
      over: "Game over.",
      created: "Game created",
      challengeLink: "I challenge you to Chess: {link}",
      whatsapp: "Send on WhatsApp",
      copyLink: "Copy link",
      copied: "Link copied.",
      copyFailed: "Couldn't copy. Press and hold the link to copy it.",
      waitingHelp: "When your friend joins, colors are drawn. The time doesn't run until both of you have moved.",
      createdSpoken: "Game created. Share the link with your friend.",
      moved: "{rival} moved from {from} to {to}. ",
      retryOffline: "No connection. Retrying…",
      retryServer: "The server isn't responding. Retrying…",
      errors: {
        INVALID_NAME: "Your username can't be used in this game. Change it in your profile.",
        NAME_TAKEN: "Someone with your name is already in this game. If that's you, carry on from that phone; if not, change your username in your profile.",
        SIGN_IN_REQUIRED: "Sign in to play.",
        PROFILE_INCOMPLETE: "Finish creating your account to play.",
        ROOM_FULL: "This room is already full.",
        ROOM_NOT_FOUND: "There is no game with that code.",
        ROOM_CLOSED: "This room has closed.",
        INVALID_TOKEN: "Your seat in this game is no longer valid.",
        PLAYER_NOT_FOUND: "Your seat in this game is no longer valid.",
        ILLEGAL_MOVE: "That move isn't allowed.",
        NOT_YOUR_TURN: "It's no longer your turn.",
        OFFLINE: "No connection. Check your internet and try again.",
        NO_STORAGE: "This browser can't save your seat. Don't close this tab.",
        UNEXPECTED: "Something went wrong. Try again.",
      },
    },
  };

  // The seat or the room is gone: say so and offer to start another game.
  var TERMINAL = { INVALID_TOKEN: true, ROOM_CLOSED: true, ROOM_NOT_FOUND: true, PLAYER_NOT_FOUND: true };
  // The game moved on while the command travelled: reading the room again explains it better than a message.
  var QUIET = { STALE_MATCH: true, STALE_POSITION: true, MATCH_IN_PROGRESS: true, NOT_READY: true, NOT_PLAYING: true, NO_DRAW_OFFER: true };

  // Our own drawings, each in a 45 × 45 box. ["line", d] is drawn without fill.
  var SHAPES = {
    p: [
      ["path", "M18 18h9c2 0 2 2 0 2.6-1.2.4-2 .8-2 1.6 0 4 2.6 8.800 5.8 11.8H14.200c3.2-3 5.8-7.8 5.8-11.8 0-.8-.8-1.2-2-1.6-2-.6-2-2.6 0-2.6z"],
      ["circle", 22.5, 12.5, 5.8],
      ["path", "M11 40v-3.500c0-1.6 1.2-2.5 3-2.5h17c1.8 0 3 .9 3 2.5V40z"],
    ],
    r: [
      ["path", "M11.500 8h5.500v4h3.500V8h4v4H28V8h5.500v8.500L30 20v10.500l3 3.5H12l3-3.500V20l-3.5-3.500z"],
      ["path", "M10 40v-6h25v6z"],
    ],
    n: [
      ["path", "M15 34c0-7.500 6.500-9 8.500-13.500-2.500 1.700-6 1.800-8.500 4.500-2 2.200-5.5 1-5.500-1.500 0-2.500 3-5 5-8 1.100-1.800 1.500-4.200 4-6.200V4.500l4.500 4C31 9.500 35.500 17 35.500 25c0 4-.7 7-1 9z"],
      ["circle", 19.5, 15, 1.3],
      ["path", "M12 40v-6h24v6z"],
    ],
    b: [
      ["path", "M22.500 9.500c6.500 5 9.500 9.500 9.500 13.800 0 3.6-2.6 6.200-5 7.4l1.2 3.8H16.8l1.2-3.8c-2.4-1.2-5-3.8-5-7.4 0-4.3 3-8.800 9.500-13.800z"],
      ["circle", 22.5, 7, 2.6],
      ["line", "M22.500 16.500v8M18.500 20.500h8"],
      ["path", "M10 40v-2.500c3.5-2 8-3 12.500-3s9 1 12.500 3V40z"],
    ],
    q: [
      ["path", "M13 34L9 15.500l7.500 9.500 1.500-14 4.500 13.500L27 11l1.5 14 7.500-9.500L32 34z"],
      ["circle", 8.5, 13, 2.6],
      ["circle", 17.5, 9, 2.6],
      ["circle", 27.5, 9, 2.6],
      ["circle", 36.5, 13, 2.6],
      ["path", "M11 40v-2.500l2-3.5h19l2 3.5V40z"],
    ],
    k: [
      ["path", "M22.500 15c4 0 6 2.200 6 4.800 3.200-3 11-2.3 11 4 0 4.8-4.5 7-6.5 10.200H12c-2-3.200-6.5-5.4-6.5-10.2 0-6.3 7.800-7 11-4 0-2.6 2-4.8 6-4.8z"],
      ["path", "M20.800 3.500h3.4v3.3h3.4v3.4h-3.4V15h-3.400v-4.800h-3.400V6.800h3.4z"],
      ["path", "M11 40v-6h23v6z"],
    ],
  };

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
    minutes: 10,
    position: "", // match:ply, to drop a choice made on an earlier board
    selected: null,
    promotion: null,
    resigning: false,
    draw: null, // draws the screen that shows while this phone has no seat on the board; again when the language changes
    asking: false, // that screen is the offer to move a seat here
    notices: 0, // account notices heard: an answer about the seat that travelled across one is not used
    who: undefined, // the account the latest notice was about (null: signed out)
    declined: false, // «Ahora no»: a notice about the same account does not ask again
    stays: false, // that screen says the seat stays on the other phone: a note for whoever was signed in
    plain: null, // draws what a room's link shows without that offer
    plainKind: null, // "challenge", "full" or "gone"
    seatsTaken: 0, // times this page's seat got another token
    unsure: null, // when an answer to a command was lost: it may have been taken, so leaving is not offered until a later read
    noticed: null, // the code of the message in the banner
    retrying: null, // the code of the line under it
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

  // ------------------------------------------------------------------ words

  function lang() {
    return typeof UrbanoI18n !== "undefined" && UrbanoI18n.getLang() === "en" ? "en" : "es";
  }
  function fill(text, values) {
    return text.replace(/\{(\w+)\}/g, function (whole, name) {
      return values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole;
    });
  }
  function t(key, values) {
    return fill(TEXT[lang()][key], values);
  }
  function errorText(code) {
    var errors = TEXT[lang()].errors;
    return errors[code] || errors.UNEXPECTED;
  }
  function pieceName(letter) {
    return TEXT[lang()].pieces[letter.toLowerCase()];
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

  /** The drawing of a piece: a capital letter is white. */
  function piece(letter) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 45 45");
    svg.setAttribute("class", "chess-piece " + (letter === letter.toUpperCase() ? "is-white" : "is-black"));
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    SHAPES[letter.toLowerCase()].forEach(function (part) {
      var node = doc.createElementNS(ns, part[0] === "circle" ? "circle" : "path");
      if (part[0] === "circle") {
        node.setAttribute("cx", part[1]);
        node.setAttribute("cy", part[2]);
        node.setAttribute("r", part[3]);
      } else node.setAttribute("d", part[1]);
      if (part[0] === "line") node.setAttribute("class", "detail");
      svg.appendChild(node);
    });
    return svg;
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
    app.noticed = code;
    banner.textContent = errorText(code);
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
    }, 5000);
  }

  function setRetrying(code) {
    var line = doc.getElementById("offline");
    app.retrying = code;
    line.textContent = !code ? "" : t(code === "OFFLINE" ? "retryOffline" : "retryServer");
    line.hidden = !code;
  }

  function announce(text) {
    doc.getElementById("announce").textContent = text;
  }

  // ------------------------------------------------------------------ shared pieces

  function title(text) {
    var mark = el("img", { class: "chess-mark", src: "/ajedrez-mark.svg", alt: "" });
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
  function show(node) {
    main.textContent = "";
    main.appendChild(node);
  }
  /** The way out of every screen where no game is being played. */
  function backLink() {
    return el("a", { class: "ug-back chess-back", href: "/" }, t("back"));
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
    return rival ? rival.displayName : t("yourRival");
  }
  /** The king of the colour this side plays, or played. */
  function kingOf(view, side) {
    return view.match && view.match.white !== side ? "k" : "K";
  }

  /** Who is who, before and after the board. */
  function arena(home, away, you, winner, pieces) {
    function side(which, name) {
      return el(
        "div",
        {
          class: "duel-side " + (which === "HOME" ? "duel-home" : "duel-away") + (away === null && which === "AWAY" ? " ghost" : ""),
          "data-you": you === which,
          "data-won": winner === which,
        },
        pieces ? el("span", { class: "piece" }, piece(pieces[which])) : null,
        el("span", { class: "name" }, name === null ? t("waitingRival") : name)
      );
    }
    return el("div", { class: "duel-arena" }, side("HOME", home), el("span", { class: "duel-vs" }, "vs"), side("AWAY", away));
  }
  function roomArena(view, winner) {
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    var pieces = view.match ? { HOME: kingOf(view, "HOME"), AWAY: kingOf(view, "AWAY") } : null;
    return arena(home ? home.displayName : "", away ? away.displayName : null, view.you, winner, pieces);
  }

  // ------------------------------------------------------------------ the board

  /** The 64 squares of a FEN, a8 first. */
  function squaresOf(fen) {
    var squares = [];
    fen.split(" ")[0].split("/").join("").split("").forEach(function (ch) {
      if (ch >= "1" && ch <= "8") for (var i = 0; i < Number(ch); i++) squares.push("");
      else squares.push(ch);
    });
    return squares;
  }
  function nameOfSquare(index) {
    return FILES.charAt(index % 8) + (8 - Math.floor(index / 8));
  }

  /** The board as this player sees it: their colour at the bottom. A square is a button only while `onTap` is given. */
  function board(view, onTap) {
    var match = view.match;
    var squares = squaresOf(match.fen);
    var flipped = match.white !== view.you;
    var targets = {};
    if (onTap && app.selected) {
      match.legal.forEach(function (move) {
        if (move.slice(0, 2) === app.selected) targets[move.slice(2, 4)] = true;
      });
    }
    var last = match.lastMove ? [match.lastMove.slice(0, 2), match.lastMove.slice(2, 4)] : [];
    var checkedKing = match.check ? (match.fen.split(" ")[1] === "w" ? "K" : "k") : null;
    var mineIsWhite = !flipped;
    var grid = el("div", { class: "board chess-board", role: "group", "aria-label": t("board") });
    for (var seen = 0; seen < 64; seen++) grid.appendChild(square(flipped ? 63 - seen : seen, seen));
    return grid;

    function square(index, at) {
      var name = nameOfSquare(index);
      var letter = squares[index];
      var classes = [(Math.floor(index / 8) + (index % 8)) % 2 ? "dark" : "light"];
      var label = name;
      if (letter) {
        var mine = (letter === letter.toUpperCase()) === mineIsWhite;
        label += ", " + t(mine ? "yourPiece" : "rivalPiece", { piece: pieceName(letter), rival: rivalName(view) });
      }
      if (last.indexOf(name) >= 0) classes.push("is-last");
      if (onTap && app.selected === name) {
        classes.push("is-selected");
        label += ", " + t("selected");
      }
      if (targets[name]) {
        classes.push(letter ? "is-capture" : "is-target");
        label += ", " + t("canMove");
      }
      if (checkedKing && letter === checkedKing) {
        classes.push("in-check");
        label += ", " + t("inCheck");
      }
      return el(
        "button",
        {
          type: "button",
          class: classes.join(" "),
          "aria-label": label,
          "data-square": name,
          "data-focus": "square-" + name,
          disabled: !onTap,
          on: onTap ? { click: function () { onTap(name); } } : null,
        },
        letter ? piece(letter) : null,
        at % 8 === 0 ? el("span", { class: "coord rank", "aria-hidden": "true" }, name.charAt(1)) : null,
        at >= 56 ? el("span", { class: "coord file", "aria-hidden": "true" }, name.charAt(0)) : null
      );
    }
  }

  /** A tap on the board: choose a piece of yours, then where it goes. */
  function tap(name) {
    var match = app.view && app.view.match;
    if (!match || app.busy) return;
    if (app.selected) {
      var wanted = app.selected + name;
      var options = match.legal.filter(function (move) {
        return move.slice(0, 4) === wanted;
      });
      if (options.length > 1) {
        app.promotion = wanted;
        return render();
      }
      if (options.length === 1) return move(app.selected, name, null);
    }
    var movable = match.legal.some(function (move) {
      return move.slice(0, 2) === name;
    });
    app.selected = movable && app.selected !== name ? name : null;
    app.promotion = null;
    render();
  }

  function move(from, to, promotion) {
    var body = { matchNumber: app.view.match.number, from: from, to: to };
    if (promotion) body.promotion = promotion;
    app.selected = null;
    app.promotion = null;
    command("move", "/api/chess/room/move", body);
  }

  // ------------------------------------------------------------------ playing

  function started(view) {
    return serverTime() >= view.match.turnOpensAt;
  }

  function colorWord(view) {
    return t(view.match.white === view.you ? "white" : "black");
  }

  function statusOf(view) {
    var match = view.match;
    if (!started(view)) return t(match.number === 1 ? "drawing" : "swapping") + t("playingColor", { color: colorWord(view) });
    if (match.turn === view.you) return t(match.check ? "checkYourTurn" : "yourTurn");
    return t(match.check ? "checkTheirTurn" : "theirTurn", { rival: rivalName(view) });
  }

  function playerBar(view, side) {
    var who = player(view, side);
    return el(
      "div",
      { class: "chess-player" + (view.match.turn === side ? " is-turn" : "") },
      piece(kingOf(view, side)),
      el("span", { class: "chess-name" }, who.displayName, side === view.you ? t("youTag") : ""),
      el("span", { class: "chess-clock", "data-side": side, role: "timer", "aria-label": t(side === view.you ? "yourTime" : "rivalTime") })
    );
  }

  function promotionPicker(view) {
    var from = app.promotion.slice(0, 2);
    var to = app.promotion.slice(2);
    var white = view.match.white === view.you;
    return el(
      "div",
      { class: "chess-ask", role: "group", "aria-label": t("choosePiece") },
      el("p", {}, t("promotion")),
      el(
        "div",
        { class: "chess-pick" },
        PROMOTIONS.map(function (kind) {
          return el(
            "button",
            { type: "button", class: "tile", "data-focus": "promote-" + kind, on: { click: function () { move(from, to, kind); } } },
            piece(white ? kind.toUpperCase() : kind),
            pieceName(kind).charAt(0).toUpperCase() + pieceName(kind).slice(1)
          );
        })
      ),
      button(t("cancel"), "btn-ghost", function () {
        app.promotion = null;
        app.selected = null;
        render();
      })
    );
  }

  function drawOffer(view) {
    var match = view.match;
    if (!match.drawOfferedBy) return null;
    if (match.drawOfferedBy === view.you) return el("div", { class: "submitted-note", role: "status" }, t("drawSent", { rival: rivalName(view) }));
    function answer(action) {
      return function () {
        command("draw", "/api/chess/room/draw", { matchNumber: match.number, action: action });
      };
    }
    return el(
      "div",
      { class: "chess-ask", role: "status" },
      el("p", {}, t("drawReceived", { rival: rivalName(view) })),
      el(
        "div",
        { class: "chess-actions" },
        button(t("drawAccept"), "btn-primary", answer("ACCEPT"), { "data-focus": "accept", disabled: !!app.busy }),
        button(t("drawDecline"), "btn-secondary", answer("DECLINE"), { "data-focus": "decline", disabled: !!app.busy })
      )
    );
  }

  function matchActions(view) {
    var match = view.match;
    function ask(value) {
      return function () {
        app.resigning = value;
        render();
      };
    }
    if (app.resigning) {
      return el(
        "div",
        { class: "chess-ask" },
        el("p", {}, t("resignAsk")),
        el(
          "div",
          { class: "chess-actions" },
          button(
            t("resignYes"),
            "btn-danger",
            function () {
              app.resigning = false;
              command("resign", "/api/chess/room/resign", { matchNumber: match.number });
            },
            { "data-focus": "resign-yes", disabled: !!app.busy }
          ),
          button(t("resignNo"), "btn-secondary", ask(false), { "data-focus": "resign-no" })
        )
      );
    }
    return el(
      "div",
      { class: "chess-actions" },
      button(
        t("offerDraw"),
        "btn-secondary",
        function () {
          command("draw", "/api/chess/room/draw", { matchNumber: match.number, action: "OFFER" });
        },
        { "data-focus": "offer", disabled: !!app.busy || !!match.drawOfferedBy }
      ),
      button(t("resign"), "btn-ghost", ask(true), { "data-focus": "resign" })
    );
  }

  /**
   * Whether walking away still costs nothing: no clock runs and this player has not moved. While none runs only White can
   * have moved, and Black's reply is what starts White's clock.
   */
  function canLeave(view) {
    var match = view.match;
    return !match.clockRunning && (match.ply === 0 || match.white !== view.you);
  }

  /** Before any clock runs, a rival who left would be waited for without end: this phone may walk away. */
  function leaveOffer() {
    return el(
      "div",
      { class: "chess-leave" },
      hint(t("leaveHelp")),
      button(t("leave"), "btn-ghost", leaveGame, { "data-focus": "leave", disabled: !!app.busy })
    );
  }

  /** Back to the start. The seat stays saved, so the same link brings the game back. */
  function leaveGame() {
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    doc.getElementById("status-banner").hidden = true;
    app.code = app.token = app.view = app.busy = app.signature = app.selected = app.promotion = null;
    app.resigning = false;
    app.position = "";
    root.history.replaceState(null, "", PATH);
    startCreate();
    var heading = main.querySelector("[data-heading]");
    if (heading) heading.focus({ preventScroll: true });
  }

  function renderPlay(view) {
    var match = view.match;
    var mine = match.turn === view.you && started(view);
    return card(
      "card-glow",
      playerBar(view, rivalSide(view)),
      board(view, mine && !app.busy ? tap : null),
      playerBar(view, view.you),
      el(
        "h2",
        {
          class: "turn" + (match.check && mine ? " checked" : mine ? " mine" : ""),
          tabindex: "-1",
          "data-heading": true,
          "data-focus": "heading",
          "data-opening": !started(view),
        },
        statusOf(view)
      ),
      match.clockRunning ? null : hint(t("clocksWait")),
      app.promotion && mine ? promotionPicker(view) : null,
      drawOffer(view),
      matchActions(view),
      canLeave(view) && !app.resigning && app.unsure === null ? leaveOffer() : null
    );
  }

  // ------------------------------------------------------------------ the result

  function verdictOf(view) {
    var match = view.match;
    var won = match.winner === view.you;
    var text = TEXT[lang()].verdicts[match.endReason] || t("over");
    if (Array.isArray(text)) text = text[won ? 0 : 1];
    return { tone: won ? "exp-celebrate" : "tone-neutral", text: fill(text, { rival: rivalName(view) }) };
  }

  function renderResult(view) {
    var match = view.match;
    var verdict = verdictOf(view);
    var me = player(view, view.you);
    var rival = player(view, rivalSide(view));
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return card(
      match.winner ? "card-gold ug-win" : "card-glow",
      backLink(),
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, t("result")),
      roomArena(view, match.winner),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, t("series")), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      board(view, null),
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, t("wantsRematch", { rival: rival.displayName })) : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, t("rematchAsked", { rival: rival.displayName }))
        : button(
            t("rematch"),
            "btn-primary",
            function () {
              command("rematch", "/api/chess/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({
            family: "chess",
            token: app.token,
            current: "ajedrez",
            code: app.code,
            // Only tells one panel from another: after a seat moved here, a new panel asks with the new token.
            match: match.number + (app.seatsTaken ? "." + app.seatsTaken : ""),
            rival: rival.displayName,
          })
        : null
    );
  }

  // ------------------------------------------------------------------ before the room

  /** A screen for a phone with no seat on the board. `draw` runs again when the language changes. */
  function before(draw) {
    app.draw = draw;
    app.asking = app.stays = false;
    app.screen = "before";
    draw();
  }

  /** Keeps what a room's link shows without the offer to move a seat here, to come back to it. */
  function plain(kind, draw) {
    app.plainKind = kind;
    app.plain = draw;
  }

  function showLoading() {
    app.draw = function () {
      show(card("", el("p", { class: "waiting" }, t("loading"))));
    };
    app.draw();
  }

  /** Where a seat is taken: who plays (public/playGate.js) and, with an account, the button, which the screen names. */
  function seatForm(action, run, extra) {
    var submit = el("button", { type: "submit", class: "btn-primary wide" });
    var form = el("form", { novalidate: true, "data-form": action }, extra || null, root.PlayGate.block(submit), submit);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      run(submit);
    });
    return { form: form, submit: submit };
  }

  function rules() {
    return el(
      "ul",
      { class: "rules" },
      TEXT[lang()].rules.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  /** How long each one has: three choices, marked without redrawing the form. The screen writes the words. */
  function timeChoice() {
    var group = el("div", { class: "chess-times", role: "radiogroup" });
    function choose(index) {
      app.minutes = TIMES[index];
      [].forEach.call(group.children, function (one, i) {
        one.setAttribute("aria-checked", i === index ? "true" : "false");
        one.setAttribute("tabindex", i === index ? "0" : "-1");
      });
    }
    TIMES.forEach(function (minutes, index) {
      group.appendChild(
        el(
          "button",
          {
            type: "button",
            role: "radio",
            class: "btn-ghost tile",
            "aria-checked": minutes === app.minutes ? "true" : "false",
            tabindex: minutes === app.minutes ? "0" : "-1",
            on: {
              click: function () {
                choose(index);
              },
            },
          },
          minutes + " min"
        )
      );
    });
    // A radio group: the arrows move the choice.
    group.addEventListener("keydown", function (event) {
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      var next = (TIMES.indexOf(app.minutes) + step + TIMES.length) % TIMES.length;
      choose(next);
      group.children[next].focus();
    });
    return { label: el("span", { class: "chess-label" }), group: group };
  }

  function startCreate() {
    // Made once: a change of language keeps the code typed and the time chosen.
    var entry = root.RoomShare.codeEntry();
    var times = timeChoice();
    var seat = seatForm("create", create, [times.label, times.group]);
    app.plain = null;
    before(function () {
      seat.submit.textContent = t("create");
      times.label.textContent = t("timePerPlayer");
      times.group.setAttribute("aria-label", t("minutesPerPlayer"));
      show(card("card-glow", backLink(), title(t("name")), root.OtroJuego ? root.OtroJuego.intro("ajedrez") : null, entry, rules(), seat.form));
    });
  }

  /** Creating and joining carry the account: the server takes the player's name from it. */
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
        if (path === "/api/chess/rooms" && root.OtroJuego) root.OtroJuego.created("ajedrez", result.body.state.code);
        return enter(result.body, sentAt);
      }
      onError(errorOf(result));
    });
  }

  function create(submit) {
    takeSeat(submit, "/api/chess/rooms", { minutes: app.minutes }, notify);
  }

  function join(submit) {
    takeSeat(submit, "/api/chess/rooms/" + encodeURIComponent(app.code) + "/join", {}, function (code) {
      // The person asked to get in: whatever they answered before, the question may be asked again.
      app.declined = false;
      // Another tab of this browser may have taken the seat.
      if (code === "ROOM_FULL" && savedToken(app.code)) return resume();
      if (code === "ROOM_FULL" || code === "NAME_TAKEN") return refused(code);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  /** The room did not let this account in: perhaps because it is in it already, from another phone. */
  function refused(code) {
    askSeat().then(function (seat) {
      if (app.view || app.token) return;
      if (code === "ROOM_FULL") plain("full", renderFull);
      if (seat.side) return offerSeat(seat.side);
      if (code === "ROOM_FULL") return renderFull(seat.signedOut);
      notify(code);
    });
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.code = body.state.code;
    app.token = body.token;
    app.gone = false; // the page may have said the seat was lost before getting this one
    app.view = app.signature = null;
    app.position = "";
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    root.history.replaceState(null, "", PATH + "/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  /** A link to a room this phone holds no seat of: the invitation, that it is full, or the seat that can move here. */
  function startChallenge() {
    var notices = app.notices;
    Promise.all([api("GET", "/api/chess/rooms/" + encodeURIComponent(app.code)), lookForSeat()]).then(function (answers) {
      var result = answers[0];
      if (result.status === 200) {
        setRetrying(null);
        var preview = result.body;
        if (preview.open) {
          plain("challenge", function () {
            renderChallenge(preview);
          });
        } else plain("full", renderFull);
        // Who is signed in may have changed while these travelled: then the seat is asked about again.
        return Promise.resolve(notices === app.notices ? answers[1] : askSeat()).then(function (seat) {
          if (app.view || app.token) return;
          if (seat.side) return offerSeat(seat.side);
          app.plain(seat.signedOut);
        });
      }
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      setRetrying(code);
      root.setTimeout(startChallenge, RETRY_MS);
    });
  }

  function renderChallenge(preview) {
    var seat = seatForm("join", join);
    before(function () {
      seat.submit.textContent = t("accept");
      show(
        card(
          "card-glow",
          backLink(),
          title(t("challengedBy", { rival: preview.challenger })),
          arena(preview.challenger, t("you"), null, null, null),
          hint(t("minutesEach", { minutes: preview.minutes })),
          rules(),
          seat.form
        )
      );
    });
    if (root.OtroJuego) root.OtroJuego.join(app.code, seat.form);
  }

  function newGame() {
    return el("a", { class: "btn-primary wide", href: PATH }, t("another"));
  }
  /** For someone looking for their own game on a phone that is not signed in. */
  function owner(box) {
    return el("div", { class: "chess-own" }, hint(t("yourGame")), box);
  }
  function renderFull(signedOut) {
    var box = signedOut ? root.PlayGate.block(null) : null;
    before(function () {
      show(card("", backLink(), title(t("full")), hint(t("fullHelp")), newGame(), box ? owner(box) : null));
    });
  }
  /** The room, or this phone's seat of it, is gone: say so and offer another game. */
  function leave(code, signedOut) {
    app.gone = true;
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    if (app.code) forgetToken(app.code);
    app.token = app.view = app.busy = null;
    var box = signedOut ? root.PlayGate.block(null) : null;
    before(function () {
      show(card("", backLink(), title(errorText(code)), newGame(), box ? owner(box) : null));
    });
  }

  // ------------------------------------------------------------------ the seat on another phone

  function seatPath() {
    return "/api/chess/rooms/" + encodeURIComponent(app.code) + "/seat";
  }

  /**
   * Whether the signed-in account holds a seat in this room. Only reads. {side} when it does; {side: null} when it does
   * not or the question cannot be answered (then with unknown), with signedOut when there is no account to ask about.
   */
  function lookForSeat() {
    var path = seatPath();
    return root.PlayGate.token()
      .then(function (account) {
        if (!account) return { side: null, signedOut: true };
        return api("POST", path, {}, account).then(function (result) {
          var seat = result.status === 200 && result.body.seat;
          // Not reached, or turned away for now: whether there is a seat is not known.
          if (result.status === 0 || result.status === 429 || result.status >= 500) return { side: null, unknown: true };
          return { side: seat ? seat.side : null };
        });
      })
      .catch(function () {
        return { side: null, unknown: true };
      });
  }

  /** lookForSeat, asked again if an account notice arrives while the answer travels: it may be about whoever was there before. */
  function askSeat() {
    var notices = app.notices;
    return lookForSeat().then(function (seat) {
      return notices === app.notices ? seat : askSeat();
    });
  }

  /** The offer to move the account's seat here. Nothing moves without a tap. */
  function offerSeat(side) {
    // Turning down one's own invitation must not show it back as somebody else's challenge.
    var own = side === "HOME" && app.plainKind === "challenge";
    function later() {
      app.declined = true;
      if (own) return renderStays();
      app.plain(false);
    }
    before(function () {
      show(
        card(
          "card-glow",
          backLink(),
          title(t("seatTitle")),
          el("p", { class: "chess-seat" }, t("seatText")),
          button(t("seatTake"), "btn-primary", takeBack, { "data-focus": "take", disabled: app.busy === "take" }),
          button(t("seatLater"), "btn-ghost", later, { "data-focus": "later" })
        )
      );
    });
    app.asking = true;
    announce(t("seatTitle") + ". " + t("seatText"));
  }

  function renderStays() {
    before(function () {
      show(card("", backLink(), title(t("seatStays")), newGame()));
    });
    app.stays = true;
  }

  /** Moves the account's seat to this phone: the other one stops working. */
  function takeBack() {
    if (app.busy) return;
    app.busy = "take";
    app.draw();
    var sentAt = monotonic();
    asPlayer(seatPath(), { take: true }).then(function (result) {
      app.busy = null;
      if (result.status === 200 && result.body.token) {
        app.seatsTaken += 1;
        return enter(result.body, sentAt);
      }
      // No seat to move any more (the room closed, or somebody else is signed in): read the link again.
      if (result.status === 404) return startChallenge();
      notify(errorOf(result));
      if (app.draw) app.draw();
    });
  }

  /** The server will not serve this phone's seat any more. */
  function ended(code) {
    if (code === "INVALID_TOKEN" || code === "PLAYER_NOT_FOUND") return seatLost(code);
    leave(code);
  }

  /** The seat may have moved to another phone or browser: then this one can ask for it back. */
  function seatLost(code) {
    var saved = savedToken(app.code);
    if (saved && saved !== app.token) {
      // Another tab of this browser took it meanwhile.
      app.token = saved;
      app.busy = null;
      app.seatsTaken += 1;
      return schedulePoll(0);
    }
    app.gone = true;
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    forgetToken(app.code);
    app.token = app.view = app.busy = null;
    showLoading();
    plain("gone", function (signedOut) {
      leave(code, signedOut);
    });
    app.declined = false; // a seat was just lost: this is a new question
    askSeat().then(function (seat) {
      if (app.view || app.token) return; // taken back meanwhile, from the offer that an account notice put up
      if (seat.side) return offerSeat(seat.side);
      app.plain(seat.signedOut);
    });
  }

  /** The account a sign-in state is about; null when there is none. */
  function accountOf(state) {
    return (state && (state.authUserId || state.displayName)) || null;
  }

  /**
   * Somebody signed in, out, or as someone else while a room's link is on screen with no seat of it: the offer follows
   * whoever is signed in now. A game on the board and the create screen are about no other phone.
   */
  function accountChanged(state) {
    var who = accountOf(state);
    // «Ahora no» was that account's answer: it does not stand for another one.
    if (app.who !== undefined && who !== app.who) app.declined = false;
    app.who = who;
    app.notices += 1;
    if (!app.code || app.view || app.token || !app.plain) return;
    if (!state || state.status !== "authenticated") {
      if (app.asking || app.stays) app.plain(true);
      return;
    }
    // The same account has already said «Ahora no»: its screen stays.
    if (app.declined) return;
    var notices = app.notices;
    lookForSeat().then(function (seat) {
      // A later notice has its own question, and «Ahora no» may have been tapped meanwhile.
      if (notices !== app.notices || app.declined) return;
      // An answer that could not be had changes nothing: the notice may only be the page learning who was there all along.
      if (app.view || app.token || app.busy || seat.unknown) return;
      if (seat.side) {
        if (!app.asking) offerSeat(seat.side);
      } else if (app.asking || app.stays || main.querySelector(".chess-own")) app.plain(false);
    });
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
    return card(
      "card-glow",
      backLink(),
      title(t("created")),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      hint(t("minutesEach", { minutes: view.minutes })),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent(t("challengeLink", { link: link })),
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
      hint(t("waitingHelp"))
    );
  }

  var SCREENS = { waiting: renderWaiting, play: renderPlay, result: renderResult };

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "PLAYING") return "play";
    return "result";
  }

  function spoken(view, screen) {
    if (screen === "waiting") return t("createdSpoken");
    if (screen === "result") return verdictOf(view).text;
    var last = view.match.lastMove;
    var theirs =
      last && view.match.turn === view.you ? t("moved", { rival: rivalName(view), from: last.slice(0, 2), to: last.slice(2, 4) }) : "";
    return theirs + statusOf(view);
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    app.draw = app.plain = null; // on the board, or waiting at it: nothing from before the room applies
    app.asking = false;
    var screen = screenOf(view);
    var position = view.match ? view.match.number + ":" + view.match.ply + ":" + screen : "";
    if (position !== app.position) {
      app.position = position;
      app.selected = null;
      app.promotion = null;
      app.resigning = false;
    }
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    var signature = JSON.stringify([lang(), shown, app.busy, app.unsure, app.selected, app.promotion, app.resigning, screen === "play" && started(view)]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      show(SCREENS[screen](view));
      app.signature = signature;
      var key = screen + ":" + (screen === "play" ? position + ":" + started(view) : view.match ? view.match.number : 0);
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

  function clockText(ms) {
    var seconds = Math.ceil(ms / 1000);
    return Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
  }

  /** The two clocks: only the one whose turn it is runs, and only once both have moved. */
  function tick() {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING") return;
    var match = view.match;
    [].forEach.call(main.querySelectorAll(".chess-clock"), function (clock) {
      var side = clock.getAttribute("data-side");
      var left = match.clockMs[side];
      if (match.turn === side && match.clockRunning) left = Math.max(0, left - Math.max(0, serverTime() - match.turnOpensAt));
      clock.textContent = clockText(left);
      clock.classList.toggle("is-low", left < LOW_MS);
    });
    // The pause is over and white may move: rebuild so that the board can be tapped.
    if (started(view) && main.querySelector(".turn[data-opening]")) render();
  }

  function apply(view, sentAt) {
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
    // Only a read asked for after the answer was lost says how things stand.
    if (app.unsure !== null && sentAt >= app.unsure) app.unsure = null;
    app.view = view;
    render();
  }

  function pollDelay() {
    var view = app.view;
    if (!view) return RETRY_MS;
    if (view.status !== "PLAYING") return IDLE_POLL_MS;
    var match = view.match;
    if (!match.clockRunning) return PLAY_POLL_MS; // no flag to watch for
    var flag = match.turnOpensAt + match.clockMs[match.turn] + GRACE_MS + 100;
    return Math.max(300, Math.min(PLAY_POLL_MS, flag - serverTime()));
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
    var token = app.token;
    api("GET", "/api/chess/room").then(function (result) {
      app.reading = false;
      if (app.gone) return;
      if (token !== app.token) {
        // The seat was given up or replaced while this travelled.
        app.readAgain = false;
        return schedulePoll(0);
      }
      var delay;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
      } else {
        var code = errorOf(result);
        if (TERMINAL[code]) return ended(code);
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
    var token = app.token;
    api("POST", path, body).then(function (result) {
      if (app.gone || token !== app.token) return;
      app.busy = null;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
        render();
        schedulePoll();
        return;
      }
      var code = errorOf(result);
      if (TERMINAL[code]) return ended(code);
      // No answer, or one that says nothing: the command may have been taken all the same.
      if (result.status === 0 || result.status >= 500 || !result.body.error) app.unsure = monotonic();
      if (!QUIET[code]) notify(code);
      render();
      refresh();
    });
  }

  // ------------------------------------------------------------------ language

  /** What the page says outside the screen. */
  function dress() {
    doc.title = t("pageTitle");
    var heading = doc.querySelector("h1.sr-only");
    if (heading) heading.textContent = t("name");
  }

  /** Says what is on screen again, in the language just chosen. */
  function relabel() {
    dress();
    var banner = doc.getElementById("status-banner");
    if (!banner.hidden) banner.textContent = errorText(app.noticed);
    setRetrying(app.retrying);
    if (app.view && !app.gone) render();
    else if (app.draw) app.draw();
  }

  // ------------------------------------------------------------------ start

  function resume() {
    app.token = savedToken(app.code);
    refresh();
  }

  var address = /^\/ajedrez\/([^/]+?)\/?$/.exec(root.location.pathname);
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

  if (typeof UrbanoI18n !== "undefined") UrbanoI18n.onChange(relabel);
  else {
    // Nothing here could change the language, so the switch does not offer to.
    var switcher = doc.querySelector(".lang-switch");
    if (switcher) switcher.hidden = true;
  }
  if (typeof UrbanoAuth !== "undefined" && typeof UrbanoAuth.onIdentityChange === "function") {
    // Who is there as the page loads, so that the first notice can be told apart from a change of account.
    if (typeof UrbanoAuth.getState === "function") {
      Promise.resolve(UrbanoAuth.getState({ remembered: true })).then(
        function (state) {
          if (app.who === undefined) app.who = accountOf(state);
        },
        function () {}
      );
    }
    Promise.resolve(UrbanoAuth.onIdentityChange(accountChanged)).catch(function () {});
  }

  dress();
  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    showLoading();
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
