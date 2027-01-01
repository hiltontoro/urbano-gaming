// URBANO Gaming — Tic Tac Toe and 4 en línea. /tictactoe and /cuatro create; /<game>/CODE (or /linea/CODE) joins or
// continues.
//
// What this phone keeps: localStorage "urbano.linea.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Linea-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good.
//
// A phone without it, signed in as one of the two players, is offered that seat («Seguir en este teléfono»). It moves only
// with that tap, and the other phone's token stops working then.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
//
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish where that is not loaded.
//
// The server decides everything (whose turn it is, where a piece lands, who won). This page only shows it, and counts down
// against the server's clock.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.linea.v1:";
  var TOKEN_HEADER = "x-linea-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  var GAMES = {
    TICTACTOE: {
      name: "Tic Tac Toe", path: "/tictactoe", mark: "/tictactoe-mark.svg", rows: 3, cols: 3,
      pieces: { HOME: "✕", AWAY: "○" },
      rules: ["rules.marks", "rules.three", "rules.time"],
    },
    FOUR: {
      name: "4 en línea", en: "4 in a row", path: "/cuatro", mark: "/cuatro-mark.svg", rows: 6, cols: 7,
      pieces: { HOME: "●", AWAY: "●" },
      rules: ["rules.drop", "rules.four", "rules.time"],
    },
  };
  var LETTERS = "ABCDEFG";
  var MISSED_TO_LOSE = 3;
  var GRACE_MS = 1000;
  var PLAY_POLL_MS = 1500;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 250;
  var TIMEOUT_MS = 8000;
  var SEAT_PATIENCE_MS = 2500; // how long a room link waits to hear of a seat before it shows the rest

  var WORDS = {
    es: {
      "rules.marks": "Uno juega con ✕ y el otro con ○.",
      "rules.three": "Gana quien ponga 3 en línea.",
      "rules.drop": "Tocá una columna: tu ficha cae hasta abajo.",
      "rules.four": "Gana quien ponga 4 en línea.",
      "rules.time": "60 segundos por turno; si dejás pasar 3 seguidos, perdés.",
      "error.INVALID_NAME": "Tu nombre de usuario no se puede usar en este juego. Cambialo en tu perfil.",
      "error.NAME_TAKEN": "Ya hay alguien con tu nombre en esta partida. Si sos vos, seguí desde ese teléfono; si no, cambiá tu nombre de usuario en tu perfil.",
      "error.SIGN_IN_REQUIRED": "Iniciá sesión para jugar.",
      "error.PROFILE_INCOMPLETE": "Terminá de crear tu cuenta para jugar.",
      "error.ROOM_FULL": "Esta sala ya está llena.",
      "error.ROOM_NOT_FOUND": "No existe una partida con ese código.",
      "error.ROOM_CLOSED": "Esta sala ya se cerró.",
      "error.INVALID_TOKEN": "Tu lugar en esta partida ya no es válido.",
      "error.PLAYER_NOT_FOUND": "Tu lugar en esta partida ya no es válido.",
      "error.SEAT_NOT_FOUND": "Ya no encontramos tu lugar en esta partida.",
      "error.CELL_TAKEN": "Ahí ya no cabe otra ficha.",
      "error.NOT_YOUR_TURN": "Ya no es tu turno.",
      "error.OFFLINE": "Sin conexión. Revisá tu internet e intentá de nuevo.",
      "error.NO_STORAGE": "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
      "error.UNEXPECTED": "Algo salió mal. Intentá de nuevo.",
      "retry.offline": "Sin conexión. Reintentando…",
      "retry.server": "El servidor no responde. Reintentando…",
      loading: "Cargando…",
      back: "← Volver al inicio",
      create: "Crear partida",
      another: "Crear otra partida",
      challenged: "{name} te retó en {game}",
      accept: "Aceptar el reto",
      you: "Vos",
      rival: "tu rival",
      "arena.waiting": "Esperando rival…",
      "full.title": "Esta sala ya está llena",
      "full.hint": "Pedile a tu amigo un enlace nuevo o creá tu partida.",
      signInToContinue: "Si sos uno de los dos, iniciá sesión para seguir tu partida.",
      "seat.title": "Ya estás en esta partida",
      "seat.text": "Tu lugar está en otro teléfono o navegador. Si seguís acá, el otro deja de funcionar.",
      "seat.take": "Seguir en este teléfono",
      "seat.no": "Ahora no",
      "seat.stays": "Tu lugar sigue en el otro teléfono",
      created: "Partida creada",
      stay: "Quedate acá: el reloj empieza cuando tu amigo entre.",
      toss: "Cuando tu amigo entre, se sortea quién empieza.",
      share: "Te reto en {game}: {link}",
      whatsapp: "Enviar por WhatsApp",
      copy: "Copiar enlace",
      "copy.done": "Enlace copiado.",
      "copy.failed": "No se pudo copiar. Mantené presionado el enlace para copiarlo.",
      board: "Tablero",
      "cell.yours": ", tuya",
      "cell.theirs": ", de {name}",
      "cell.winning": ", línea ganadora",
      "open.first": "Sorteando quién empieza…",
      "open.mine": "Revancha: empezás vos",
      "open.theirs": "Revancha: empieza {name}",
      "turn.mine": "Tu turno",
      "turn.theirs": "Turno de {name}",
      clock: "Tiempo restante",
      legend: "Vos jugás con ",
      "missed.mine": "Dejaste pasar {missed} de {max} turnos. A los {max} seguidos perdés.",
      "missed.theirs": "{name} dejó pasar {missed} de {max} turnos.",
      "verdict.voided": "Partida anulada: nadie estaba jugando.",
      "verdict.draw": "Empate: el tablero se llenó.",
      "verdict.won": "¡Ganaste!",
      "verdict.wonForfeit": "¡Ganaste! {name} dejó pasar {max} turnos.",
      "verdict.lost": "Ganó {name}",
      "verdict.lostForfeit": "Ganó {name}: dejaste pasar {max} turnos.",
      result: "Resultado",
      series: "Serie",
      "rematch.asked": "{name} quiere la revancha.",
      "rematch.waiting": "Revancha pedida. Esperando a {name}…",
      rematch: "Revancha",
      "say.created": "Partida creada. Compartí el enlace con tu amigo.",
      "say.move": "{name} jugó en {cell}. ",
      "say.mine": "Tu turno.",
      "say.theirs": "Turno de {name}.",
    },
    en: {
      "rules.marks": "One player is ✕ and the other ○.",
      "rules.three": "Get 3 in a row to win.",
      "rules.drop": "Tap a column: your piece drops to the bottom.",
      "rules.four": "Get 4 in a row to win.",
      "rules.time": "60 seconds per turn; miss 3 in a row and you lose.",
      "error.INVALID_NAME": "Your username can't be used in this game. Change it in your profile.",
      "error.NAME_TAKEN": "Someone with your name is already in this game. If that's you, carry on from that phone; if not, change your username in your profile.",
      "error.SIGN_IN_REQUIRED": "Sign in to play.",
      "error.PROFILE_INCOMPLETE": "Finish creating your account to play.",
      "error.ROOM_FULL": "This room is already full.",
      "error.ROOM_NOT_FOUND": "There's no game with that code.",
      "error.ROOM_CLOSED": "This room has closed.",
      "error.INVALID_TOKEN": "Your seat in this game is no longer valid.",
      "error.PLAYER_NOT_FOUND": "Your seat in this game is no longer valid.",
      "error.SEAT_NOT_FOUND": "We can't find your seat in this game anymore.",
      "error.CELL_TAKEN": "There's no room for another piece there.",
      "error.NOT_YOUR_TURN": "It's not your turn anymore.",
      "error.OFFLINE": "No connection. Check your internet and try again.",
      "error.NO_STORAGE": "This browser can't save your seat. Don't close this tab.",
      "error.UNEXPECTED": "Something went wrong. Try again.",
      "retry.offline": "No connection. Retrying…",
      "retry.server": "The server is not answering. Retrying…",
      loading: "Loading…",
      back: "← Back to home",
      create: "Create game",
      another: "Create another game",
      challenged: "{name} challenged you to {game}",
      accept: "Accept the challenge",
      you: "You",
      rival: "your rival",
      "arena.waiting": "Waiting for your rival…",
      "full.title": "This room is already full",
      "full.hint": "Ask your friend for a new link or create your own game.",
      signInToContinue: "If you are one of the two players, sign in to continue your game.",
      "seat.title": "You are already in this game",
      "seat.text": "Your seat is on another phone or browser. If you continue here, the other one stops working.",
      "seat.take": "Continue on this phone",
      "seat.no": "Not now",
      "seat.stays": "Your seat stays on the other phone",
      created: "Game created",
      stay: "Stay here: the clock starts when your friend joins.",
      toss: "When your friend joins, a coin toss decides who starts.",
      share: "I challenge you to {game}: {link}",
      whatsapp: "Send on WhatsApp",
      copy: "Copy link",
      "copy.done": "Link copied.",
      "copy.failed": "Couldn't copy. Press and hold the link to copy it.",
      board: "Board",
      "cell.yours": ", yours",
      "cell.theirs": ", {name}'s",
      "cell.winning": ", winning line",
      "open.first": "Tossing to see who starts…",
      "open.mine": "Rematch: you start",
      "open.theirs": "Rematch: {name} starts",
      "turn.mine": "Your turn",
      "turn.theirs": "{name}'s turn",
      clock: "Time left",
      legend: "You play ",
      "missed.mine": "You missed {missed} of {max} turns. Miss {max} in a row and you lose.",
      "missed.theirs": "{name} missed {missed} of {max} turns.",
      "verdict.voided": "Game voided: nobody was playing.",
      "verdict.draw": "Draw: the board is full.",
      "verdict.won": "You won!",
      "verdict.wonForfeit": "You won! {name} missed {max} turns.",
      "verdict.lost": "{name} won",
      "verdict.lostForfeit": "{name} won: you missed {max} turns.",
      result: "Result",
      series: "Series",
      "rematch.asked": "{name} wants a rematch.",
      "rematch.waiting": "Rematch requested. Waiting for {name}…",
      rematch: "Rematch",
      "say.created": "Game created. Share the link with your friend.",
      "say.move": "{name} played {cell}. ",
      "say.mine": "Your turn.",
      "say.theirs": "{name}'s turn.",
    },
  };
  // The seat or the room is gone: say so and offer to start another game.
  var TERMINAL = { INVALID_TOKEN: true, ROOM_CLOSED: true, ROOM_NOT_FOUND: true, PLAYER_NOT_FOUND: true };
  // Of those, the ones that only say this phone's token is no longer good: the seat may be on another phone.
  var REFUSED = { INVALID_TOKEN: true, PLAYER_NOT_FOUND: true };
  // The game moved on while the command travelled: reading the room again explains it better than a message.
  var QUIET = { STALE_MATCH: true, MATCH_IN_PROGRESS: true, NOT_READY: true, NOT_PLAYING: true };

  var app = {
    game: "TICTACTOE",
    code: null,
    token: null,
    view: null,
    offset: 0, // server time minus this device's monotonic timer
    gone: false, // no room is being played here
    closed: false, // and the room itself is over: nothing to come back to
    reading: false,
    readAgain: false,
    busy: null,
    signature: null,
    screen: null,
    pollTimer: null,
    bannerTimer: null,
    notice: null, // the code on the banner and on the retrying line, to say them again in another language
    retry: null,
    turn: 0, // grows when the seat changes hands: an answer asked before that is ignored
    drawn: null, // which screen outside the room is up, and how to draw it again
    stage: null,
    // What a room link knows while this phone holds no token for it.
    door: null, // {open, challenger}
    held: undefined, // the account's own seat there: {side}, or null once it is known to have none
    account: null, // false once it is known nobody is signed in
    who: undefined,
    declined: false, // «Ahora no»
    lost: null, // why the token this phone had was refused
    patient: false,
    seatAsked: 0,
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

  // ------------------------------------------------------------------ words

  function i18n() {
    return typeof UrbanoI18n === "undefined" ? null : UrbanoI18n;
  }

  function lang() {
    var module = i18n();
    return module && module.getLang() === "en" ? "en" : "es";
  }

  /** A sentence in the chosen language. What goes into it (a username) is put in as it is, never read as part of it. */
  function t(key, values) {
    return WORDS[lang()][key].replace(/\{(\w+)\}/g, function (whole, name) {
      return values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole;
    });
  }

  /** What to say for an error code: the server answers with codes, the words are chosen here. */
  function message(code) {
    var key = "error." + code;
    return t(Object.prototype.hasOwnProperty.call(WORDS.es, key) ? key : "error.UNEXPECTED");
  }

  function gameName(game) {
    return (lang() === "en" && GAMES[game].en) || GAMES[game].name;
  }

  /** The name the shared pieces (otroJuego.js) give the game. */
  function slug() {
    return app.game === "FOUR" ? "cuatro" : "tictactoe";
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
    banner.textContent = message(code);
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
    }, 5000);
  }

  function setRetrying(code) {
    var line = doc.getElementById("offline");
    app.retry = code;
    line.textContent = !code ? "" : t(code === "OFFLINE" ? "retry.offline" : "retry.server");
    line.hidden = !code;
  }

  function announce(text) {
    doc.getElementById("announce").textContent = text;
  }

  // ------------------------------------------------------------------ shared pieces

  function title(text) {
    var mark = el("img", { class: "linea-mark", src: GAMES[app.game].mark, alt: "" });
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

  /** Puts a screen up. All but a match being played offer the way back to the Home, above it. */
  function show(node, playing) {
    var typed = main.querySelector("#rs-code");
    var written = typed ? typed.value : "";
    main.textContent = "";
    if (!playing) main.appendChild(el("a", { class: "linea-back", href: "/", "data-focus": "back" }, t("back")));
    main.appendChild(node);
    // A code half typed stays typed when the screen is drawn again in another language.
    var entry = main.querySelector("#rs-code");
    if (entry && written) entry.value = written;
  }

  /** A screen outside the room. It is drawn once per `key`, and again as it is when the language changes. */
  function stage(key, draw) {
    app.stage = draw;
    if (app.drawn === key) return false;
    app.drawn = key;
    draw();
    return true;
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
    return rival ? rival.displayName : t("rival");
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
        el("span", { class: "piece", "aria-hidden": "true" }, GAMES[app.game].pieces[which]),
        el("span", { class: "name" }, name === null ? t("arena.waiting") : name)
      );
    }
    return el("div", { class: "duel-arena" }, side("HOME", home), el("span", { class: "duel-vs" }, "vs"), side("AWAY", away));
  }
  function roomArena(view, winner) {
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return arena(home ? home.displayName : "", away ? away.displayName : null, view.you, winner);
  }

  // ------------------------------------------------------------------ the board

  /** The board of the current match. A free cell is a button only while `onPlay` is given. */
  function board(view, onPlay) {
    var spec = GAMES[view.game];
    var taken = {};
    var filled = {}; // pieces per column
    view.match.moves.forEach(function (move) {
      taken[move.row + "," + move.col] = move.side;
      filled[move.col] = (filled[move.col] || 0) + 1;
    });
    var winning = {};
    view.match.line.forEach(function (c) {
      winning[c.row + "," + c.col] = true;
    });
    var last = view.match.moves[view.match.moves.length - 1];
    var grid = el("div", { class: "board " + (view.game === "FOUR" ? "linea-four" : "linea-three"), role: "group", "aria-label": t("board") });
    for (var r = 0; r < spec.rows; r++) {
      for (var c = 0; c < spec.cols; c++) grid.appendChild(cell(r, c));
    }
    return grid;

    function cell(row, col) {
      var key = row + "," + col;
      var side = taken[key];
      var classes = [];
      var label = LETTERS.charAt(col) + (row + 1);
      if (side) {
        classes.push(side === "HOME" ? "of-home" : "of-away");
        label += side === view.you ? t("cell.yours") : t("cell.theirs", { name: rivalName(view) });
      }
      if (winning[key]) {
        classes.push("is-winning");
        label += t("cell.winning");
      }
      if (last && last.row === row && last.col === col) classes.push("is-last");
      // In 4 en línea any cell of a column with room plays that column.
      var open = view.game === "FOUR" ? (filled[col] || 0) < spec.rows : !side;
      return el(
        "button",
        {
          type: "button",
          class: classes.join(" "),
          "aria-label": label,
          "data-focus": "cell-" + row + "-" + col,
          disabled: !onPlay || !open,
          on: onPlay && open ? { click: function () { onPlay(row, col); } } : null,
        },
        side ? spec.pieces[side] : ""
      );
    }
  }

  // ------------------------------------------------------------------ playing

  function started(view) {
    return serverTime() >= view.match.turnOpensAt;
  }

  function opening(view) {
    if (view.match.number === 1) return t("open.first");
    return view.match.turn === view.you ? t("open.mine") : t("open.theirs", { name: rivalName(view) });
  }

  function renderPlay(view) {
    var match = view.match;
    var mine = match.turn === view.you && started(view);
    var missed = match.missed[view.you];
    var theirMissed = match.missed[rivalSide(view)];
    var mineClass = view.you === "HOME" ? "of-home" : "of-away";
    return card(
      "card-glow",
      roomArena(view),
      el(
        "h2",
        { class: "turn" + (mine ? " mine" : ""), tabindex: "-1", "data-heading": true, "data-focus": "heading", "data-opening": !started(view) },
        !started(view) ? opening(view) : mine ? t("turn.mine") : t("turn.theirs", { name: rivalName(view) })
      ),
      el("div", { class: "clock", id: "linea-clock", role: "timer", "aria-label": t("clock") }),
      el("p", { class: "legend" }, t("legend"), el("strong", { class: mineClass }, GAMES[view.game].pieces[view.you])),
      missed
        ? el("div", { class: "warning", role: "status" }, t("missed.mine", { missed: missed, max: MISSED_TO_LOSE }))
        : theirMissed
          ? hint(t("missed.theirs", { name: rivalName(view), missed: theirMissed, max: MISSED_TO_LOSE }))
          : null,
      board(
        view,
        mine && !app.busy
          ? function (row, col) {
              var body = { matchNumber: match.number, col: col };
              if (view.game !== "FOUR") body.row = row;
              command("move", "/api/linea/room/move", body);
            }
          : null
      )
    );
  }

  // ------------------------------------------------------------------ the result

  function verdictOf(view) {
    var match = view.match;
    if (match.status === "VOIDED") return { tone: "tone-neutral", text: t("verdict.voided") };
    if (match.endReason === "DRAW") return { tone: "tone-neutral", text: t("verdict.draw") };
    var forfeit = match.endReason === "FORFEIT";
    var values = { name: rivalName(view), max: MISSED_TO_LOSE };
    if (match.winner === view.you) return { tone: "exp-celebrate", text: t(forfeit ? "verdict.wonForfeit" : "verdict.won", values) };
    return { tone: "tone-neutral", text: t(forfeit ? "verdict.lostForfeit" : "verdict.lost", values) };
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
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, t("result")),
      roomArena(view, match.winner),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, t("series")), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      board(view, null),
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, t("rematch.asked", { name: rival.displayName })) : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, t("rematch.waiting", { name: rival.displayName }))
        : button(
            t("rematch"),
            "btn-primary",
            function () {
              command("rematch", "/api/linea/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "linea", token: app.token, current: slug(), code: app.code, match: match.number, rival: rival.displayName })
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
      GAMES[app.game].rules.map(function (key) {
        return el("li", {}, t(key));
      })
    );
  }

  function startCreate() {
    stage("create", function () {
      show(card("card-glow", title(gameName(app.game)), root.OtroJuego ? root.OtroJuego.intro(slug()) : null, root.RoomShare.codeEntry(), rules(), seatForm("create", t("create"), create)));
    });
    app.screen = "before";
  }

  function showLoading() {
    stage("loading", function () {
      show(card("", el("p", { class: "waiting" }, t("loading"))), true);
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

  function takeSeat(submit, path, onError) {
    if (app.busy) return;
    if (!root.PlayGate.signedIn()) return root.PlayGate.open();
    app.busy = "enter";
    submit.disabled = true;
    var sentAt = monotonic();
    var body = {};
    if (path === "/api/linea/rooms") body.game = app.game;
    asPlayer(path, body).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) {
        if (path === "/api/linea/rooms" && root.OtroJuego) root.OtroJuego.created(slug(), result.body.state.code);
        return enter(result.body, sentAt);
      }
      onError(errorOf(result));
    });
  }

  function create(submit) {
    takeSeat(submit, "/api/linea/rooms", notify);
  }

  function join(submit) {
    takeSeat(submit, "/api/linea/rooms/" + encodeURIComponent(app.code) + "/join", function (code) {
      if (code === "ROOM_FULL") {
        // Another tab of this browser may have taken the seat.
        if (savedToken(app.code)) return resume();
        // Or another phone of this same account: ask before calling it full.
        app.door.open = false;
        app.account = true;
        app.declined = false;
        return checkSeat();
      }
      if (code === "NAME_TAKEN") {
        app.declined = false;
        return checkSeat().then(function () {
          if (!app.held) notify(code);
        });
      }
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.turn += 1;
    app.gone = false;
    app.lost = null;
    app.code = body.state.code;
    app.token = body.token;
    setRetrying(null);
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    app.game = body.state.game;
    root.history.replaceState(null, "", GAMES[app.game].path + "/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  // ------------------------------------------------------------------ a room link with no token

  function seatPath() {
    return "/api/linea/rooms/" + encodeURIComponent(app.code) + "/seat";
  }

  /** Asks whether the signed-in account already has a seat in this room, and shows what follows from the answer. */
  function checkSeat() {
    var mine = ++app.seatAsked;
    return root.PlayGate.token()
      .then(function (account) {
        return account ? api("POST", seatPath(), {}, account) : { status: 401, body: {} };
      })
      .then(function (result) {
        if (mine !== app.seatAsked || app.token) return; // asked again since, or the seat is already here
        // Not reached, or turned away for now: whether there is a seat is not known, so what was known stands.
        var unknown = result.status === 0 || result.status === 429 || result.status >= 500;
        app.account = result.status !== 401;
        if (!unknown) app.held = (result.status === 200 && result.body.seat) || null;
        app.patient = false;
        lobby();
        if (!unknown) return;
        // The server could not answer: ask again, as the reading of the room does.
        root.setTimeout(function () {
          if (mine === app.seatAsked && !app.token && !app.closed) checkSeat();
        }, RETRY_MS);
      });
  }

  /** The same, from the start: what is shown meanwhile waits a little for the answer. */
  function seekSeat() {
    app.held = undefined;
    app.account = null;
    app.declined = false;
    app.patient = true;
    root.setTimeout(function () {
      if (!app.patient) return;
      app.patient = false;
      lobby();
    }, SEAT_PATIENCE_MS);
    checkSeat();
  }

  /** What this phone sees of a room it holds no token for: the ask, the challenge, a full room or a lost seat. */
  function lobby() {
    if (app.token || app.busy || app.closed || app.patient) return;
    if (app.held && !app.declined) return showAsk();
    if (app.lost) return showGone(app.lost);
    if (!app.door) return showLoading();
    if (!app.door.open) return showFull();
    // The creator who said «Ahora no»: their own name must not come back as somebody's challenge.
    if (app.held && app.held.side === "HOME") return showStays();
    showChallenge();
  }

  function startChallenge() {
    api("GET", "/api/linea/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (app.token || app.closed) return; // the seat was moved here while the room was being read
      if (result.status === 200) {
        setRetrying(null);
        if (GAMES[result.body.game] && result.body.game !== app.game) {
          useGame(result.body.game);
          if (app.drawn === "ask") app.drawn = null; // it was drawn with the other game's mark
        }
        app.door = { open: result.body.open, challenger: result.body.challenger };
        return lobby();
      }
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      setRetrying(code);
      root.setTimeout(startChallenge, RETRY_MS);
    });
  }

  function showChallenge() {
    var form;
    var first = stage("challenge", function () {
      form = seatForm("join", t("accept"), join);
      show(
        card(
          "card-glow",
          title(t("challenged", { name: app.door.challenger, game: gameName(app.game) })),
          arena(app.door.challenger, t("you"), null, null),
          rules(),
          form
        )
      );
    });
    app.screen = "before";
    if (first && root.OtroJuego) root.OtroJuego.join(app.code, form);
  }

  /** For someone signed out on a link that may be theirs: signing in is what lets the page ask about their seat. */
  function signInToRecover() {
    return app.account === false ? [hint(t("signInToContinue")), root.PlayGate.block(null)] : null;
  }

  function newGame() {
    return el("a", { class: "btn-primary wide", href: GAMES[app.game].path }, t("another"));
  }

  function showFull() {
    stage(app.account === false ? "full:out" : "full", function () {
      show(card("", title(t("full.title")), hint(t("full.hint")), signInToRecover(), newGame()));
    });
    app.screen = "before";
  }

  /** The token was refused and there is no seat to bring back. */
  function showGone(code) {
    stage("gone:" + code + (app.account === false ? ":out" : ""), function () {
      show(card("", title(message(code)), signInToRecover(), newGame()));
    });
    app.screen = "before";
  }

  /** The creator's own open room, on a phone that did not take the seat. */
  function showStays() {
    stage("stays", function () {
      show(card("", title(t("seat.stays")), newGame()));
    });
    app.screen = "before";
  }

  /** «Ya estás en esta partida»: nothing moves until the button is tapped. */
  function showAsk() {
    var first = stage("ask", function () {
      var take = button(t("seat.take"), "btn-primary", function () { moveSeatHere([take, later]); }, { "data-focus": "take" });
      var later = button(t("seat.no"), "btn-secondary", function () {
        app.declined = true;
        lobby();
      }, { "data-focus": "later" });
      show(card("card-glow", title(t("seat.title")), hint(t("seat.text")), take, later));
    });
    app.screen = "before";
    if (!first) return;
    var heading = main.querySelector("[data-heading]");
    if (heading) heading.focus({ preventScroll: true });
    announce(t("seat.text"));
  }

  function moveSeatHere(buttons) {
    if (app.busy) return;
    var off = function (value) {
      buttons.forEach(function (one) {
        one.disabled = value;
      });
    };
    app.busy = "seat";
    off(true);
    var sentAt = monotonic();
    asPlayer(seatPath(), { take: true }).then(function (result) {
      app.busy = null;
      off(false);
      if (result.status === 200 && result.body.token) return enter(result.body, sentAt);
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
      if (code === "SEAT_NOT_FOUND") {
        app.held = null;
        lobby();
      }
    });
  }

  /** The account a sign-in state is about; null when nobody is signed in. */
  function accountOf(state) {
    return state && state.status === "authenticated" ? String(state.authUserId || state.displayName || "") : null;
  }

  /** Someone signed in or out while a room link is open: whose seat it could be is asked again. */
  function accountChanged(state) {
    var who = accountOf(state);
    // «Ahora no», and a seat already found, stand until the account is another one.
    if (app.who !== undefined && who !== app.who) {
      app.declined = false;
      app.held = null; // what was found is the other account's
    }
    app.who = who;
    if (!app.code || app.token || app.closed) return;
    if (who !== null) return checkSeat();
    app.seatAsked += 1; // an answer about whoever was signed in no longer counts
    app.held = null;
    app.account = false;
    app.patient = false;
    lobby();
  }

  // ------------------------------------------------------------------ the room ends here

  /** Nothing is played on this phone any more: no polling, no token, and what is still on its way is ignored. */
  function stopRoom() {
    app.turn += 1;
    app.gone = true;
    app.busy = null;
    app.reading = false;
    app.readAgain = false;
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    if (app.code) forgetToken(app.code);
    app.token = null;
    app.view = null;
    app.signature = null;
  }

  function leave(code) {
    stopRoom();
    app.closed = true;
    stage("over:" + code, function () {
      show(card("", title(message(code)), newGame()));
    });
  }

  /** The token this phone kept was refused. The same account may bring the seat back from wherever it went. */
  function lostSeat(code) {
    var kept = savedToken(app.code);
    // Another tab of this browser moved the seat here and kept the new token: go on with that one.
    if (kept && kept !== app.token) {
      app.turn += 1;
      app.reading = app.readAgain = false;
      app.busy = null;
      app.token = kept;
      return refresh();
    }
    stopRoom();
    app.lost = code;
    showLoading();
    seekSeat();
  }

  function ended(code) {
    if (REFUSED[code]) return lostSeat(code);
    leave(code);
  }

  // ------------------------------------------------------------------ the room

  function inviteLink() {
    return root.location.origin + GAMES[app.game].path + "/" + encodeURIComponent(app.code);
  }

  function copy(text, status) {
    function manual() {
      status.textContent = t("copy.failed");
    }
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return manual();
    clipboard.writeText(text).then(function () {
      status.textContent = t("copy.done");
    }, manual);
  }

  function renderWaiting(view) {
    var link = inviteLink();
    var status = el("p", { class: "hint", role: "status" });
    return card(
      "card-glow",
      title(t("created")),
      // The match opens as soon as the friend joins, and three turns gone by lose it.
      el("p", { class: "linea-stay" }, t("stay")),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent(t("share", { game: gameName(app.game), link: link })),
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "whatsapp",
        },
        t("whatsapp")
      ),
      button(
        t("copy"),
        "btn-secondary",
        function () {
          copy(link, status);
        },
        { "data-focus": "copy" }
      ),
      status,
      hint(t("toss"))
    );
  }

  var SCREENS = { waiting: renderWaiting, play: renderPlay, result: renderResult };

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "PLAYING") return "play";
    return "result";
  }

  function spoken(view, screen) {
    if (screen === "waiting") return t("say.created") + " " + t("stay");
    if (screen === "result") return verdictOf(view).text;
    if (!started(view)) return opening(view);
    var move = view.match.moves[view.match.moves.length - 1];
    var last = move && move.side !== view.you ? t("say.move", { name: rivalName(view), cell: LETTERS.charAt(move.col) + (move.row + 1) }) : "";
    return last + (view.match.turn === view.you ? t("say.mine") : t("say.theirs", { name: rivalName(view) }));
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    var signature = JSON.stringify([shown, app.busy, screen === "play" && started(view)]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      app.drawn = app.stage = null;
      show(SCREENS[screen](view), screen === "play");
      app.signature = signature;
      var key = [screen, view.match ? view.match.number : 0, screen === "play" ? [view.match.turn, view.match.moves.length, started(view)] : ""].join(":");
      var heading = main.querySelector("[data-heading]");
      var changed = key !== app.screen;
      if (changed) {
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

  /** The clock of the turn. */
  function tick() {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING") return;
    var clock = doc.getElementById("linea-clock");
    var waiting = !started(view);
    var left = Math.max(0, (waiting ? view.match.turnOpensAt : view.match.turnClosesAt) - serverTime());
    var seconds = Math.ceil(left / 1000);
    var text = waiting ? String(Math.max(1, seconds)) : Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
    if (clock) clock.textContent = text;
    // The first turn has just opened: rebuild so that the board can be tapped.
    if (!waiting && main.querySelector(".turn[data-opening]")) render();
  }

  function apply(view, sentAt) {
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
    if (GAMES[view.game]) useGame(view.game);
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
    var sentAt = monotonic();
    var turn = app.turn;
    api("GET", "/api/linea/room").then(function (result) {
      if (turn !== app.turn) return; // asked with a seat this phone no longer plays
      app.reading = false;
      if (app.gone) return;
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
    var turn = app.turn;
    api("POST", path, body).then(function (result) {
      if (turn !== app.turn) return;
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
      if (TERMINAL[code]) return ended(code);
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

  function useGame(game) {
    app.game = game;
    var name = gameName(game);
    doc.title = name + " — URBANO Gaming";
    var heading = doc.getElementById("game-title");
    if (heading) heading.textContent = name;
  }

  /** Everything on screen again in the language just chosen. Nothing is asked of the server. */
  function redraw() {
    useGame(app.game);
    if (app.retry) setRetrying(app.retry);
    var banner = doc.getElementById("status-banner");
    if (!banner.hidden) banner.textContent = message(app.notice);
    if (app.view && !app.gone) {
      app.signature = null;
      render();
    } else if (app.stage) app.stage();
  }

  var address = /^\/(tictactoe|cuatro|linea)(?:\/([^/]+))?\/?$/.exec(root.location.pathname);
  function codeInAddress() {
    if (!address || !address[2]) return null;
    try {
      return decodeURIComponent(address[2]).trim().toUpperCase();
    } catch (e) {
      return address[2];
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
  if (i18n() && i18n().onChange) i18n().onChange(redraw);

  // The Home links to /linea.html?juego=…, a real file; the address people share says the game itself.
  var asked = /[?&]juego=cuatro(&|$)/.test(root.location.search) || (address && address[1] === "cuatro");
  useGame(asked ? "FOUR" : "TICTACTOE");
  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) {
      showLoading();
      resume();
    } else {
      showLoading();
      seekSeat();
      startChallenge();
    }
  }
  if (typeof UrbanoAuth !== "undefined" && UrbanoAuth.onIdentityChange) {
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
})(window);
