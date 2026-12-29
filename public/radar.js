// URBANO Gaming — URBANO Radar. /radar creates; /radar/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.radar.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Radar-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
//
// The server decides everything (whose turn it is, what a shot found, when time ran out) and never sends the rival's figures
// while the match is on. This page only shows it, and counts down against the server's clock.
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
    { kind: "portaaviones", name: "Portaaviones", the: "el portaaviones", length: 4 },
    { kind: "submarino", name: "Submarino", the: "el submarino", length: 3 },
    { kind: "lancha", name: "Lancha", the: "la lancha", length: 2 },
    { kind: "velero", name: "Velero", the: "el velero", length: 2 },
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
    INVALID_SETUP: "Ese acomodo no es válido. Revisa tus barcos.",
    SETUP_ALREADY_COMMITTED: "Ya habías escondido tus barcos.",
    ALREADY_FIRED: "Ya disparaste en esa casilla.",
    NOT_YOUR_TURN: "Ya no es tu turno.",
    OFFLINE: "Sin conexión. Revisa tu internet e inténtalo de nuevo.",
    NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
    UNEXPECTED: "Algo salió mal. Inténtalo de nuevo.",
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
    busy: null,
    draft: null, // {match, cells: [per figure: list of cells or null], piece, vertical}
    target: null, // {row, col}: the cell chosen and not yet fired at
    signature: null,
    screen: null,
    pollTimer: null,
    bannerTimer: null,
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
        el("span", { class: "name" }, name === null ? "Esperando rival…" : name)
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
  var SPOKEN = { "is-miss": "agua", "is-hit": "tocado", "is-found": "barco hundido", "is-ship": "tu barco", "is-theirs": "barco de tu rival" };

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
    classes.forEach(function (name) {
      if (MARKS[name]) mark = MARKS[name];
      if (SPOKEN[name]) said.push(SPOKEN[name]);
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
      announce("Ahí choca con otro barco.");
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
    announce("Barcos acomodados. Puedes moverlos o continuar.");
  }

  function renderSetup(view) {
    var match = view.match;
    if (match.yourForms) {
      var mine = cellSet(match.yourForms);
      return card(
        "card-glow",
        title("Barcos escondidos"),
        roomArena(view),
        el("div", { class: "submitted-note", role: "status" }, "Esperando a que " + rivalName(view) + " esconda los suyos…"),
        board(
          "Tu tablero",
          function (row, col) {
            return mine[keyOf(row, col)] ? ["is-ship"] : [];
          },
          null,
          false,
          match.yourForms.map(function (form) {
            return { form: form, tone: "boat-own" };
          })
        )
      );
    }
    var draft = draftFor(match.number);
    var placed = cellSet(draft.cells.filter(Boolean));
    var rival = player(view, rivalSide(view));
    var complete = draft.cells.every(Boolean);
    return card(
      "card-glow",
      title("Esconde tus barcos"),
      roomArena(view),
      rival && rival.ready ? el("div", { class: "submitted-note", role: "status" }, rival.displayName + " ya escondió los suyos ✓") : null,
      el(
        "div",
        { class: "pieces", role: "radiogroup", "aria-label": "Barco a colocar" },
        BOATS.map(function (boat, i) {
          var picture = boatArt(boat.kind, boat.length, false);
          picture.setAttribute("width", boat.length * 17);
          picture.setAttribute("height", 17);
          return el(
            "button",
            {
              type: "button",
              // `tile`: keeps siteShell.css from padding it down to a word button.
              class: "btn-secondary tile",
              role: "radio",
              "aria-checked": draft.piece === i ? "true" : "false",
              "aria-label": boat.name + ", " + boat.length + " casillas" + (draft.cells[i] ? ", colocado" : ""),
              "data-focus": "piece-" + i,
              on: {
                click: function () {
                  draft.piece = i;
                  render();
                },
              },
            },
            picture,
            el("span", { class: "boat-name" + (draft.cells[i] ? " placed" : ""), "aria-hidden": "true" }, boat.name),
            draft.cells[i] ? el("span", { class: "tick", "aria-hidden": "true" }, "✓") : null
          );
        })
      ),
      el(
        "div",
        { class: "tools" },
        button(
          draft.vertical ? "Vertical ↕ (cambiar)" : "Horizontal ↔ (cambiar)",
          "btn-secondary",
          function () {
            draft.vertical = !draft.vertical;
            render();
          },
          { "data-focus": "turn-piece" }
        ),
        button(
          "Acomodar por mí",
          "btn-secondary",
          function () {
            arrange(draft);
          },
          { "data-focus": "arrange" }
        )
      ),
      board(
        "Tu tablero",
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
      hint("Toca una casilla para poner el barco. Toca un barco puesto para quitarlo."),
      button(
        "¡Listo!",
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
      )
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
    var who = shot.side === view.you ? "Disparaste" : rivalName(view) + " disparó";
    var found = null;
    if (shot.result === "SUNK") {
      var sunk = view.match.found[shot.side].filter(function (form) {
        return cellSet([form])[keyOf(shot.row, shot.col)];
      })[0];
      found = shot.side === view.you ? "¡hundiste " + boatOf(sunk).the + "!" : "hundió tu " + boatOf(sunk).name.toLowerCase() + ".";
    }
    return who + " en " + cellName(shot.row, shot.col) + ": " + (found || (shot.result === "HIT" ? "¡tocado!" : "agua."));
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

    return card(
      "card-glow",
      el(
        "h2",
        { class: "turn" + (mine ? " mine" : ""), tabindex: "-1", "data-heading": true, "data-focus": "heading" },
        !started(view) ? "Sorteando quién empieza…" : mine ? "Tu turno" : "Turno de " + rivalName(view)
      ),
      el("div", { class: "clock", id: "radar-clock", role: "timer", "aria-label": "Tiempo restante" }),
      last ? el("div", { class: "submitted-note", role: "status" }, last) : null,
      missed
        ? el("div", { class: "warning", role: "status" }, "Dejaste pasar " + missed + " de " + MISSED_TO_LOSE + " turnos. A los " + MISSED_TO_LOSE + " seguidos pierdes.")
        : theirMissed
          ? hint(rivalName(view) + " dejó pasar " + theirMissed + " de " + MISSED_TO_LOSE + " turnos.")
          : null,
      el(
        "div",
        { class: "meta" },
        el("span", {}, "Tablero de " + rivalName(view)),
        el("span", {}, "Hundidos " + match.found[view.you].length + " de " + LENGTHS.length)
      ),
      board(
        "Tablero de " + rivalName(view),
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
      el("p", { class: "legend" }, "• agua  ·  ✕ tocado  ·  al hundirlo, el barco aparece"),
      button(
        target ? "Disparar en " + cellName(target.row, target.col) : mine ? "Elige una casilla" : "Espera tu turno",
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
        el("span", {}, "Tu tablero"),
        el("span", {}, "Te hundieron " + match.found[rivalSide(view)].length + " de " + LENGTHS.length)
      ),
      board(
        "Tu tablero",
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
    if (match.status === "VOIDED") return { tone: "tone-neutral", text: "Partida anulada: nadie estaba jugando." };
    var forfeit = match.endReason === "FORFEIT";
    if (match.winner === view.you) {
      return { tone: "exp-celebrate", text: forfeit ? "¡Ganaste! " + rivalName(view) + " dejó pasar 3 turnos." : "¡Ganaste!" };
    }
    return { tone: "tone-neutral", text: forfeit ? "Ganó " + rivalName(view) + ": dejaste pasar 3 turnos." : "Ganó " + rivalName(view) };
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
      "card-gold ug-win",
      el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, "Resultado"),
      roomArena(view, match.winner),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      el("div", { class: "meta" }, el("span", {}, "Serie"), el("span", {}, home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins)),
      match.rivalForms
        ? [
            el("div", { class: "meta" }, el("span", {}, "Lo que escondió " + rivalName(view))),
            board(
              "Barcos de " + rivalName(view),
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
      rival.rematchRequested && !me.rematchRequested ? el("div", { class: "submitted-note", role: "status" }, rival.displayName + " quiere la revancha.") : null,
      me.rematchRequested
        ? el("div", { class: "submitted-note", role: "status" }, "Revancha pedida. Esperando a " + rival.displayName + "…")
        : button(
            "Revancha",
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

  var RULES = [
    "Cada uno esconde 4 barcos: portaaviones (4 casillas), submarino (3), lancha (2) y velero (2).",
    "Por turnos, disparan a una casilla del otro.",
    "Gana quien hunda primero los 4 barcos.",
    "60 segundos por turno; si dejas pasar 3 seguidos, pierdes.",
  ];
  function rules() {
    return el(
      "ul",
      { class: "rules" },
      RULES.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  function startCreate() {
    show(card("card-glow", title("URBANO Radar"), root.OtroJuego ? root.OtroJuego.intro("radar") : null, root.RoomShare.codeEntry(), rules(), seatForm("create", "Crear partida", create)));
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
    takeSeat(submit, "/api/radar/rooms/" + encodeURIComponent(app.code) + "/join", function (code) {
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
    root.history.replaceState(null, "", "/radar/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  function startChallenge() {
    api("GET", "/api/radar/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (result.status === 200) {
        setRetrying(null);
        if (!result.body.open) return renderFull();
        var form = seatForm("join", "Aceptar el reto", join);
        show(
          card(
            "card-glow",
            title(result.body.challenger + " te retó en URBANO Radar"),
            arena(result.body.challenger, "Tú", null, null),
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
    return el("a", { class: "btn-primary wide", href: "/radar" }, "Crear otra partida");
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
    return root.location.origin + "/radar/" + encodeURIComponent(app.code);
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
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent("Te reto en URBANO Radar: " + link),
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
      hint("Cuando tu amigo entre, los dos esconden sus barcos.")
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
    if (screen === "waiting") return "Partida creada. Comparte el enlace con tu amigo.";
    if (screen === "setup") return "Esconde tus barcos.";
    if (screen === "result") return verdictOf(view).text;
    if (!started(view)) return "Sorteando quién empieza.";
    var last = lastShotText(view);
    return (last ? last + " " : "") + (view.match.turn === view.you ? "Tu turno." : "Turno de " + rivalName(view) + ".");
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    var signature = JSON.stringify([shown, app.busy, app.target, app.draft, screen === "play" && started(view)]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      show(SCREENS[screen](view));
      app.signature = signature;
      var key = [screen, view.match ? view.match.number : 0, screen === "play" ? [view.match.turn, view.match.shots.length, started(view)] : ""].join(":");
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
    var clock = doc.getElementById("radar-clock");
    var opening = !started(view);
    var left = Math.max(0, (opening ? view.match.turnOpensAt : view.match.turnClosesAt) - serverTime());
    var seconds = Math.ceil(left / 1000);
    var text = opening ? String(Math.max(1, seconds)) : Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
    if (clock) clock.textContent = text;
    // The first turn has just opened: rebuild so that the board can be tapped.
    if (!opening && main.querySelector(".turn") && main.querySelector(".turn").textContent === "Sorteando quién empieza…") render();
  }

  function apply(view, sentAt) {
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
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
    var sentAt = monotonic();
    api("GET", "/api/radar/room").then(function (result) {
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

  function codeInAddress() {
    var found = /^\/radar\/([^/]+)\/?$/.exec(root.location.pathname);
    if (!found) return null;
    try {
      return decodeURIComponent(found[1]).trim().toUpperCase();
    } catch (e) {
      return found[1];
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
