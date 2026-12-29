// URBANO Gaming — Tic Tac Toe and 4 en línea. /tictactoe and /cuatro create; /<game>/CODE (or /linea/CODE) joins or
// continues.
//
// What this phone keeps: localStorage "urbano.linea.v1:<CODE>" holds the seat token of that room, so reloading or opening the
// link again comes back to the same seat. The token travels only in the X-Linea-Token header, never in the address or the page.
// It is removed as soon as the server says it is no longer good.
//
// Names are typed by people: they reach the page only as text (text nodes), never as markup.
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
      rules: ["Uno juega con ✕ y el otro con ○.", "Gana quien ponga 3 en línea.", "60 segundos por turno; si dejas pasar 3 seguidos, pierdes."],
    },
    FOUR: {
      name: "4 en línea", path: "/cuatro", mark: "/cuatro-mark.svg", rows: 6, cols: 7,
      pieces: { HOME: "●", AWAY: "●" },
      rules: ["Toca una columna: tu ficha cae hasta abajo.", "Gana quien ponga 4 en línea.", "60 segundos por turno; si dejas pasar 3 seguidos, pierdes."],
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
    CELL_TAKEN: "Ahí ya no cabe otra ficha.",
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
    game: "TICTACTOE",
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
        el("span", { class: "piece", "aria-hidden": "true" }, GAMES[app.game].pieces[which]),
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
    var grid = el("div", { class: "board " + (view.game === "FOUR" ? "linea-four" : "linea-three"), role: "group", "aria-label": "Tablero" });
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
        label += side === view.you ? ", tuya" : ", de " + rivalName(view);
      }
      if (winning[key]) {
        classes.push("is-winning");
        label += ", línea ganadora";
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
    if (view.match.number === 1) return "Sorteando quién empieza…";
    return view.match.turn === view.you ? "Revancha: empiezas tú" : "Revancha: empieza " + rivalName(view);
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
        !started(view) ? opening(view) : mine ? "Tu turno" : "Turno de " + rivalName(view)
      ),
      el("div", { class: "clock", id: "linea-clock", role: "timer", "aria-label": "Tiempo restante" }),
      el("p", { class: "legend" }, "Tú juegas con ", el("strong", { class: mineClass }, GAMES[view.game].pieces[view.you])),
      missed
        ? el("div", { class: "warning", role: "status" }, "Dejaste pasar " + missed + " de " + MISSED_TO_LOSE + " turnos. A los " + MISSED_TO_LOSE + " seguidos pierdes.")
        : theirMissed
          ? hint(rivalName(view) + " dejó pasar " + theirMissed + " de " + MISSED_TO_LOSE + " turnos.")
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
    if (match.status === "VOIDED") return { tone: "tone-neutral", text: "Partida anulada: nadie estaba jugando." };
    if (match.endReason === "DRAW") return { tone: "tone-neutral", text: "Empate: el tablero se llenó." };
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
              command("rematch", "/api/linea/room/rematch", { matchNumber: match.number });
            },
            { disabled: app.busy === "rematch", "data-focus": "rematch" }
          ),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "linea", token: app.token, current: app.game === "FOUR" ? "cuatro" : "tictactoe", code: app.code, match: match.number, rival: rival.displayName })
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
      GAMES[app.game].rules.map(function (line) {
        return el("li", {}, line);
      })
    );
  }

  function startCreate() {
    show(card("card-glow", title(GAMES[app.game].name), root.OtroJuego ? root.OtroJuego.intro(app.game === "FOUR" ? "cuatro" : "tictactoe") : null, root.RoomShare.codeEntry(), rules(), seatForm("create", "Crear partida", create)));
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
    var body = {};
    if (path === "/api/linea/rooms") body.game = app.game;
    asPlayer(path, body).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) {
        if (path === "/api/linea/rooms" && root.OtroJuego) root.OtroJuego.created(app.game === "FOUR" ? "cuatro" : "tictactoe", result.body.state.code);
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
    app.game = body.state.game;
    root.history.replaceState(null, "", GAMES[app.game].path + "/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  function startChallenge() {
    api("GET", "/api/linea/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (result.status === 200) {
        setRetrying(null);
        if (GAMES[result.body.game]) useGame(result.body.game);
        if (!result.body.open) return renderFull();
        var form = seatForm("join", "Aceptar el reto", join);
        show(
          card(
            "card-glow",
            title(result.body.challenger + " te retó en " + GAMES[app.game].name),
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
    return el("a", { class: "btn-primary wide", href: GAMES[app.game].path }, "Crear otra partida");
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
    return root.location.origin + GAMES[app.game].path + "/" + encodeURIComponent(app.code);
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
          href: "https://wa.me/?text=" + encodeURIComponent("Te reto en " + GAMES[app.game].name + ": " + link),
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
    if (!started(view)) return opening(view);
    var move = view.match.moves[view.match.moves.length - 1];
    var last = move && move.side !== view.you ? rivalName(view) + " jugó en " + LETTERS.charAt(move.col) + (move.row + 1) + ". " : "";
    return last + (view.match.turn === view.you ? "Tu turno." : "Turno de " + rivalName(view) + ".");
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
      show(SCREENS[screen](view));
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
    api("GET", "/api/linea/room").then(function (result) {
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

  function useGame(game) {
    app.game = game;
    var name = GAMES[game].name;
    doc.title = name + " — URBANO Gaming";
    var heading = doc.getElementById("game-title");
    if (heading) heading.textContent = name;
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

  // The Home links to /linea.html?juego=…, a real file; the address people share says the game itself.
  var asked = /[?&]juego=cuatro(&|$)/.test(root.location.search) || (address && address[1] === "cuatro");
  useGame(asked ? "FOUR" : "TICTACTOE");
  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
