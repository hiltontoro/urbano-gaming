// URBANO Sumazo — the game's screens: preparing a match, the board everybody plays at the same time, the table after each round and
// the result (rules in Product/Sumazo_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoSumazo.create).
//
// The board moves on the phone at once. Every move made in the round is then sent to the server, which plays them all again from
// the start and keeps its own score (SZ-8). One request travels at a time and carries the whole list, so a lost or late one changes
// nothing, and a reload gets the same board back.
(function (root) {
  "use strict";

  var MIN_PLAYERS = 2;
  var MAX_PLAYERS = 20;
  var SIZE = 5;
  var CELLS = SIZE * SIZE;
  var GRACE_MS = 3000; // how long after the time the server still takes a move
  var RETRY_MS = 1500;
  var TICK_MS = 200;

  var STRINGS = {
    es: {
      name: "URBANO Sumazo",
      cancel: "Cancelar",
      "idle.lead": "Juntá números iguales y sumá más que los demás. Todos con el mismo tablero, de 2 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "config.title": "Preparar Sumazo",
      "config.players": "¿Quiénes juegan?",
      "config.start": "Empezar partida",
      "config.hint": "{n} personas. 3 rondas de 2 minutos, todos con el mismo tablero.",
      "config.few": "Se necesitan al menos 2 personas.",
      "config.many": "Juegan hasta 20 personas.",
      "play.round": "Ronda {n} de {total}",
      "play.time": "Tiempo",
      "play.points": "Puntos",
      "play.moves": "Jugadas",
      "say.countdown": "Preparate…",
      "say.play": "Tocá un número y después uno igual que esté al lado.",
      "say.moves": "Usaste todas tus jugadas. Esperando a los demás.",
      "say.stuck": "Te quedaste sin parejas. Esperando a los demás.",
      "say.timeup": "¡Tiempo!",
      "say.watching": "No estás en esta partida. La tabla sale al terminar la ronda.",
      "cell.label": "{n}, fila {row}, columna {col}",
      "cell.hidden": "Casilla tapada",
      "result.title": "Así van tras la ronda {n}",
      "result.next": "Siguiente ronda",
      "result.final": "Ver quién ganó",
      "result.end": "Terminar aquí",
      "result.wait": "Esperando la siguiente ronda.",
      "result.waitFinal": "Esperando el resultado final.",
      "final.tie": "¡Empate!",
      "final.winner": "¡Gana {names}!",
      "final.winners": "¡Ganan {names}!",
      "final.COMPLETED": "Se jugaron las {n} rondas.",
      "final.ENDED_EARLY": "La partida terminó antes de las {n} rondas.",
      "final.again": "Otra partida",
      "final.wait": "Esperando que preparen otra partida.",
      "seats.title": "En la partida ({n})",
      "seats.done": "terminó",
      "match.cancel": "Cancelar partida",
      "confirm.end.title": "¿Terminar aquí?",
      "confirm.end.body": "Gana quien va adelante. Rondas sin jugar: {n}.",
      "confirm.end.ok": "Terminar",
      "confirm.cancel.title": "¿Cancelar la partida?",
      "confirm.cancel.body": "Se termina sin resultado. La sala sigue abierta.",
      "confirm.cancel.ok": "Cancelar partida",
      "err.network": "Sin conexión. Reintentando…",
      "err.MATCH_CHANGED": "La partida cambió justo ahora. Intentá de nuevo.",
      "err.MATCH_ACTIVE": "Ya hay una partida en la sala.",
      "err.MATCH_CLOSED": "Esa partida ya terminó.",
      "err.MATCH_NOT_FOUND": "Esa partida ya no está.",
      "err.ROOM_CLOSED": "La sala ya se cerró.",
      "err.NOT_HOST": "Solo quien maneja la sala puede hacer eso.",
      "err.INVALID_PLAYERS": "Cambió quién está en la sala. Revisá la lista.",
      "err.NOT_A_PLAYER": "No estás en esta partida.",
      "err.INVALID_MOVE": "Tu tablero se desacomodó. Lo cargamos de nuevo.",
      "err.MOVES_OUT_OF_SYNC": "Tu tablero se desacomodó. Lo cargamos de nuevo.",
      "err.UNEXPECTED": "Algo salió mal. Intentá de nuevo."
    },
    en: {
      name: "URBANO Sumazo",
      cancel: "Cancel",
      "idle.lead": "Join equal numbers and add up more than anybody. Everybody on the same board, 2 to 20 people.",
      "idle.prepare": "Prepare a game",
      "config.title": "Prepare Sumazo",
      "config.players": "Who is playing?",
      "config.start": "Start the game",
      "config.hint": "{n} people. 3 rounds of 2 minutes, everybody on the same board.",
      "config.few": "At least 2 people are needed.",
      "config.many": "Up to 20 people can play.",
      "play.round": "Round {n} of {total}",
      "play.time": "Time",
      "play.points": "Points",
      "play.moves": "Moves",
      "say.countdown": "Get ready…",
      "say.play": "Tap a number, then an equal one right beside it.",
      "say.moves": "You used all your moves. Waiting for the others.",
      "say.stuck": "No pairs left for you. Waiting for the others.",
      "say.timeup": "Time!",
      "say.watching": "You are not in this game. The table appears when the round ends.",
      "cell.label": "{n}, row {row}, column {col}",
      "cell.hidden": "Covered square",
      "result.title": "Standings after round {n}",
      "result.next": "Next round",
      "result.final": "See who won",
      "result.end": "End it here",
      "result.wait": "Waiting for the next round.",
      "result.waitFinal": "Waiting for the final result.",
      "final.tie": "It's a tie!",
      "final.winner": "{names} wins!",
      "final.winners": "{names} win!",
      "final.COMPLETED": "All {n} rounds were played.",
      "final.ENDED_EARLY": "The game ended before the {n} rounds.",
      "final.again": "Another game",
      "final.wait": "Waiting for another game to be set up.",
      "seats.title": "In the game ({n})",
      "seats.done": "done",
      "match.cancel": "Cancel the game",
      "confirm.end.title": "End it here?",
      "confirm.end.body": "Whoever is ahead wins. Rounds not played: {n}.",
      "confirm.end.ok": "End it",
      "confirm.cancel.title": "Cancel the game?",
      "confirm.cancel.body": "It ends with no result. The room stays open.",
      "confirm.cancel.ok": "Cancel the game",
      "err.network": "No connection. Retrying…",
      "err.MATCH_CHANGED": "The game changed just now. Try again.",
      "err.MATCH_ACTIVE": "There is already a game in the room.",
      "err.MATCH_CLOSED": "That game is already over.",
      "err.MATCH_NOT_FOUND": "That game is gone.",
      "err.ROOM_CLOSED": "The room has been closed.",
      "err.NOT_HOST": "Only the person running the room can do that.",
      "err.INVALID_PLAYERS": "Who is in the room changed. Check the list.",
      "err.NOT_A_PLAYER": "You are not in this game.",
      "err.INVALID_MOVE": "Your board got out of step. It was loaded again.",
      "err.MOVES_OUT_OF_SYNC": "Your board got out of step. It was loaded again.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  // ---- the board (the same steps as lib/sumazo/board.ts) ------------------

  function isAdjacent(a, b) {
    return Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE)) + Math.abs((a % SIZE) - (b % SIZE)) === 1;
  }

  function hasPair(cells) {
    for (var i = 0; i < CELLS; i++) {
      if (i % SIZE < SIZE - 1 && cells[i] === cells[i + 1]) return true;
      if (i + SIZE < CELLS && cells[i] === cells[i + SIZE]) return true;
    }
    return false;
  }

  /** One move on a board in play ({cells, taken, incoming}); returns the points it makes. */
  function applyMove(board, from, to) {
    board.cells[to] *= 2;
    var points = board.cells[to];
    var col = from % SIZE;
    for (var at = from; at >= SIZE; at -= SIZE) board.cells[at] = board.cells[at - SIZE];
    board.cells[col] = board.incoming[col][board.taken[col]++];
    return points;
  }

  /** api: the same one sala.js gives every game (see papelitos.js). */
  function create(api) {
    var doc = root.document;
    var st = blank();
    var ticker = null;
    var retryTimer = null; // one at a time, however many taps failed to travel
    var refreshTimer = null;

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every host command, so a read that left before it cannot undo it
        busy: false,
        config: false,
        excluded: {}, // member ids left out of the last match this phone prepared
        mine: null, // my board in the round on screen
        selected: null,
        clock: null, // the round's start and end, in this phone's time
        sending: false,
        phase: null,
        broughtUp: "",
        errors: {}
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

    /** Rebuilds a list only when what it shows changes. */
    function redraw(id, signature, fill) {
      var node = $(id);
      var key = JSON.stringify([api.lang(), signature]);
      if (node.getAttribute("data-drawn") === key) return;
      node.setAttribute("data-drawn", key);
      node.textContent = "";
      fill(node);
    }

    function translate() {
      var nodes = doc.querySelectorAll("[data-sz]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-sz"));
    }

    function playerName(id) {
      var players = st.match ? st.match.players : [];
      for (var i = 0; i < players.length; i++) if (players[i].id === id) return players[i].displayName;
      return "";
    }

    function hosting() {
      return !!st.room && st.room.you.isHost;
    }

    // ---- the server's view ---------------------------------------------------

    function setError(place, key) {
      st.errors = {};
      if (key) st.errors[place] = key;
    }

    function drawErrors() {
      ["config", "play", "result"].forEach(function (place) {
        var key = st.errors[place];
        var node = $("sz-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    /** `askedAt` is when the request left, which is what the view's "in how long" counts from. */
    function take(match, askedAt) {
      var previous = st.match;
      // An answer that left the server before the round now on screen existed.
      if (previous && match && previous.id === match.id && previous.round && match.round && match.round.number < previous.round.number) return;
      if ((previous ? previous.id : null) !== (match ? match.id : null)) {
        st.errors = {};
        if (match) st.config = false;
      }
      st.match = match && match.status !== "CANCELLED" ? match : null;
      readClock(askedAt);
      readBoard();
    }

    /** The server says how long is left. Counted from when we asked, an estimate can only be early, so the latest one is kept. */
    function readClock(askedAt) {
      var round = st.match && st.match.round;
      if (!round || round.over) {
        st.clock = null;
        return stopTicker();
      }
      var key = st.match.id + ":" + round.number;
      var start = askedAt + round.startsInMs;
      var end = askedAt + round.endsInMs;
      if (!st.clock || st.clock.key !== key) st.clock = { key: key, start: start, end: end, rang: false };
      else {
        st.clock.start = Math.max(st.clock.start, start);
        st.clock.end = Math.max(st.clock.end, end);
      }
      if (!ticker) ticker = root.setInterval(tick, TICK_MS);
    }

    function stopTicker() {
      if (ticker) root.clearInterval(ticker);
      ticker = null;
    }

    function readBoard() {
      var match = st.match;
      var round = match && match.round;
      var key = round ? match.id + ":" + round.number : "";
      if (st.mine && st.mine.key !== key) {
        st.mine = null;
        st.selected = null;
      }
      var board = round && round.board;
      if (!board) return; // over, or watching
      // The server's moves must be the start of this phone's. If they are not (a reload), the server's are the ones that count.
      var same = st.mine && board.moves.length <= st.mine.moves.length && board.moves.every(function (move, i) {
        return st.mine.moves[i][0] === move[0] && st.mine.moves[i][1] === move[1];
      });
      if (!same) {
        st.mine = { key: key, cells: board.cells.slice(), incoming: board.incoming, taken: [0, 0, 0, 0, 0], moves: [], score: 0, sent: 0 };
        board.moves.forEach(function (move) {
          st.mine.score += applyMove(st.mine, move[0], move[1]);
          st.mine.moves.push([move[0], move[1]]);
        });
        st.selected = null;
      }
      st.mine.sent = Math.max(st.mine.sent, board.moves.length);
    }

    /** countdown, play, timeup while a round is on; result once it is over; final once the match is. */
    function phase() {
      var match = st.match;
      if (!match) return null;
      if (match.status === "FINISHED") return "final";
      if (match.round.over) return "result";
      var now = root.Date.now();
      return now < st.clock.start ? "countdown" : now < st.clock.end ? "play" : "timeup";
    }

    function finishedMine() {
      var round = st.match && st.match.round;
      return !!st.mine && !!round && (st.mine.moves.length >= round.movesAllowed || !hasPair(st.mine.cells));
    }

    // ---- sending my moves -----------------------------------------------------

    function retry(ms) {
      if (retryTimer) return;
      retryTimer = root.setTimeout(function () {
        retryTimer = null;
        flush();
      }, ms);
    }

    function flush() {
      var match = st.match;
      var mine = st.mine;
      if (!st.token || st.sending || !match || !mine || !match.round || match.round.over || mine.moves.length <= mine.sent) return;
      var token = st.token;
      var key = mine.key;
      var askedAt = root.Date.now();
      var moves = mine.moves.slice();
      st.sending = true;
      api
        .request("POST", "/api/party/sumazo/play", { token: token, body: { matchId: match.id, round: match.round.number, moves: moves } })
        .then(function (result) {
          if (token !== st.token) return;
          st.sending = false;
          if (result.status === 401) return api.seatLost(token);
          if (result.status === 200) {
            if (st.errors.play === "err.network") setError(null);
            take(result.json.match, askedAt);
            render();
            // Never straight back to the server if it did not take what was sent.
            if (st.mine && st.mine.key === key && st.mine.sent < moves.length) return retry(RETRY_MS);
            return flush(); // whatever was played while this one travelled
          }
          var code = result.status === 0 ? "network" : result.json && result.json.error;
          if (code === "network" || code === "MATCH_CHANGED" || code === "ROUND_NOT_STARTED" || code === "UNEXPECTED") {
            if (code !== "ROUND_NOT_STARTED") setError("play", "err." + code);
            render();
            if (st.mine && st.mine.key === key) retry(code === "ROUND_NOT_STARTED" ? 500 : RETRY_MS);
            return undefined;
          }
          if (code === "INVALID_MOVE" || code === "MOVES_OUT_OF_SYNC") st.mine = null; // the next read brings the server's board back
          setError("play", STRINGS.es["err." + code] ? "err." + code : "err.UNEXPECTED");
          render();
          return api.refresh();
        });
    }

    // ---- the host's commands --------------------------------------------------

    /** name null: deal a new match. */
    function command(name, body, place, then) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var path = "/api/party/sumazo";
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
      var askedAt = root.Date.now();
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate();
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          take(result.json.match, askedAt);
          if (then) then();
          render();
          return api.refresh();
        }
        var code = result.status === 0 ? "network" : result.json && result.json.error;
        setError(place, STRINGS.es["err." + code] ? "err." + code : "err.UNEXPECTED");
        render();
        if (result.status !== 0) return api.refresh();
      });
    }

    function confirm(key, vars, onYes) {
      api.confirm({
        title: key + ".title",
        body: key + ".body",
        ok: key + ".ok",
        vars: vars,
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
      var ours = room.match && room.match.game === "SUMAZO";
      if (!ours || (room.match.status !== "PLAYING" && room.match.status !== "FINISHED")) {
        if (!st.busy) take(null, 0);
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      var askedAt = root.Date.now();
      return api.request("GET", "/api/party/sumazo", { token: token }).then(function (result) {
        if (token !== st.token || generation !== st.generation) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status !== 200) return;
        take(result.json.match, askedAt);
        render();
        flush(); // anything a moment without connection left behind
      });
    }

    // ---- preparing a match ----------------------------------------------------

    function chosenPlayers() {
      return st.room.members.filter(function (m) { return !st.excluded[m.id]; });
    }

    function drawConfig() {
      var members = st.room.members;
      var chosen = chosenPlayers().length;
      redraw("sz-players", members.map(function (m) { return [m.id, m.displayName]; }), function (box) {
        members.forEach(function (member) {
          var row = el("label", "sz-check");
          var input = doc.createElement("input");
          input.type = "checkbox";
          input.value = member.id;
          input.checked = !st.excluded[member.id];
          input.addEventListener("change", function () {
            if (input.checked) delete st.excluded[member.id];
            else st.excluded[member.id] = true;
            render();
          });
          row.appendChild(input);
          row.appendChild(el("span", "", member.displayName));
          box.appendChild(row);
        });
      });
      var problem = chosen < MIN_PLAYERS ? "config.few" : chosen > MAX_PLAYERS ? "config.many" : null;
      text("sz-config-hint", problem ? t(problem) : t("config.hint", { n: chosen }));
      $("sz-start").disabled = !!problem || st.busy;
    }

    function deal() {
      command(null, { playerIds: chosenPlayers().map(function (m) { return m.id; }) }, "config", function () { st.config = false; });
    }

    // ---- the board -------------------------------------------------------------

    function tap(index) {
      if (phase() !== "play" || !st.mine || finishedMine()) return;
      var cells = st.mine.cells;
      var from = st.selected;
      if (from === index) st.selected = null;
      else if (from !== null && isAdjacent(from, index) && cells[from] === cells[index]) {
        st.mine.score += applyMove(st.mine, from, index);
        st.mine.moves.push([from, index]);
        st.selected = null;
        drawPlay();
        // The new number sits where the sum was made, or one square down if the empty square was right under it.
        pop(from === index + SIZE ? from : index);
        return flush();
      } else st.selected = index;
      drawPlay();
    }

    function pop(index) {
      var node = $("sz-board").children[index];
      node.classList.remove("sz-cell--pop");
      void node.offsetWidth; // restarts the animation when the same square is used twice in a row
      node.classList.add("sz-cell--pop");
    }

    function buildBoard() {
      var board = $("sz-board");
      board.textContent = "";
      Array.apply(null, { length: CELLS }).forEach(function (unused, index) {
        // `tile` is the site shell's opt-out for game pieces: without it siteShell.css shrinks every button to its own 14 px pill.
        var node = el("button", "tile sz-cell");
        node.type = "button";
        node.addEventListener("click", function () { tap(index); });
        board.appendChild(node);
      });
    }

    function drawCells(now) {
      var mine = st.mine;
      var covered = now === "countdown";
      var live = now === "play" && !finishedMine();
      var from = st.selected;
      var nodes = $("sz-board").children;
      for (var i = 0; i < CELLS; i++) {
        var node = nodes[i];
        var value = mine.cells[i];
        var near = from !== null && from !== i && isAdjacent(from, i) && mine.cells[from] === value;
        var shade = covered ? "0" : value > 128 ? "big" : String(value);
        var cls = "tile sz-cell sz-v" + shade + (from === i ? " sz-cell--on" : "") + (near ? " sz-cell--near" : "") +
          (!covered && value > 999 ? " sz-cell--long" : "");
        if (node.getAttribute("data-cls") !== cls) {
          node.setAttribute("data-cls", cls);
          node.className = cls;
        }
        var words = covered ? "" : String(value);
        if (node.textContent !== words) node.textContent = words;
        node.disabled = !live;
        node.setAttribute("aria-pressed", String(from === i));
        node.setAttribute("aria-label", covered ? t("cell.hidden") : t("cell.label", { n: value, row: Math.floor(i / SIZE) + 1, col: (i % SIZE) + 1 }));
      }
    }

    function clockText(ms) {
      var seconds = Math.max(0, Math.ceil(ms / 1000));
      return Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
    }

    function drawClock(now) {
      if (!st.clock) return;
      var at = root.Date.now();
      text("sz-time", clockText(now === "countdown" ? st.clock.end - st.clock.start : st.clock.end - at));
      text("sz-count", now === "countdown" ? String(Math.max(1, Math.ceil((st.clock.start - at) / 1000))) : "");
      show("sz-count", now === "countdown");
    }

    function drawPlay() {
      var match = st.match;
      if (!match || !match.round || match.round.over) return;
      var round = match.round;
      var now = phase();
      st.phase = now;
      var mine = st.mine;
      text("sz-progress", t("play.round", { n: round.number, total: match.rounds }));
      show("sz-score-box", !!mine);
      show("sz-moves-box", !!mine);
      show("sz-boardwrap", !!mine);
      var say = !match.you.playing ? "say.watching"
        : now === "countdown" ? "say.countdown"
        : now === "timeup" ? "say.timeup"
        : !mine ? null
        : mine.moves.length >= round.movesAllowed ? "say.moves"
        : !hasPair(mine.cells) ? "say.stuck"
        : "say.play";
      text("sz-say", say ? t(say) : "");
      if (mine) {
        text("sz-score", String(mine.score));
        text("sz-moves", mine.moves.length + "/" + round.movesAllowed);
        drawCells(now);
      }
      drawClock(now);
    }

    function tick() {
      if (!st.clock || !st.match || !st.match.round) return stopTicker();
      var now = phase();
      if (now === "timeup" && !st.clock.rang) {
        st.clock.rang = true;
        st.selected = null;
        if (st.mine && root.navigator.vibrate) root.navigator.vibrate(300);
        drawPlay();
        flush();
        // The table exists once the server's grace has passed.
        refreshTimer = root.setTimeout(function () { api.refresh(); }, GRACE_MS + 300);
        return;
      }
      if (now === st.phase) drawClock(now);
      else drawPlay();
    }

    // ---- the tables -------------------------------------------------------------

    /** Best first; people level on points share a place. */
    function standings(list, players) {
      var sorted = players.slice().sort(function (a, b) { return b.total - a.total; });
      sorted.forEach(function (player) {
        var place = 1 + sorted.filter(function (other) { return other.total > player.total; }).length;
        var item = el("li");
        item.appendChild(el("span", "sz-rank", place + "."));
        item.appendChild(el("span", "sala-member-name", player.displayName));
        item.appendChild(el("span", "sz-add", player.roundScore === null ? "" : "+" + player.roundScore));
        item.appendChild(el("span", "sz-total", String(player.total)));
        list.appendChild(item);
      });
    }

    function drawResult(match) {
      var round = match.round;
      var last = round.number >= match.rounds;
      text("sz-result-title", t("result.title", { n: round.number }));
      redraw("sz-result-list", [match.id, round.number, match.players], function (list) { standings(list, match.players); });
      text("sz-next", t(last ? "result.final" : "result.next"));
      show("sz-next", hosting());
      show("sz-end", hosting() && !last);
      text("sz-result-wait", t(last ? "result.waitFinal" : "result.wait"));
      show("sz-result-wait", !hosting());
      $("sz-next").disabled = st.busy;
      $("sz-end").disabled = st.busy;
    }

    function drawFinal(match) {
      var names = match.winnerIds.map(playerName).join(", ");
      text("sz-winner", match.tie ? t("final.tie") : t(match.winnerIds.length === 1 ? "final.winner" : "final.winners", { names: names }));
      text("sz-reason", t("final." + match.endReason, { n: match.rounds }));
      redraw("sz-final-list", [match.id, match.players], function (list) { standings(list, match.players); });
      show("sz-again", hosting());
      show("sz-final-wait", !hosting());
    }

    function drawSeats(match) {
      var done = match.round.doneIds;
      text("sz-seats-title", t("seats.title", { n: match.players.length }));
      redraw("sz-seats", [match.id, match.players.map(function (p) { return [p.id, p.displayName]; }), done], function (list) {
        match.players.forEach(function (player) {
          var item = el("li");
          var row = el("div", "sala-member-row");
          row.appendChild(el("span", "sala-member-name", player.displayName));
          if (done.indexOf(player.id) !== -1) row.appendChild(el("span", "sz-done", "✓ " + t("seats.done")));
          item.appendChild(row);
          list.appendChild(item);
        });
      });
    }

    // Each step of a match is brought to the top of the screen once: a phone that was reading further down is taken back to it.
    function bringUp(key, id) {
      if (st.broughtUp === key) return;
      st.broughtUp = key;
      var card = $(id);
      if (card.scrollIntoView) card.scrollIntoView({ block: "start" });
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && st.room.match.game !== "SUMAZO" ? st.room.match.status : null;
      show("sumazo", other !== "SETUP" && other !== "PLAYING");
      if (!hosting()) st.config = false;
      var finished = !!match && match.status === "FINISHED";
      var round = match && !finished ? match.round : null;

      show("sz-idle", !match && !st.config);
      show("sz-prepare", hosting());
      show("sz-config", st.config);
      if (st.config) drawConfig();
      show("sz-match", !!match && !(finished && st.config));
      if (match) {
        show("sz-final", finished);
        show("sz-play", !!round && !round.over);
        show("sz-result", !!round && round.over);
        show("sz-seats-card", !!round && !round.over);
        show("sz-cancel-match", !finished && hosting());
        if (finished) drawFinal(match);
        else if (round.over) {
          drawResult(match);
          bringUp(match.id + ":result:" + round.number, "sz-result");
        } else {
          drawPlay();
          drawSeats(match);
          bringUp(match.id + ":play:" + round.number, "sz-play");
        }
      }
      drawErrors();
    }

    function reset() {
      stopTicker();
      root.clearTimeout(retryTimer);
      root.clearTimeout(refreshTimer);
      retryTimer = refreshTimer = null;
      st = blank();
      ["sz-players", "sz-seats", "sz-result-list", "sz-final-list"].forEach(function (id) {
        $(id).textContent = "";
        $(id).removeAttribute("data-drawn");
      });
      buildBoard();
      $("sumazo").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    function openConfig() {
      st.config = true;
      st.errors = {};
      $("sz-players").removeAttribute("data-drawn");
      render();
    }

    buildBoard();
    $("sz-prepare").addEventListener("click", openConfig);
    $("sz-again").addEventListener("click", openConfig);
    $("sz-config-close").addEventListener("click", function () {
      st.config = false;
      st.errors = {};
      render();
    });
    $("sz-config").addEventListener("submit", function (event) {
      event.preventDefault();
      deal();
    });
    $("sz-next").addEventListener("click", function () {
      if (!st.match || !st.match.round) return;
      command("next", { round: st.match.round.number }, "result");
    });
    $("sz-end").addEventListener("click", function () {
      var match = st.match;
      if (!match || !match.round) return;
      var number = match.round.number;
      confirm("confirm.end", { n: match.rounds - number }, function () { command("end", { round: number }, "result"); });
    });
    $("sz-cancel-match").addEventListener("click", function () {
      confirm("confirm.cancel", {}, function () { command("cancel", {}, st.match && st.match.round && st.match.round.over ? "result" : "play"); });
    });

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

  root.UrbanoSumazo = { create: create, strings: STRINGS };
})(window);
