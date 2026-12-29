// URBANO Gaming — URBANO Cruza. /cruza creates; /cruza/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.cruza.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Cruza-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good.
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
  var RULES = [
    "Los dos llenan el mismo crucigrama, por turnos.",
    "En tu turno pones hasta 5 de tus letras.",
    "Cada letra correcta vale 1 punto. Completar una palabra suma sus letras.",
    "Las 5 correctas en un turno: 5 puntos más.",
    "Las que no van vuelven a tu mano.",
    "Si dejas pasar 3 turnos seguidos sin jugar, pierdes.",
  ];
  var GRACE_MS = 2000;
  var LOW_MS = 10000;
  var SEND_EARLY_MS = 300;
  var MY_POLL_MS = 4000;
  var THEIR_POLL_MS = 1500;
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
    INVALID_LETTERS: "Esas letras ya no se pueden poner ahí.",
    NO_PUZZLES: "Todavía no hay crucigramas. Inténtalo más tarde.",
    OFFLINE: "Sin conexión. Revisa tu internet e inténtalo de nuevo.",
    NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
    UNEXPECTED: "Algo salió mal. Inténtalo de nuevo.",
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
  function show(node) {
    main.textContent = "";
    main.appendChild(node);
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
    return rival ? rival.displayName : "tu rival";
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
        el("span", { class: "name" }, name === null ? "Esperando rival…" : name),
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
          "No"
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
        el("span", { class: "cz-name" }, one.displayName, view.you === which ? el("span", { class: "cz-you" }, "Tú") : null),
        el("span", { class: "cz-score" }, view.match.scores[which])
      );
    }
    return el("div", { class: "cz-scores" }, side("HOME"), el("div", { class: "cz-clock", role: "timer", "aria-label": "Tiempo del turno", "data-clock": true }), side("AWAY"));
  }

  function statusText(view) {
    var phase = phaseOf(view);
    // The first crossword draws who starts; after that they take it in turns.
    if (phase === "opening") {
      if (view.match.number === 1) return "Se sortea quién empieza…";
      return view.match.turn === view.you ? "Ahora empiezas tú…" : "Ahora empieza " + rivalName(view) + "…";
    }
    if (view.match.turn !== view.you) return "Turno de " + rivalName(view);
    return phase === "up" ? "Se acabó tu tiempo…" : "Tu turno: pon hasta 5 letras";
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
    if (last.missed) return mine ? "Se te pasó el turno." : who + " no jugó a tiempo.";
    var count = last.cells.length;
    if (!count) {
      if (!last.wrong) return mine ? "Pasaste." : who + " pasó.";
      return mine ? "Ninguna letra iba ahí: vuelven a tu mano." : who + " no acertó ninguna letra.";
    }
    var map = cellMap(view.match);
    var words = last.words.map(function (index) {
      return wordText(view.match, map, index);
    });
    var text = (mine ? "Pusiste " : who + " puso ") + count + (count === 1 ? " letra" : " letras");
    if (words.length) text += (mine ? " y completaste " : " y completó ") + words.join(", ");
    text += ": +" + last.points + (last.points === 1 ? " punto." : " puntos.");
    if (last.wrong && mine) text += last.wrong === 1 ? " Una no iba ahí y volvió a tu mano." : " " + last.wrong + " no iban ahí y volvieron a tu mano.";
    return text;
  }

  /** A clue that is only a drawing is shown large: at text size an emoji is hard to make out. */
  function clueNode(clue) {
    return /[0-9A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(clue) ? clue : el("span", { class: "cz-picture" }, clue);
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
      arrow(-1, "Pista anterior", "‹"),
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
          : "Toca una casilla para ver su pista."
      ),
      arrow(1, "Pista siguiente", "›")
    );
  }

  function grid(view) {
    var match = view.match;
    var map = cellMap(match);
    var word = currentWord(match);
    var fresh = match.last ? match.last.cells : [];
    var box = el("div", { class: "cz-grid", role: "group", "aria-label": "Crucigrama: " + match.title, style: "--cz-cols: " + match.cols });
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
      var label = "Fila " + (row + 1) + ", columna " + (col + 1) + (data.number ? ", número " + data.number : "") +
        (held ? ", tu letra " + letter + " sin enviar" : data.by ? ", " + letter + " de " + player(view, data.by).displayName : letter ? ", " + letter : ", vacía");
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
      el("div", { class: "cz-rack", role: "group", "aria-label": "Tus letras" }, tiles.length ? tiles : el("span", { class: "cz-empty" }, "No te quedan letras.")),
      el("p", { class: "cz-rival" }, rivalName(view) + " tiene " + theirs + (theirs === 1 ? " letra." : " letras.")),
    ];
  }

  function turnActions(view) {
    if (!myTurn(view)) return null;
    if (app.confirm === "pass") return ask("¿Pasar sin poner letras?", "Sí, pasar", send);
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
        count ? "Listo" : "Pasar"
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
        "Borrar"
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
          word.done ? el("span", { class: "sr-only" }, ", completa") : null
        )
      );
    }
    var details = el(
      "details",
      { class: "cz-list", open: app.showClues },
      el("summary", { "data-focus": "clues" }, "Todas las pistas"),
      ["H", "V"].map(function (dir) {
        var words = match.words.filter(function (word) {
          return word.dir === dir;
        });
        return [el("h3", {}, dir === "H" ? "Horizontales" : "Verticales"), el("ul", {}, words.map(entry))];
      })
    );
    details.addEventListener("toggle", function () {
      app.showClues = details.open;
    });
    return details;
  }

  function resignControl(view) {
    if (app.confirm === "resign")
      return ask("¿Rendirte? Gana " + rivalName(view) + ".", "Sí, me rindo", function () {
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
      "Rendirme"
    );
  }

  function renderPlay(view) {
    return card(
      "cz-card",
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, "Partida: " + view.match.title),
      el("p", { class: "cz-theme" }, view.match.title),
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
    var rival = rivalName(view);
    var text = {
      FILLED: match.winner ? (won ? "¡Crucigrama completo! Ganaste." : "Crucigrama completo: ganó " + rival + ".") : "Crucigrama completo: empate.",
      RESIGN: won ? "¡Ganaste! " + rival + " se rindió." : "Te rendiste: ganó " + rival + ".",
      ABANDONED: won ? "¡Ganaste! " + rival + " dejó pasar tres turnos." : "Dejaste pasar tres turnos: ganó " + rival + ".",
    }[match.endReason];
    return { tone: won ? "exp-celebrate" : "tone-neutral", text: text || "Partida terminada." };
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
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, "Resultado"),
      arena(home.displayName, away.displayName, view.you, match.winner, match.scores),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, "Serie"), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, rival.displayName + " quiere la revancha.") : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, "Revancha pedida. Esperando a " + rival.displayName + "…")
        : button(
            "Revancha",
            "btn-primary",
            function () {
              command("rematch", "/api/cruza/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "cruza", token: app.token, current: "cruza", code: app.code, match: match.number, rival: rival.displayName })
        : null,
      el("p", { class: "cz-theme cz-after" }, match.title),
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
      RULES.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  function minutesText(seconds) {
    return seconds === 60 ? "1 minuto" : seconds / 60 + " minutos";
  }

  /** How long each turn lasts: three choices, marked without redrawing the form. */
  function timeChoice() {
    var group = el("div", { class: "cz-times", role: "radiogroup", "aria-label": "Tiempo por turno" });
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
    return [el("span", { class: "cz-label" }, "Tiempo por turno"), group];
  }

  function startCreate() {
    show(card("card-glow", title(NAME), root.OtroJuego ? root.OtroJuego.intro("cruza") : null, root.RoomShare.codeEntry(), rules(), seatForm("create", "Crear partida", create, timeChoice())));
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
    takeSeat(submit, "/api/cruza/rooms/" + encodeURIComponent(app.code) + "/join", {}, function (code) {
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
    api("GET", "/api/cruza/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (result.status === 200) {
        setRetrying(null);
        if (!result.body.open) return renderFull();
        var form = seatForm("join", "Aceptar el reto", join);
        show(
          card(
            "card-glow",
            title(result.body.challenger + " te retó en " + NAME),
            arena(result.body.challenger, "Tú", null, null, null),
            hint(minutesText(result.body.turnSeconds) + " por turno."),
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
    var home = player(view, "HOME");
    return card(
      "card-glow",
      title("Partida creada"),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      arena(home.displayName, null, view.you, null, null),
      hint(minutesText(view.turnSeconds) + " por turno."),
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
      hint("Cuando tu amigo entre, se sortea quién empieza.")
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
      show(SCREENS[screen](view));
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
    api("GET", "/api/cruza/room").then(function (result) {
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
    app.token = savedToken(app.code);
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

  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
