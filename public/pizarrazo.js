// URBANO Pizarrazo — the game's screens: choosing teams, the drawing board, the turns and the result
// (rules in Product/Pizarrazo_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoPizarrazo.create). Every rule is the
// server's: these screens show what the server's view says and send commands that name the match and the turn.
//
// The drawing is stored nowhere: it lives on the drawer's phone and travels stroke by stroke to the other phones of the room while it
// is made (PZ-10, pizarrazoLive.js). The word is sent to the drawer's phone alone, and the board keeps it covered: it shows when a new
// word arrives and while "Ver palabra" is held. It never goes on the live line. Everything typed by a person reaches the page through
// textContent, never as markup.
(function (root) {
  "use strict";

  var MAX_PLAYERS = 20;
  var MAX_TEAMS = 4;
  var TEAM_SIZE = 2;
  var SECONDS = [45, 60, 90];
  var MAX_TURNS = 6;

  // The color bar, top to bottom, like the one people already know from their chat app: white and black, then the rainbow.
  var STOPS = [
    [0, 255, 255, 255], [0.13, 0, 0, 0], [0.2, 229, 34, 34], [0.29, 255, 140, 0], [0.37, 255, 214, 0], [0.48, 46, 178, 76],
    [0.6, 0, 188, 212], [0.7, 33, 92, 230], [0.8, 126, 58, 214], [0.9, 232, 62, 170], [1, 140, 82, 40]
  ];
  var SIZES = [3, 8, 16, 30];
  var INK_START = 0.13; // black
  // Strokes go out in bundles: often enough to look live, seldom enough for a full room.
  var LIVE_EVERY_MS = 250;
  var ASK_EVERY_MS = 1000;
  var MAX_STROKES = 2000;
  var MAX_NUMBERS = 40000;

  var STRINGS = {
    es: {
      name: "URBANO Pizarrazo",
      cancel: "Cancelar",
      "idle.lead": "Dibujá en tu teléfono mientras tu equipo adivina. Por equipos, de 4 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "config.title": "Preparar Pizarrazo",
      "config.teams": "Equipos",
      "config.move": "Tocá un nombre para pasarlo al siguiente equipo.",
      "config.shuffle": "Sortear de nuevo",
      "config.turns": "Turnos por equipo",
      "config.seconds": "Segundos por turno",
      "config.start": "Empezar partida",
      "config.few": "Se necesitan al menos 4 personas.",
      "config.many": "Juegan hasta 20 personas.",
      "config.small": "Cada equipo necesita al menos 2 personas.",
      "config.ready": "{n} turnos en total.",
      "config.out": "No juegan",
      team: "Equipo {n}",
      progress: "Turno {n} de {total}",
      "turn.of": "Dibuja {name}",
      "turn.you": "Te toca dibujar",
      "say.readyYou": "Al tocar corre el tiempo y solo vos ves la palabra. Sin letras, sin números, sin hablar y sin señas.",
      "say.ready": "{team}: {name} va a dibujar y ustedes adivinan.",
      "say.readyOthers": "Adivina {team}. Esperando que {name} empiece.",
      "say.drawing": "Adivinen lo que dibuja {name}.",
      "say.drawingOthers": "{team} está adivinando.",
      "say.drawingYou": "Tu equipo ve en sus teléfonos lo que dibujás.",
      "live.connecting": "Conectando el dibujo… Mientras tanto, miren el teléfono de {name}.",
      "live.waiting": "Esperando el primer trazo…",
      "live.label": "Dibujo de {name}",
      "say.reviewYou": "Revisá las que adivinaron.",
      "say.review": "{name} está revisando los puntos.",
      "turn.begin": "Empezar a dibujar",
      "turn.board": "Volver al lienzo",
      "turn.timeUp": "¡Tiempo!",
      "turn.guessed": "Adivinadas en este turno: {words}",
      "turn.none": "Todavía no han adivinado ninguna.",
      "turn.late": "Adivinaron «{word}» justo a tiempo",
      "turn.undo": "Quitar «{word}»",
      "turn.done": "Listo, que siga",
      "turn.skip": "Saltar este turno",
      "turn.close": "Cerrar el turno por {name}",
      "board.peek": "Ver palabra",
      "board.got": "✓ Adivinada",
      "board.close": "Salir del lienzo",
      "board.yourWord": "Tu palabra",
      "board.secret": "Que no la vean.",
      "board.draw": "Dibujar",
      "board.mistake": "Me equivoqué, no la adivinaron",
      "board.color": "Color",
      "board.size": "Grosor {n}",
      "board.eraser": "Borrador",
      "board.undo": "Deshacer",
      "board.clear": "Borrar todo",
      "score.title": "Puntos",
      "final.one": "¡Ganó {team}!",
      "final.tie": "¡Empate entre {teams}!",
      "final.again": "Otra partida",
      "final.wait": "Esperando que preparen otra partida.",
      and: " y ",
      "match.cancel": "Cancelar partida",
      "confirm.skip.title": "¿Saltar este turno?",
      "confirm.skip.body": "Se cuenta lo que ya adivinaron y sigue el otro equipo.",
      "confirm.skip.ok": "Saltar",
      "confirm.cancel.title": "¿Cancelar la partida?",
      "confirm.cancel.body": "Se termina sin resultado. La sala sigue abierta.",
      "confirm.cancel.ok": "Cancelar partida",
      "err.network": "Sin conexión. Intentá de nuevo.",
      "err.MATCH_CHANGED": "La partida cambió justo ahora. Intentá de nuevo.",
      "err.MATCH_ACTIVE": "Ya hay una partida en la sala.",
      "err.MATCH_CLOSED": "Esa partida ya terminó.",
      "err.MATCH_NOT_FOUND": "Esa partida ya no está.",
      "err.ROOM_CLOSED": "La sala ya se cerró.",
      "err.NOT_HOST": "Solo quien maneja la sala puede hacer eso.",
      "err.INVALID_TEAMS": "Cambió quién está en la sala. Revisá los equipos.",
      "err.INVALID_CONFIG": "Revisá los ajustes de la partida.",
      "err.NOT_YOUR_TURN": "No es tu turno.",
      "err.STALE_TURN": "El turno cambió justo ahora.",
      "err.STALE_WORD": "La palabra cambió justo ahora.",
      "err.WRONG_PHASE": "Se acabó el tiempo.",
      "err.UNEXPECTED": "Algo salió mal. Intentá de nuevo."
    },
    en: {
      name: "URBANO Pizarrazo",
      cancel: "Cancel",
      "idle.lead": "Draw on your phone while your team guesses. In teams, 4 to 20 people.",
      "idle.prepare": "Prepare a game",
      "config.title": "Prepare Pizarrazo",
      "config.teams": "Teams",
      "config.move": "Tap a name to move it to the next team.",
      "config.shuffle": "Shuffle again",
      "config.turns": "Turns per team",
      "config.seconds": "Seconds per turn",
      "config.start": "Start the game",
      "config.few": "At least 4 people are needed.",
      "config.many": "Up to 20 people can play.",
      "config.small": "Every team needs at least 2 people.",
      "config.ready": "{n} turns in total.",
      "config.out": "Not playing",
      team: "Team {n}",
      progress: "Turn {n} of {total}",
      "turn.of": "{name} draws",
      "turn.you": "Your turn to draw",
      "say.readyYou": "The clock starts when you tap and only you see the word. No letters, no numbers, no talking and no gestures.",
      "say.ready": "{team}: {name} is going to draw and you guess.",
      "say.readyOthers": "{team} guesses. Waiting for {name} to start.",
      "say.drawing": "Guess what {name} is drawing.",
      "say.drawingOthers": "{team} is guessing.",
      "say.drawingYou": "Your team sees on their phones what you draw.",
      "live.connecting": "Connecting the drawing… Meanwhile, look at {name}'s phone.",
      "live.waiting": "Waiting for the first stroke…",
      "live.label": "{name}'s drawing",
      "say.reviewYou": "Check the words they got.",
      "say.review": "{name} is checking the points.",
      "turn.begin": "Start drawing",
      "turn.board": "Back to the board",
      "turn.timeUp": "Time!",
      "turn.guessed": "Guessed this turn: {words}",
      "turn.none": "Nothing guessed yet.",
      "turn.late": "They got “{word}” just in time",
      "turn.undo": "Take back “{word}”",
      "turn.done": "Done, next",
      "turn.skip": "Skip this turn",
      "turn.close": "Close the turn for {name}",
      "board.peek": "See word",
      "board.got": "✓ Got it",
      "board.close": "Leave the board",
      "board.yourWord": "Your word",
      "board.secret": "Keep it hidden.",
      "board.draw": "Draw",
      "board.mistake": "My mistake, they didn't get it",
      "board.color": "Color",
      "board.size": "Size {n}",
      "board.eraser": "Eraser",
      "board.undo": "Undo",
      "board.clear": "Clear all",
      "score.title": "Points",
      "final.one": "{team} wins!",
      "final.tie": "A tie between {teams}!",
      "final.again": "Another game",
      "final.wait": "Waiting for another game to be set up.",
      and: " and ",
      "match.cancel": "Cancel the game",
      "confirm.skip.title": "Skip this turn?",
      "confirm.skip.body": "What they already guessed counts and the next team goes.",
      "confirm.skip.ok": "Skip",
      "confirm.cancel.title": "Cancel the game?",
      "confirm.cancel.body": "It ends with no result. The room stays open.",
      "confirm.cancel.ok": "Cancel the game",
      "err.network": "No connection. Try again.",
      "err.MATCH_CHANGED": "The game changed just now. Try again.",
      "err.MATCH_ACTIVE": "There is already a game in the room.",
      "err.MATCH_CLOSED": "That game is already over.",
      "err.MATCH_NOT_FOUND": "That game is gone.",
      "err.ROOM_CLOSED": "The room has been closed.",
      "err.NOT_HOST": "Only the person running the room can do that.",
      "err.INVALID_TEAMS": "Who is in the room changed. Check the teams.",
      "err.INVALID_CONFIG": "Check the game settings.",
      "err.NOT_YOUR_TURN": "It is not your turn.",
      "err.STALE_TURN": "The turn changed just now.",
      "err.STALE_WORD": "The word changed just now.",
      "err.WRONG_PHASE": "Time is up.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  /** The color at a height of the bar, from 0 (top) to 1 (bottom). */
  function colorAt(p) {
    var at = Math.min(1, Math.max(0, p));
    for (var i = 1; i < STOPS.length; i++) {
      var a = STOPS[i - 1];
      var b = STOPS[i];
      if (at <= b[0]) {
        var k = (at - a[0]) / (b[0] - a[0]);
        var mix = function (n) { return Math.round(a[n] + (b[n] - a[n]) * k); };
        return "rgb(" + mix(1) + ", " + mix(2) + ", " + mix(3) + ")";
      }
    }
    return "rgb(0, 0, 0)";
  }

  function barGradient() {
    return "linear-gradient(to bottom, " + STOPS.map(function (s) {
      return "rgb(" + s[1] + "," + s[2] + "," + s[3] + ") " + Math.round(s[0] * 100) + "%";
    }).join(", ") + ")";
  }

  /**
   * The drawing itself: a list of strokes, repainted from that list, so undo and a turned phone lose nothing. Points are kept in the
   * pixels of the board as it was when the drawing began; a board of another size shows the same drawing scaled to fit.
   */
  function board(canvas) {
    var strokes = [];
    var live = {}; // pointer id -> the stroke that finger is drawing
    var base = null;
    var context = null;

    function ctx() {
      if (!context && canvas.getContext) context = canvas.getContext("2d");
      return context;
    }

    function size() {
      var rect = canvas.getBoundingClientRect();
      return { left: rect.left, top: rect.top, w: rect.width || 1, h: rect.height || 1 };
    }

    function scale(now) {
      return base ? Math.min(now.w / base.w, now.h / base.h) : 1;
    }

    function paint(g, stroke, from) {
      var points = stroke.points;
      g.strokeStyle = g.fillStyle = stroke.color;
      g.lineWidth = stroke.width;
      g.lineCap = g.lineJoin = "round";
      g.beginPath();
      if (points.length === 1) {
        g.arc(points[0].x, points[0].y, stroke.width / 2, 0, Math.PI * 2);
        g.fill();
        return;
      }
      g.moveTo(points[from].x, points[from].y);
      for (var i = from + 1; i < points.length; i++) g.lineTo(points[i].x, points[i].y);
      g.stroke();
    }

    function prepare() {
      var g = ctx();
      if (!g) return null;
      var k = (root.devicePixelRatio || 1) * scale(size());
      g.setTransform(k, 0, 0, k, 0, 0);
      return g;
    }

    /** Points as the live line carries them: x1, y1, x2, y2… in whole pixels of the board. */
    function flat(points) {
      var list = [];
      points.forEach(function (p) { list.push(Math.round(p.x), Math.round(p.y)); });
      return list;
    }

    function unflat(list) {
      var points = [];
      for (var i = 0; i + 1 < list.length && i < MAX_NUMBERS; i += 2) points.push({ x: Number(list[i]) || 0, y: Number(list[i + 1]) || 0 });
      return points;
    }

    function redraw() {
      var g = ctx();
      if (!g) return;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      prepare();
      strokes.forEach(function (stroke) { paint(g, stroke, 0); });
    }

    function point(event, now) {
      var k = scale(now);
      return { x: (event.clientX - now.left) / k, y: (event.clientY - now.top) / k };
    }

    return {
      /** Matches the canvas to the space it has on screen. */
      fit: function () {
        var now = size();
        var ratio = root.devicePixelRatio || 1;
        var width = Math.round(now.w * ratio);
        var height = Math.round(now.h * ratio);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        redraw();
      },
      down: function (event, color, width) {
        var now = size();
        if (!base || strokes.length === 0) base = { w: now.w, h: now.h };
        var stroke = { color: color, width: width, points: [point(event, now)] };
        strokes.push(stroke);
        live[event.pointerId] = stroke;
        var g = prepare();
        if (g) paint(g, stroke, 0);
      },
      move: function (event) {
        var stroke = live[event.pointerId];
        if (!stroke) return;
        stroke.points.push(point(event, size()));
        var g = prepare();
        if (g) paint(g, stroke, stroke.points.length - 2);
      },
      up: function (event) {
        delete live[event.pointerId];
      },
      undo: function () {
        strokes.pop();
        live = {};
        redraw();
      },
      clear: function () {
        strokes = [];
        live = {};
        base = null;
        redraw();
      },
      count: function () {
        return strokes.length;
      },

      // -- for the live line ----------------------------------------------

      /** [width, height] the drawing is measured in, or null while it is empty. */
      base: function () {
        return base ? [Math.round(base.w), Math.round(base.h)] : null;
      },
      /** What has not been told yet; `told` keeps how many points of each stroke already went out. */
      news: function (told) {
        var list = [];
        strokes.forEach(function (stroke, i) {
          var from = told[i] || 0;
          if (stroke.points.length <= from) return;
          list.push({ s: i, c: stroke.color, w: stroke.width, f: from, p: flat(stroke.points.slice(from)) });
          told[i] = stroke.points.length;
        });
        return list;
      },
      all: function () {
        return strokes.map(function (stroke) { return { c: stroke.color, w: stroke.width, p: flat(stroke.points) }; });
      },
      measure: function (size) {
        base = size && size[0] > 0 && size[1] > 0 ? { w: size[0], h: size[1] } : base;
      },
      /** Adds what another phone drew. False when something before it never arrived. */
      take: function (item) {
        if (!(item.s >= 0 && item.s <= strokes.length && item.s < MAX_STROKES)) return false;
        var stroke = strokes[item.s] || { color: String(item.c), width: Number(item.w) || 1, points: [] };
        if (item.f > stroke.points.length) return false;
        var had = Math.max(0, item.f);
        stroke.points = stroke.points.slice(0, had).concat(unflat(item.p || []));
        if (!stroke.points.length) return true;
        strokes[item.s] = stroke;
        var g = prepare();
        if (g) paint(g, stroke, Math.max(0, had - 1));
        return true;
      },
      load: function (size, list) {
        // A clean board has no size of its own: keep the last one, so the sheet does not change shape.
        if (size) base = { w: size[0], h: size[1] };
        strokes = (list || []).slice(0, MAX_STROKES).map(function (s) {
          return { color: String(s.c), width: Number(s.w) || 1, points: unflat(s.p || []) };
        }).filter(function (s) { return s.points.length; });
        redraw();
      },
      /** Keeps the first `n` strokes: an undo or a clean board on the other phone. */
      cut: function (n) {
        if (n >= 0 && n < strokes.length) {
          strokes.length = n;
          redraw();
        }
      }
    };
  }

  /** api: the same one sala.js gives every game (see papelitos.js). */
  function create(api) {
    var doc = root.document;
    var st = blank();
    var drawing = board(doc.getElementById("pz-canvas"));
    var ticker = null;
    var mirror = board(doc.getElementById("pz-live-canvas")); // somebody else's drawing, as it arrives
    var line = null; // the live line of the match on
    var sender = null;
    var sized = "";
    var peeking = false;
    var picking = false;
    var ink = { at: INK_START, size: SIZES[1], eraser: false };

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every command, so a read that left before it cannot undo it
        busy: false,
        config: false,
        teamOf: {}, // member id -> team index, or -1 for somebody who sits out
        teamCount: 2,
        turns: 3,
        seconds: 60,
        errors: {},
        clock: null, // when the running turn ends, counted from what the server said was left
        canvasWord: null, // the word the strokes on the board belong to
        shut: false, // the drawer left the board on purpose
        open: false,
        boardTurn: 0, // the turn the strokes on this board belong to
        told: [], // points of each stroke already sent
        wantsAll: false, // somebody asked for the whole drawing
        sentAllAt: 0,
        askedAt: 0,
        connected: false,
        seenTurn: 0, // the turn the mirrored drawing belongs to
        watching: "" // the turn this phone already asked about
      };
    }

    // ---- words and DOM -----------------------------------------------------

    function $(id) {
      return doc.getElementById(id);
    }

    function t(key, vars) {
      var table = STRINGS[api.lang()] || STRINGS.es;
      var text = table[key] === undefined ? STRINGS.es[key] : table[key];
      return text.replace(/\{(\w+)\}/g, function (whole, name) {
        return vars && vars[name] !== undefined ? String(vars[name]) : whole;
      });
    }

    function el(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function show(id, visible) {
      $(id).hidden = !visible;
    }

    function text(id, value) {
      var node = $(id);
      if (node.textContent !== value) node.textContent = value;
    }

    function translate() {
      var nodes = doc.querySelectorAll("[data-pz]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-pz"));
      var labelled = doc.querySelectorAll("[data-pz-label]");
      for (var j = 0; j < labelled.length; j++) {
        var node = labelled[j];
        node.setAttribute("aria-label", t(node.getAttribute("data-pz-label"), { n: node.getAttribute("data-n") }));
      }
    }

    function word(value) {
      return value[api.lang()] || value.es;
    }

    function teamName(index) {
      return t("team", { n: index + 1 });
    }

    function playerName(id) {
      var players = st.match ? st.match.players : [];
      for (var i = 0; i < players.length; i++) if (players[i].id === id) return players[i].displayName;
      return "";
    }

    function hosting() {
      return !!st.room && st.room.you.isHost;
    }

    function selectOptions(select, values, chosen) {
      var signature = values.join();
      if (select.getAttribute("data-drawn") !== signature) {
        select.setAttribute("data-drawn", signature);
        select.textContent = "";
        values.forEach(function (value) {
          var option = el("option", "", String(value));
          option.value = String(value);
          select.appendChild(option);
        });
      }
      select.value = String(chosen);
    }

    // ---- server ------------------------------------------------------------

    function setError(place, key) {
      st.errors = {};
      if (key) st.errors[place] = key;
    }

    function drawErrors() {
      ["config", "play"].forEach(function (place) {
        var key = st.errors[place];
        var node = $("pz-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    /** name null: start a new match. */
    function command(name, body, place) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var path = "/api/party/pizarrazo";
      if (name !== null) {
        if (!st.match) return Promise.resolve();
        path += "/" + name;
        body.matchId = st.match.id;
      }
      st.busy = true;
      st.generation += 1;
      api.invalidate();
      setError(null);
      render();
      var sentAt = Date.now();
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate();
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          // The others read the room every few seconds; this makes them look now.
          if (line) line.send({ k: "poke" });
          take(result.json.match, sentAt);
          render();
          return api.refresh();
        }
        var code = result.status === 0 ? "network" : result.json && result.json.error;
        setError(place, STRINGS.es["err." + code] ? "err." + code : "err.UNEXPECTED");
        render();
        if (result.status !== 0) return api.refresh();
      });
    }

    function confirm(key, onYes) {
      api.confirm({
        title: key + ".title",
        body: key + ".body",
        ok: key + ".ok",
        vars: {},
        translate: t,
        onConfirm: function () {
          api.closeDialog();
          onYes();
        }
      });
    }

    /** Called after every room read. */
    function sync(token, room) {
      if (st.token && (token !== st.token || !st.room || st.room.code !== room.code)) reset();
      st.token = token;
      st.room = room;
      var mine = room.match && room.match.game === "PIZARRAZO";
      if (!mine || (room.match.status !== "PLAYING" && room.match.status !== "FINISHED")) {
        if (!st.busy) take(null);
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      var sentAt = Date.now();
      return api.request("GET", "/api/party/pizarrazo", { token: token }).then(function (result) {
        if (token !== st.token || generation !== st.generation) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status !== 200) return;
        take(result.json.match, sentAt);
        render();
      });
    }

    function take(match, sentAt) {
      var previous = st.match;
      var next = match && match.status !== "CANCELLED" ? match : null;
      if ((previous ? previous.id : null) !== (next ? next.id : null)) {
        st.errors = {};
        st.clock = null;
        st.canvasWord = null;
        st.shut = false;
        drawing.clear();
        if (next) adopt(next);
      } else if (previous && next && previous.turn.seq !== next.turn.seq) {
        st.errors = {};
        st.shut = false;
      }
      st.match = next;
      readClock(sentAt);
      follow();
    }

    /** The settings of the match on, so "another game" starts from them. */
    function adopt(match) {
      st.config = false;
      st.teamCount = match.teamCount;
      st.turns = match.turnsPerTeam;
      st.seconds = match.turnSeconds;
      st.teamOf = {};
      if (st.room) st.room.members.forEach(function (m) { st.teamOf[m.id] = -1; });
      match.players.forEach(function (p) { st.teamOf[p.id] = p.teamIndex; });
    }

    // ---- the live line -------------------------------------------------------

    function drawer() {
      return !!st.match && st.match.turn.isYou;
    }

    function watching() {
      return !!st.match && st.match.status === "PLAYING" && !st.match.turn.isYou;
    }

    function hangUp() {
      if (line) line.close();
      line = null;
      if (sender) root.clearInterval(sender);
      sender = null;
      st.connected = false;
    }

    /** Opens the line of the match on, keeps it to the turn being played and hangs up when the match is over. */
    function follow() {
      var match = st.match;
      var live = !!match && match.status === "PLAYING" && !!root.UrbanoLive;
      if (line && (!live || line.match !== match.id)) hangUp();
      if (!live) {
        mirror.clear();
        st.seenTurn = 0;
        st.watching = "";
        return;
      }
      if (match.turn.seq > st.seenTurn) {
        st.seenTurn = match.turn.seq;
        mirror.clear();
      }
      if (!line) {
        var handle = { match: match.id };
        line = handle;
        var wire = root.UrbanoLive.open("pizarrazo-" + match.id, {
          message: function (message) {
            if (line === handle && message) hear(message);
          },
          status: function (up) {
            if (line !== handle) return;
            st.connected = up;
            if (up && watching()) ask();
            render();
          }
        });
        handle.send = wire.send;
        handle.close = wire.close;
        sender = root.setInterval(flush, LIVE_EVERY_MS);
      }
      // A turn found already running: the strokes made before this phone was listening are asked for, once.
      var turnKey = match.id + ":" + match.turn.seq;
      if (watching() && match.turn.phase !== "READY" && st.watching !== turnKey && st.connected) {
        st.watching = turnKey;
        ask();
      }
    }

    function ask() {
      if (!line || !line.send || Date.now() - st.askedAt < ASK_EVERY_MS) return;
      st.askedAt = Date.now();
      line.send({ k: "hi" });
    }

    function mine() {
      return drawer() && st.boardTurn === st.match.turn.seq;
    }

    /** The drawer's phone tells what is new since the last time. */
    function flush() {
      if (!line || !line.send || !mine()) return;
      var turn = st.match.turn.seq;
      var all = st.wantsAll && Date.now() - st.sentAllAt >= ASK_EVERY_MS;
      var list = drawing.news(st.told);
      if (all) {
        st.wantsAll = false;
        st.sentAllAt = Date.now();
        line.send({ k: "all", t: turn, b: drawing.base(), list: drawing.all() });
      } else if (list.length) {
        line.send({ k: "ink", t: turn, b: drawing.base(), list: list });
      }
    }

    /** After an undo or a clean board. */
    function tellCut() {
      st.told.length = Math.min(st.told.length, drawing.count());
      if (line && line.send && mine()) line.send({ k: "cut", t: st.match.turn.seq, n: drawing.count() });
    }

    function hear(message) {
      if (message.k === "poke") return void api.refresh();
      if (message.k === "hi") {
        if (drawer()) st.wantsAll = true;
        return;
      }
      if (!watching() || !(message.t >= st.seenTurn)) return;
      if (message.t > st.seenTurn) {
        // The next turn is already drawing and this phone had not heard of it.
        st.seenTurn = message.t;
        mirror.clear();
        api.refresh();
      }
      if (message.k === "cut") mirror.cut(message.n);
      else if (message.k === "all" && Array.isArray(message.list)) mirror.load(message.b, message.list);
      else if (message.k === "ink" && Array.isArray(message.list)) {
        mirror.measure(message.b);
        var whole = true;
        message.list.forEach(function (item) { whole = mirror.take(item) && whole; });
        if (!whole) ask();
      }
      drawLive();
    }

    /** The other phones' view of the drawing, shaped like the drawer's board. */
    function drawLive() {
      var match = st.match;
      var turn = match ? match.turn : null;
      var drawnNow = !!match && st.seenTurn >= turn.seq && mirror.count() > 0;
      var visible = !!line && watching() && (turn.phase === "DRAWING" || drawnNow);
      var figure = $("pz-live");
      var was = !figure.hidden;
      show("pz-live", visible);
      if (!visible) return;
      var name = playerName(turn.drawerId);
      var canvas = $("pz-live-canvas");
      var base = mirror.base() || [9, 17]; // about the shape of a phone's board
      var shape = base.join("x");
      if (shape !== sized) {
        sized = shape;
        canvas.style.aspectRatio = base[0] + " / " + base[1];
        canvas.style.width = "min(100%, " + (60 * base[0] / base[1]).toFixed(1) + "vh)";
        mirror.fit();
      } else if (!was) {
        mirror.fit();
      }
      canvas.setAttribute("aria-label", t("live.label", { name: name }));
      var note = !st.connected ? t("live.connecting", { name: name }) : mirror.count() ? "" : t("live.waiting");
      text("pz-live-note", note);
      show("pz-live-note", !!note);
    }

    // ---- the clock ----------------------------------------------------------

    /** The server says how long is left. Counted from when we asked, an estimate can only be early, so the latest one is kept. */
    function readClock(sentAt) {
      var match = st.match;
      if (!match || match.status !== "PLAYING" || match.turn.phase !== "DRAWING") {
        st.clock = null;
      } else {
        var end = sentAt + match.turn.msLeft;
        var key = match.id + ":" + match.turn.seq;
        if (!st.clock || st.clock.key !== key) st.clock = { key: key, end: end, rang: false };
        else if (end > st.clock.end) st.clock.end = end;
      }
      if (st.clock && !ticker) ticker = root.setInterval(tick, 250);
      if (!st.clock && ticker) {
        root.clearInterval(ticker);
        ticker = null;
      }
    }

    function msLeft() {
      return st.clock ? st.clock.end - Date.now() : 0;
    }

    function drawClock() {
      var seconds = st.clock ? String(Math.max(0, Math.ceil(msLeft() / 1000))) : "";
      text("pz-timer", seconds);
      text("pz-board-timer", seconds);
    }

    function tick() {
      if (!st.clock) return;
      drawClock();
      if (msLeft() > 0 || st.clock.rang) return;
      st.clock.rang = true;
      if (root.navigator.vibrate) root.navigator.vibrate(400);
      render();
      api.refresh();
    }

    // ---- preparing a match --------------------------------------------------

    function mostTeams(people) {
      return Math.max(2, Math.min(MAX_TEAMS, Math.floor(people / TEAM_SIZE)));
    }

    /** Everybody who plays, dealt at random into teams of the same size, give or take one. */
    function shuffle() {
      var members = st.room.members.filter(function (m) { return st.teamOf[m.id] !== -1; });
      for (var i = members.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var swap = members[i];
        members[i] = members[j];
        members[j] = swap;
      }
      members.forEach(function (m, n) { st.teamOf[m.id] = n % st.teamCount; });
    }

    /** Somebody who just arrived joins the smallest team; a team that no longer exists is dealt again. */
    function settle() {
      var members = st.room.members;
      var most = mostTeams(members.length);
      var again = false;
      if (st.teamCount > most) {
        st.teamCount = most;
        again = true;
      }
      var fresh = members.filter(function (m) { return st.teamOf[m.id] === undefined; });
      if (fresh.length === members.length) {
        members.forEach(function (m) { st.teamOf[m.id] = 0; });
        again = true;
      } else {
        fresh.forEach(function (m) {
          var sizes = teamsNow().map(function (team) { return team.length; });
          st.teamOf[m.id] = sizes.indexOf(Math.min.apply(Math, sizes));
        });
      }
      if (again) shuffle();
    }

    function teamsNow() {
      var teams = [];
      for (var i = 0; i < st.teamCount; i++) teams.push([]);
      st.room.members.forEach(function (m) {
        if (teams[st.teamOf[m.id]]) teams[st.teamOf[m.id]].push(m);
      });
      return teams;
    }

    function drawConfig() {
      settle();
      var members = st.room.members;
      var counts = [];
      for (var n = 2; n <= mostTeams(members.length); n++) counts.push(n);
      selectOptions($("pz-team-count"), counts, st.teamCount);
      var turns = [];
      for (var k = 1; k <= MAX_TURNS; k++) turns.push(k);
      selectOptions($("pz-turns"), turns, st.turns);
      selectOptions($("pz-seconds"), SECONDS, st.seconds);

      var teams = teamsNow();
      var sitting = members.filter(function (m) { return st.teamOf[m.id] === -1; });
      var signature = JSON.stringify([api.lang(), members.map(function (m) { return [m.id, m.displayName, st.teamOf[m.id]]; }), st.teamCount]);
      var box = $("pz-teams");
      if (box.getAttribute("data-drawn") !== signature) {
        box.setAttribute("data-drawn", signature);
        box.textContent = "";
        var block = function (title, list, index) {
          var node = el("div", "pz-team-block");
          node.setAttribute("data-team", String(index));
          node.appendChild(el("p", "pz-team-title", title));
          var chips = el("div", "pp-chips");
          list.forEach(function (member) {
            var chip = el("button", "pp-chip", member.displayName);
            chip.type = "button";
            chip.addEventListener("click", function () {
              var at = st.teamOf[member.id];
              st.teamOf[member.id] = at === -1 ? 0 : at + 1 < st.teamCount ? at + 1 : -1;
              render();
            });
            chips.appendChild(chip);
          });
          node.appendChild(chips);
          box.appendChild(node);
        };
        teams.forEach(function (list, i) { block(teamName(i), list, i); });
        if (sitting.length) block(t("config.out"), sitting, -1);
      }

      var playing = members.length - sitting.length;
      var problem = playing < 2 * TEAM_SIZE ? "config.few"
        : playing > MAX_PLAYERS ? "config.many"
          : teams.some(function (team) { return team.length < TEAM_SIZE; }) ? "config.small" : null;
      text("pz-config-hint", problem ? t(problem) : t("config.ready", { n: st.teamCount * st.turns }));
      $("pz-start").disabled = !!problem || st.busy;
    }

    function startMatch() {
      var teams = teamsNow().map(function (team) { return team.map(function (m) { return m.id; }); });
      return command(null, { teams: teams, turnsPerTeam: st.turns, turnSeconds: st.seconds }, "config");
    }

    // ---- drawing ------------------------------------------------------------

    function lastGuessed(match) {
      var list = match.turn.guessed;
      return list.length ? list[list.length - 1] : null;
    }

    function guessedCommand(name, value) {
      command(name, { turnSeq: st.match.turn.seq, wordId: value.id }, "play");
    }

    /** The board is up while this phone's turn is running and nobody sent it away. */
    function boardWanted() {
      var match = st.match;
      return !!match && match.status === "PLAYING" && match.turn.isYou && match.turn.phase === "DRAWING" &&
        !!match.turn.word && !st.shut && msLeft() > 0;
    }

    function drawBoard() {
      var open = boardWanted();
      var was = st.open;
      st.open = open;
      show("pz-board", open);
      doc.body.classList.toggle("pz-drawing", open);
      if (!open) {
        hidePeek();
        picking = false;
        return;
      }
      if (!was) drawing.fit();
      var match = st.match;
      var fresh = match.turn.word.id !== st.canvasWord;
      show("pz-cover", fresh);
      text("pz-cover-word", fresh ? word(match.turn.word) : "");
      var last = lastGuessed(match);
      show("pz-cover-mistake", fresh && !!last);
      $("pz-got").disabled = st.busy || fresh;
      var error = st.errors.play;
      text("pz-board-error", error ? t(error) : "");
      show("pz-board-error", !!error);
      drawClock();
    }

    function drawTools() {
      var color = colorAt(ink.at);
      $("pz-thumb").style.top = ink.at * 100 + "%";
      $("pz-thumb").style.background = color;
      var sizes = doc.querySelectorAll(".pz-size");
      for (var i = 0; i < sizes.length; i++) {
        sizes[i].setAttribute("aria-pressed", String(!ink.eraser && SIZES[i] === ink.size));
        sizes[i].firstElementChild.style.background = color;
      }
      $("pz-eraser").setAttribute("aria-pressed", String(ink.eraser));
      $("pz-colors").setAttribute("aria-valuenow", String(Math.round(ink.at * 100)));
    }

    function hidePeek() {
      peeking = false;
      show("pz-peek-word", false);
      text("pz-peek-word", "");
    }

    function peek() {
      if (!st.match || !st.match.turn.word) return;
      peeking = true;
      text("pz-peek-word", word(st.match.turn.word));
      show("pz-peek-word", true);
    }

    function pick(event) {
      var rect = $("pz-colors").getBoundingClientRect();
      if (!rect.height) return;
      ink.at = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      ink.eraser = false;
      drawTools();
    }

    // ---- the turn and the score ---------------------------------------------

    function drawTurn(match) {
      var turn = match.turn;
      var name = playerName(turn.drawerId);
      var team = teamName(turn.teamIndex);
      var mine = match.you.teamIndex === turn.teamIndex;
      var over = turn.phase === "REVIEW" || (turn.phase === "DRAWING" && msLeft() <= 0);
      var say;
      if (turn.isYou) say = over ? "say.reviewYou" : turn.phase === "READY" ? "say.readyYou" : "say.drawingYou";
      else if (over) say = "say.review";
      else if (turn.phase === "READY") say = mine ? "say.ready" : "say.readyOthers";
      else say = mine ? "say.drawing" : "say.drawingOthers";

      text("pz-progress", t("progress", { n: turn.seq, total: match.teamCount * match.turnsPerTeam }));
      text("pz-turn-of", (turn.isYou ? t("turn.you") : t("turn.of", { name: name })) + " · " + team);
      text("pz-say", t(say, { name: name, team: team }));
      show("pz-timer", turn.phase === "DRAWING" && !over);
      show("pz-timeup", over);
      drawClock();

      var words = turn.guessed.map(word);
      text("pz-guessed", words.length ? t("turn.guessed", { words: words.join(", ") }) : turn.phase === "READY" ? "" : t("turn.none"));

      var last = lastGuessed(match);
      var review = turn.isYou && turn.phase === "REVIEW";
      show("pz-begin", turn.isYou && turn.phase === "READY");
      show("pz-back", turn.isYou && turn.phase === "DRAWING" && !over && st.shut);
      show("pz-late", review && turn.late && !!turn.word);
      text("pz-late", review && turn.word ? t("turn.late", { word: word(turn.word) }) : "");
      show("pz-undo", review && !!last);
      text("pz-undo", last ? t("turn.undo", { word: word(last) }) : "");
      show("pz-done", review);
      show("pz-skip", hosting() && !review);
      text("pz-skip", over ? t("turn.close", { name: name }) : t("turn.skip"));
      ["pz-begin", "pz-late", "pz-undo", "pz-done", "pz-skip"].forEach(function (id) { $(id).disabled = st.busy; });
    }

    function drawScore(match) {
      var finished = match.status === "FINISHED";
      var signature = JSON.stringify([api.lang(), match.players, match.scores, finished ? match.winners : match.turn.teamIndex]);
      var list = $("pz-scoreboard");
      if (list.getAttribute("data-drawn") === signature) return;
      list.setAttribute("data-drawn", signature);
      list.textContent = "";
      match.scores.forEach(function (score, i) {
        var marked = finished ? match.winners.indexOf(i) !== -1 : match.turn.teamIndex === i;
        var row = el("li", marked ? (finished ? "pz-row pz-row--won" : "pz-row pz-row--now") : "pz-row");
        var who = el("div", "pz-row-team");
        who.appendChild(el("span", "pz-row-name", teamName(i)));
        var members = match.players.filter(function (p) { return p.teamIndex === i; });
        who.appendChild(el("span", "pz-row-members", members.map(function (p) { return p.displayName; }).join(", ")));
        row.appendChild(who);
        row.appendChild(el("span", "pz-row-score", String(score)));
        list.appendChild(row);
      });
    }

    function drawFinal(match) {
      var winners = match.winners.map(teamName);
      text("pz-winner", winners.length === 1 ? t("final.one", { team: winners[0] }) : t("final.tie", { teams: winners.join(t("and")) }));
      show("pz-again", hosting());
      show("pz-final-wait", !hosting());
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && st.room.match.game !== "PIZARRAZO" ? st.room.match.status : null;
      show("pizarrazo", other !== "SETUP" && other !== "PLAYING");
      if (!hosting()) st.config = false;
      var finished = !!match && match.status === "FINISHED";

      show("pz-idle", !match && !st.config);
      show("pz-prepare", hosting());
      show("pz-config", st.config);
      if (st.config) drawConfig();
      show("pz-match", !!match && !(finished && st.config));
      if (match) {
        show("pz-turn", !finished);
        show("pz-final", finished);
        show("pz-cancel-match", !finished && hosting());
        if (finished) drawFinal(match);
        else drawTurn(match);
        drawScore(match);
      }
      drawLive();
      drawBoard();
      drawErrors();
    }

    function reset() {
      hangUp();
      mirror.clear();
      sized = "";
      st = blank();
      if (ticker) {
        root.clearInterval(ticker);
        ticker = null;
      }
      drawing.clear();
      hidePeek();
      show("pz-board", false);
      show("pz-live", false);
      doc.body.classList.remove("pz-drawing");
      ["pz-teams", "pz-scoreboard"].forEach(function (id) {
        $(id).textContent = "";
        $(id).removeAttribute("data-drawn");
      });
      $("pizarrazo").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    function openConfig() {
      st.config = true;
      st.errors = {};
      $("pz-teams").removeAttribute("data-drawn");
      render();
    }

    $("pz-prepare").addEventListener("click", openConfig);
    $("pz-again").addEventListener("click", openConfig);
    $("pz-config-close").addEventListener("click", function () {
      st.config = false;
      st.errors = {};
      render();
    });
    $("pz-team-count").addEventListener("change", function () {
      st.teamCount = Number($("pz-team-count").value);
      shuffle();
      render();
    });
    $("pz-turns").addEventListener("change", function () {
      st.turns = Number($("pz-turns").value);
      render();
    });
    $("pz-seconds").addEventListener("change", function () {
      st.seconds = Number($("pz-seconds").value);
    });
    $("pz-shuffle").addEventListener("click", function () {
      shuffle();
      render();
    });
    $("pz-config").addEventListener("submit", function (event) {
      event.preventDefault();
      startMatch();
    });

    function turnCommand(name) {
      if (st.match) command(name, { turnSeq: st.match.turn.seq }, "play");
    }

    $("pz-begin").addEventListener("click", function () { turnCommand("start"); });
    $("pz-done").addEventListener("click", function () { turnCommand("end"); });
    $("pz-skip").addEventListener("click", function () {
      if (!st.match) return;
      var seq = st.match.turn.seq;
      confirm("confirm.skip", function () { command("end", { turnSeq: seq }, "play"); });
    });
    $("pz-late").addEventListener("click", function () {
      if (st.match && st.match.turn.word) guessedCommand("guessed", st.match.turn.word);
    });
    $("pz-undo").addEventListener("click", function () {
      if (st.match && lastGuessed(st.match)) guessedCommand("undo", lastGuessed(st.match));
    });
    $("pz-back").addEventListener("click", function () {
      st.shut = false;
      render();
    });
    $("pz-cancel-match").addEventListener("click", function () {
      confirm("confirm.cancel", function () { command("cancel", {}, "play"); });
    });

    $("pz-board-close").addEventListener("click", function () {
      st.shut = true;
      render();
    });
    $("pz-got").addEventListener("click", function () {
      if (st.match && st.match.turn.word) guessedCommand("guessed", st.match.turn.word);
    });
    $("pz-cover-ok").addEventListener("click", function () {
      if (!st.match || !st.match.turn.word) return;
      // A new word starts on a clean board. Until this tap the old drawing is kept, so a mistaken "got it" can be taken back.
      drawing.clear();
      st.told = [];
      st.boardTurn = st.match.turn.seq;
      tellCut();
      st.canvasWord = st.match.turn.word.id;
      ink.eraser = false;
      drawTools();
      render();
    });
    $("pz-cover-mistake").addEventListener("click", function () {
      if (st.match && lastGuessed(st.match)) guessedCommand("undo", lastGuessed(st.match));
    });

    var see = $("pz-peek");
    see.addEventListener("pointerdown", peek);
    ["pointerup", "pointercancel", "pointerleave", "blur"].forEach(function (name) {
      see.addEventListener(name, hidePeek);
    });
    see.addEventListener("contextmenu", function (event) { event.preventDefault(); });
    see.addEventListener("keydown", function (event) {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        peek();
      }
    });
    see.addEventListener("keyup", function (event) {
      if (event.key === " " || event.key === "Enter") hidePeek();
    });
    doc.addEventListener("visibilitychange", function () {
      if (peeking) hidePeek();
    });

    var canvas = $("pz-canvas");
    canvas.addEventListener("pointerdown", function (event) {
      event.preventDefault();
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
      drawing.down(event, ink.eraser ? "#ffffff" : colorAt(ink.at), ink.eraser ? SIZES[SIZES.length - 1] : ink.size);
    });
    canvas.addEventListener("pointermove", function (event) { drawing.move(event); });
    ["pointerup", "pointercancel"].forEach(function (name) {
      canvas.addEventListener(name, function (event) { drawing.up(event); });
    });
    canvas.addEventListener("contextmenu", function (event) { event.preventDefault(); });

    var bar = $("pz-colorbar");
    $("pz-colors").style.background = barGradient();
    bar.addEventListener("pointerdown", function (event) {
      event.preventDefault();
      picking = true;
      if (bar.setPointerCapture) bar.setPointerCapture(event.pointerId);
      pick(event);
    });
    bar.addEventListener("pointermove", function (event) {
      if (picking) pick(event);
    });
    ["pointerup", "pointercancel"].forEach(function (name) {
      bar.addEventListener(name, function () { picking = false; });
    });
    $("pz-colors").addEventListener("keydown", function (event) {
      var step = event.key === "ArrowDown" ? 0.02 : event.key === "ArrowUp" ? -0.02 : 0;
      if (!step) return;
      event.preventDefault();
      ink.at = Math.min(1, Math.max(0, ink.at + step));
      ink.eraser = false;
      drawTools();
    });

    Array.prototype.forEach.call(doc.querySelectorAll(".pz-size"), function (node, i) {
      node.addEventListener("click", function () {
        ink.size = SIZES[i];
        ink.eraser = false;
        drawTools();
      });
    });
    $("pz-eraser").addEventListener("click", function () {
      ink.eraser = true;
      drawTools();
    });
    $("pz-stroke-undo").addEventListener("click", function () {
      drawing.undo();
      tellCut();
    });
    $("pz-clear").addEventListener("click", function () {
      drawing.clear();
      tellCut();
    });
    root.addEventListener("resize", function () {
      if (st.open) drawing.fit();
      if (!$("pz-live").hidden) mirror.fit();
    });
    // A phone that was asleep may have missed strokes.
    doc.addEventListener("visibilitychange", function () {
      if (!doc.hidden && watching()) ask();
    });
    drawTools();

    return {
      sync: sync,
      /** The language changed. */
      relabel: function () {
        render();
      },
      /** The page left this room. */
      reset: reset,
      /** The seat is gone for good: nothing of this game is kept on the phone. */
      discard: function () {}
    };
  }

  root.UrbanoPizarrazo = { create: create, strings: STRINGS, colorAt: colorAt };
})(window);
