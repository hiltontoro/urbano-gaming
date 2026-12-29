// URBANO Gaming — chess. /ajedrez creates; /ajedrez/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.chess.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Chess-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
//
// The server decides everything (which moves are legal, whose clock runs, who won): it sends the moves you may make, and this
// page only shows them, sends the one you choose and counts down against the server's clock.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.chess.v1:";
  var TOKEN_HEADER = "x-chess-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  var PATH = "/ajedrez";
  var NAME = "Ajedrez";
  var TIMES = [5, 10, 15];
  var FILES = "abcdefgh";
  var PIECE_NAMES = { p: "peón", r: "torre", n: "caballo", b: "alfil", q: "dama", k: "rey" };
  var PROMOTIONS = ["q", "r", "b", "n"];
  var RULES = [
    "El ajedrez de siempre: gana quien da jaque mate.",
    "Cada jugador tiene su reloj; si se te acaba el tiempo, pierdes.",
    "Los relojes arrancan cuando los dos ya hicieron su primera jugada.",
    "Toca una pieza y después la casilla a donde va.",
  ];
  var GRACE_MS = 1000;
  var LOW_MS = 30000;
  var PLAY_POLL_MS = 1200;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 250;
  var TIMEOUT_MS = 8000;

  var MESSAGES = {
    INVALID_NAME: "Tu nombre de usuario no se puede usar en este juego. Cámbialo en tu perfil.",
    NAME_TAKEN: "Con esa cuenta ya estás en la partida. Tu rival tiene que entrar con la suya.",
    SIGN_IN_REQUIRED: "Inicia sesión para jugar.",
    PROFILE_INCOMPLETE: "Termina de crear tu cuenta para jugar.",
    ROOM_FULL: "Esta sala ya está llena.",
    ROOM_NOT_FOUND: "No existe una partida con ese código.",
    ROOM_CLOSED: "Esta sala ya se cerró.",
    INVALID_TOKEN: "Tu lugar en esta partida ya no es válido.",
    PLAYER_NOT_FOUND: "Tu lugar en esta partida ya no es válido.",
    ILLEGAL_MOVE: "Esa jugada no se puede.",
    NOT_YOUR_TURN: "Ya no es tu turno.",
    OFFLINE: "Sin conexión. Revisa tu internet e inténtalo de nuevo.",
    NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
    UNEXPECTED: "Algo salió mal. Inténtalo de nuevo.",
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
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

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
    banner.textContent = MESSAGES[code] || MESSAGES.UNEXPECTED;
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
    }, 5000);
  }

  function setRetrying(code) {
    var line = doc.getElementById("offline");
    line.textContent = !code ? "" : code === "OFFLINE" ? "Sin conexión. Reintentando…" : "El servidor no responde. Reintentando…";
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

  function player(view, side) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].side === side) return view.players[i];
    return null;
  }
  function rivalSide(view) {
    return view.you === "HOME" ? "AWAY" : "HOME";
  }
  function rivalName(view) {
    var rival = player(view, rivalSide(view));
    return rival ? rival.displayName : "tu rival";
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
        el("span", { class: "name" }, name === null ? "Esperando rival…" : name)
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
    var grid = el("div", { class: "board chess-board", role: "group", "aria-label": "Tablero" });
    for (var seen = 0; seen < 64; seen++) grid.appendChild(square(flipped ? 63 - seen : seen, seen));
    return grid;

    function square(index, at) {
      var name = nameOfSquare(index);
      var letter = squares[index];
      var classes = [(Math.floor(index / 8) + (index % 8)) % 2 ? "dark" : "light"];
      var label = name;
      if (letter) {
        var kind = PIECE_NAMES[letter.toLowerCase()];
        label += (letter === letter.toUpperCase()) === mineIsWhite ? ", tu " + kind : ", " + kind + " de " + rivalName(view);
      }
      if (last.indexOf(name) >= 0) classes.push("is-last");
      if (onTap && app.selected === name) {
        classes.push("is-selected");
        label += ", elegida";
      }
      if (targets[name]) {
        classes.push(letter ? "is-capture" : "is-target");
        label += ", puedes mover aquí";
      }
      if (checkedKing && letter === checkedKing) {
        classes.push("in-check");
        label += ", en jaque";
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
    return view.match.white === view.you ? "blancas" : "negras";
  }

  function statusOf(view) {
    var match = view.match;
    if (!started(view)) {
      return (match.number === 1 ? "Sorteando colores… " : "Revancha: cambian los colores. ") + "Juegas con las " + colorWord(view) + ".";
    }
    if (match.turn === view.you) return match.check ? "¡Jaque! Tu turno" : "Tu turno";
    return (match.check ? "Jaque. Turno de " : "Turno de ") + rivalName(view);
  }

  function playerBar(view, side) {
    var who = player(view, side);
    return el(
      "div",
      { class: "chess-player" + (view.match.turn === side ? " is-turn" : "") },
      piece(kingOf(view, side)),
      el("span", { class: "chess-name" }, who.displayName, side === view.you ? " (tú)" : ""),
      el("span", { class: "chess-clock", "data-side": side, role: "timer", "aria-label": side === view.you ? "Tu tiempo" : "Tiempo de tu rival" })
    );
  }

  function promotionPicker(view) {
    var from = app.promotion.slice(0, 2);
    var to = app.promotion.slice(2);
    var white = view.match.white === view.you;
    return el(
      "div",
      { class: "chess-ask", role: "group", "aria-label": "Elige la pieza" },
      el("p", {}, "Tu peón llegó. ¿En qué se convierte?"),
      el(
        "div",
        { class: "chess-pick" },
        PROMOTIONS.map(function (kind) {
          return el(
            "button",
            { type: "button", class: "tile", "data-focus": "promote-" + kind, on: { click: function () { move(from, to, kind); } } },
            piece(white ? kind.toUpperCase() : kind),
            PIECE_NAMES[kind].charAt(0).toUpperCase() + PIECE_NAMES[kind].slice(1)
          );
        })
      ),
      button("Cancelar", "btn-ghost", function () {
        app.promotion = null;
        app.selected = null;
        render();
      })
    );
  }

  function drawOffer(view) {
    var match = view.match;
    if (!match.drawOfferedBy) return null;
    if (match.drawOfferedBy === view.you) return el("div", { class: "submitted-note", role: "status" }, "Ofreciste tablas. Esperando a " + rivalName(view) + "…");
    function answer(action) {
      return function () {
        command("draw", "/api/chess/room/draw", { matchNumber: match.number, action: action });
      };
    }
    return el(
      "div",
      { class: "chess-ask", role: "status" },
      el("p", {}, rivalName(view) + " te ofrece tablas."),
      el(
        "div",
        { class: "chess-actions" },
        button("Aceptar tablas", "btn-primary", answer("ACCEPT"), { "data-focus": "accept", disabled: !!app.busy }),
        button("Seguir jugando", "btn-secondary", answer("DECLINE"), { "data-focus": "decline", disabled: !!app.busy })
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
        el("p", {}, "¿Seguro que te rindes?"),
        el(
          "div",
          { class: "chess-actions" },
          button(
            "Sí, me rindo",
            "btn-danger",
            function () {
              app.resigning = false;
              command("resign", "/api/chess/room/resign", { matchNumber: match.number });
            },
            { "data-focus": "resign-yes", disabled: !!app.busy }
          ),
          button("No, seguir", "btn-secondary", ask(false), { "data-focus": "resign-no" })
        )
      );
    }
    return el(
      "div",
      { class: "chess-actions" },
      button(
        "Ofrecer tablas",
        "btn-secondary",
        function () {
          command("draw", "/api/chess/room/draw", { matchNumber: match.number, action: "OFFER" });
        },
        { "data-focus": "offer", disabled: !!app.busy || !!match.drawOfferedBy }
      ),
      button("Rendirme", "btn-ghost", ask(true), { "data-focus": "resign" })
    );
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
      match.clockRunning ? null : hint("Los relojes arrancan cuando los dos hayan movido."),
      app.promotion && mine ? promotionPicker(view) : null,
      drawOffer(view),
      matchActions(view)
    );
  }

  // ------------------------------------------------------------------ the result

  function verdictOf(view) {
    var match = view.match;
    var won = match.winner === view.you;
    var rival = rivalName(view);
    var text = {
      CHECKMATE: won ? "¡Jaque mate! Ganaste." : "Jaque mate: ganó " + rival + ".",
      RESIGN: won ? "¡Ganaste! " + rival + " se rindió." : "Te rendiste: ganó " + rival + ".",
      TIMEOUT: won ? "¡Ganaste! A " + rival + " se le acabó el tiempo." : "Se te acabó el tiempo: ganó " + rival + ".",
      STALEMATE: "Tablas: rey ahogado.",
      REPETITION: "Tablas: la misma posición tres veces.",
      FIFTY_MOVES: "Tablas: 50 jugadas sin capturas ni mover peones.",
      MATERIAL: "Tablas: no quedan piezas para dar mate.",
      AGREEMENT: "Tablas de común acuerdo.",
      TIMEOUT_MATERIAL: "Tablas: se acabó el tiempo, pero no había piezas para dar mate.",
    }[match.endReason];
    return { tone: won ? "exp-celebrate" : "tone-neutral", text: text || "Partida terminada." };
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
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, "Resultado"),
      roomArena(view, match.winner),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, "Serie"), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      board(view, null),
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, rival.displayName + " quiere la revancha.") : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, "Revancha pedida. Esperando a " + rival.displayName + "…")
        : button(
            "Revancha",
            "btn-primary",
            function () {
              command("rematch", "/api/chess/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "chess", token: app.token, current: "ajedrez", code: app.code, match: match.number, rival: rival.displayName })
        : null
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
      RULES.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  /** How long each one has: three choices, marked without redrawing the form. */
  function timeChoice() {
    var group = el("div", { class: "chess-times", role: "radiogroup", "aria-label": "Minutos por jugador" });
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
    return [el("span", { class: "chess-label" }, "Tiempo por jugador"), group];
  }

  function startCreate() {
    show(card("card-glow", title(NAME), root.OtroJuego ? root.OtroJuego.intro("ajedrez") : null, root.RoomShare.codeEntry(), rules(), seatForm("create", "Crear partida", create, timeChoice())));
    app.screen = "before";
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
      if (code === "ROOM_FULL") {
        // Another tab of this browser may have taken the seat.
        if (savedToken(app.code)) return resume();
        return renderFull();
      }
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.code = body.state.code;
    app.token = body.token;
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    root.history.replaceState(null, "", PATH + "/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  function startChallenge() {
    api("GET", "/api/chess/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (result.status === 200) {
        setRetrying(null);
        if (!result.body.open) return renderFull();
        var form = seatForm("join", "Aceptar el reto", join);
        show(
          card(
            "card-glow",
            title(result.body.challenger + " te retó en " + NAME),
            arena(result.body.challenger, "Tú", null, null, null),
            hint(result.body.minutes + " minutos por jugador."),
            rules(),
            form
          )
        );
        app.screen = "before";
        if (root.OtroJuego) root.OtroJuego.join(app.code, form);
        return;
      }
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      setRetrying(code);
      root.setTimeout(startChallenge, RETRY_MS);
    });
  }

  function newGame() {
    return el("a", { class: "btn-primary wide", href: PATH }, "Crear otra partida");
  }
  function renderFull() {
    show(card("", title("Esta sala ya está llena"), hint("Pídele a tu amigo un enlace nuevo o crea tu partida."), newGame()));
  }
  function leave(code) {
    app.gone = true;
    root.clearTimeout(app.pollTimer);
    setRetrying(null);
    if (app.code) forgetToken(app.code);
    app.token = null;
    show(card("", title(MESSAGES[code] || MESSAGES.UNEXPECTED), newGame()));
  }

  // ------------------------------------------------------------------ the room

  function inviteLink() {
    return root.location.origin + PATH + "/" + encodeURIComponent(app.code);
  }

  function copy(text, status) {
    function manual() {
      status.textContent = "No se pudo copiar. Mantén presionado el enlace para copiarlo.";
    }
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return manual();
    clipboard.writeText(text).then(function () {
      status.textContent = "Enlace copiado.";
    }, manual);
  }

  function renderWaiting(view) {
    var link = inviteLink();
    var status = el("p", { class: "hint", role: "status" });
    return card(
      "card-glow",
      title("Partida creada"),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      hint(view.minutes + " minutos por jugador."),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent("Te reto en " + NAME + ": " + link),
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "whatsapp",
        },
        "Enviar por WhatsApp"
      ),
      button(
        "Copiar enlace",
        "btn-secondary",
        function () {
          copy(link, status);
        },
        { "data-focus": "copy" }
      ),
      status,
      hint("Cuando tu amigo entre, se sortean los colores. El tiempo no corre hasta que los dos hayan movido.")
    );
  }

  var SCREENS = { waiting: renderWaiting, play: renderPlay, result: renderResult };

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "PLAYING") return "play";
    return "result";
  }

  function spoken(view, screen) {
    if (screen === "waiting") return "Partida creada. Comparte el enlace con tu amigo.";
    if (screen === "result") return verdictOf(view).text;
    var last = view.match.lastMove;
    var theirs = last && view.match.turn === view.you ? rivalName(view) + " movió de " + last.slice(0, 2) + " a " + last.slice(2, 4) + ". " : "";
    return theirs + statusOf(view);
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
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
    var signature = JSON.stringify([shown, app.busy, app.selected, app.promotion, app.resigning, screen === "play" && started(view)]);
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
    api("GET", "/api/chess/room").then(function (result) {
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
    api("POST", path, body).then(function (result) {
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

  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
