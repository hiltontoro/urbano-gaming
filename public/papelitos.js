// URBANO Papelitos — the game's screens: settings, slips, teams, turns, score and result (rules in Product/Papelitos_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoPapelitos.create). Every rule is the
// server's: these screens show what the server's match view says and send commands that name the match.
//
// A person's slips are secret (VI-2): they are shown only on their own phone, only while they write or when they ask to see them.
// What is typed but not yet saved stays in this tab (sessionStorage), so a reload does not lose it; it is dropped once saved or once
// the match is gone. Polling never rebuilds a field somebody is typing in (LG-3). Everything typed by a person reaches the page through
// textContent or a field's value, never as markup (LG-2).
//
// During a turn the slip is on the screen of whoever may see it (VI-3) and leaves the page when the turn does. The server owns the timer:
// the phone only counts down what the server said was left, and a command always names the turn or the slip it was pressed on.
(function (root) {
  "use strict";

  var JOINED_KEY = "urbano.papelitos.joined";
  var DRAFT_KEY = "urbano.papelitos.draft";
  var MIN_PLAYERS = 4;
  var MIN_TEAM_SIZE = 2;
  var DEFAULTS = { slipsPerPlayer: 5, turnSeconds: 60, capacity: 20 };
  var TURN_CHOICES = [30, 45, 60, 75, 90, 105, 120];
  var GRACE_MS = 2000; // RT-8: a Guessed press this soon after the end can still count; the server decides
  var GHOST_TAP_MS = 400; // a slip or a summary that has just appeared ignores the second tap meant for what was there before
  var PLAY_BUTTONS = ["pp-turn-start", "pp-guessed", "pp-foul", "pp-late", "pp-undo", "pp-done", "pp-host-skip", "pp-host-close"];

  var STRINGS = {
    es: {
      name: "URBANO Papelitos",
      cancel: "Cancelar",
      "mode.DESCRIBE": "Describir",
      "mode.MIME": "Mímica",
      "mode.ONE_WORD": "Una palabra",
      "rule.DESCRIBE": "Explicá sin decir ninguna parte de lo escrito y sin traducirlo.",
      "rule.MIME": "Solo gestos. Sin sonidos.",
      "rule.ONE_WORD": "Una sola palabra. Sin actuar.",
      "play.round": "Ronda {n} de 3 · {mode}",
      "play.jar": "Quedan {n} papelitos en esta ronda",
      "play.jarOne": "Queda 1 papelito en esta ronda",
      "play.yourTurn": "Te toca ({team})",
      "play.turnOf": "Le toca a {name} ({team})",
      "play.waiting": "Esperando que {name} empiece.",
      "play.start": "Empezar mi turno",
      "play.startHint": "El tiempo corre desde que tocás. Solo vos vas a ver el papelito.",
      "play.guessed": "¡Adivinado!",
      "play.foul": "Falta",
      "play.undo": "Deshacer el último adivinado",
      "play.guess": "Adivinen en voz alta.",
      "play.watch": "Atentos: si hay una falta, avisen.",
      "play.referee": "Estás arbitrando: tocá «Falta» si la hay.",
      "play.timeUp": "¡Tiempo!",
      "play.late": "Lo adivinaron justo a tiempo",
      "play.skip": "Saltar a {name}",
      "end.TIME": "Se acabó el tiempo.",
      "end.JAR_EMPTY": "No quedan papelitos: terminó la ronda.",
      "end.FOUL": "Solo quedaban papelitos con falta en este turno.",
      "review.none": "No adivinaron ninguno.",
      "review.one": "Adivinaron 1:",
      "review.many": "Adivinaron {n}:",
      "review.done": "Listo, que siga",
      "review.finish": "Ver el resultado",
      "review.waiting": "{name} está revisando su turno.",
      "review.close": "Cerrar el turno de {name}",
      "score.title": "Puntos",
      "score.team": "Equipo",
      "score.round": "Ronda {n}",
      "score.total": "Total",
      "final.win": "¡Ganó {team}!",
      "final.tie": "¡Empate!",
      "final.again": "Jugar otra partida",
      "final.wait": "Esperando que preparen otra partida.",
      "confirm.skip.title": "¿Saltar a {name}?",
      "confirm.skip.body": "El turno pasa a la siguiente persona de su equipo.",
      "confirm.skip.ok": "Saltar",
      "confirm.close.title": "¿Cerrar el turno de {name}?",
      "confirm.close.body": "Ya no va a poder deshacer. Hacelo solo si no puede cerrarlo.",
      "confirm.close.ok": "Cerrar turno",
      "err.STALE_TURN": "Ese turno ya pasó.",
      "err.STALE_SLIP": "Ese papelito ya cambió.",
      "err.WRONG_PHASE": "Ya no se puede: el turno cambió o se acabó el tiempo.",
      "err.NOT_YOUR_TURN": "No es tu turno.",
      "err.NOTHING_TO_UNDO": "No hay nada que deshacer.",
      "err.CANNOT_SKIP": "El turno ya empezó: no se puede saltar.",
      "err.NOT_PLAYING": "La partida ya terminó.",
      "idle.lead": "Describir, actuar y decir una sola palabra. Se juega en persona y en equipos, de 4 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "idle.wait": "Esperando que preparen la partida.",
      "config.new": "Preparar partida",
      "config.edit": "Cambiar ajustes",
      "config.change": "Cambiar ajustes",
      "config.role": "¿Vas a jugar?",
      "config.play": "Sí, juego",
      "config.referee": "No, solo arbitro",
      "config.slips": "Papelitos por persona",
      "config.seconds": "Segundos por turno",
      "config.capacity": "Máximo de jugadores",
      "config.topic": "Tema (opcional)",
      "config.create": "Crear partida",
      "config.save": "Guardar ajustes",
      "summary.topic": "Tema: {topic}",
      "summary.rules": "Papelitos por persona: {slips} · Turnos de {seconds} segundos",
      "mine.out": "No estás jugando esta partida.",
      "mine.referee": "Vas a arbitrar: no escribís papelitos ni estás en un equipo.",
      "mine.full": "La partida está llena.",
      "mine.join": "Quiero jugar",
      "mine.leave": "No voy a jugar",
      "slips.title": "Tus papelitos",
      "slips.hint": "Nadie más los puede ver. Una palabra, una frase o una idea en cada uno.",
      "slips.field": "Papelito {n}",
      "slips.save": "Guardar mis papelitos",
      "slips.done": "✓ Tus papelitos están listos.",
      "slips.edit": "Ver o cambiar",
      "players.title": "Jugadores ({n} de {capacity})",
      "players.ready": "Listo",
      "players.writing": "Escribiendo",
      "players.you": "Vos",
      "players.referee": "{name} arbitra y no juega.",
      "players.options": "Opciones de {name} en la partida",
      "players.remove": "Sacar de la partida",
      "teams.title": "Equipos",
      "teams.none": "Todavía no hay equipos. Si cambia quién juega, hay que armarlos de nuevo.",
      "teams.few": "Para armar equipos se necesitan al menos 4 jugadores.",
      "teams.count": "Cantidad de equipos",
      "teams.random": "Sortear equipos",
      "teams.manual": "Armar a mano",
      "teams.name": "Equipo {n}",
      "manual.hint": "Tocá un equipo y después los nombres, en el orden en que van a jugar. Tocá un nombre dentro de un equipo para sacarlo.",
      "manual.teamName": "Nombre del equipo {n} (opcional)",
      "manual.namePlaceholder": "Nombre (opcional)",
      "manual.pool": "Sin equipo",
      "manual.save": "Guardar equipos",
      "manual.unassigned": "Falta ubicar a {n}.",
      "manual.small": "Cada equipo necesita al menos 2 personas.",
      "start.players": "Faltan jugadores: hay {n} y se necesitan al menos 4.",
      "start.slips": "Falta que escriban: {names}.",
      "start.teams": "Faltan los equipos.",
      "start.ready": "Todo listo: {players} jugadores en {teams} equipos.",
      "start.wait": "La partida empieza cuando esté todo listo.",
      "start.button": "Empezar partida",
      "match.cancel": "Cancelar partida",
      "confirm.start.title": "¿Empezar la partida?",
      "confirm.start.body": "Los equipos quedan fijos y ya no puede entrar nadie más.",
      "confirm.start.ok": "Empezar",
      "confirm.cancel.title": "¿Cancelar la partida?",
      "confirm.cancel.body": "Se borran los papelitos y los equipos. La sala sigue abierta.",
      "confirm.cancel.ok": "Cancelar partida",
      "confirm.remove.title": "¿Sacar a {name} de la partida?",
      "confirm.remove.body": "Sigue en la sala. Si ya escribió sus papelitos, se borran.",
      "confirm.remove.ok": "Sacar",
      "confirm.leave.title": "¿No vas a jugar?",
      "confirm.leave.body": "Se borran tus papelitos. Seguís en la sala.",
      "confirm.leave.ok": "No voy a jugar",
      "confirm.slips.title": "¿Cambiar la cantidad de papelitos?",
      "confirm.slips.body": "Se borran los papelitos ya escritos y cada quien los escribe de nuevo.",
      "confirm.slips.ok": "Cambiar",
      "err.empty": "Completá todos los papelitos.",
      "err.DUPLICATE_OWN_SLIP": "Escribiste el mismo papelito dos veces.",
      "err.INVALID_SLIP": "Revisá los papelitos: cada uno puede tener hasta 80 caracteres.",
      "err.WRONG_SLIP_COUNT": "Cambió la cantidad de papelitos. Revisalos y guardá de nuevo.",
      "err.INVALID_CONFIG": "Revisá los ajustes.",
      "err.MATCH_FULL": "La partida está llena.",
      "err.INVALID_TEAMS": "Revisá los equipos: al menos 2, con 2 o más personas cada uno.",
      "err.NAME_NOT_ALLOWED": "Ese nombre de equipo no está permitido. Elegí otro.",
      "err.NOT_ENOUGH_PLAYERS": "Faltan jugadores.",
      "err.SLIPS_MISSING": "Todavía falta que alguien escriba sus papelitos.",
      "err.TEAMS_NOT_SET": "Faltan los equipos.",
      "err.NOT_HOST": "Solo quien maneja la sala puede hacer eso.",
      "err.NOT_IN_SETUP": "La partida ya empezó.",
      "err.NOT_A_PLAYER": "Esa persona ya no está en la partida.",
      "err.MATCH_ACTIVE": "Ya hay una partida en la sala.",
      "err.MATCH_NOT_FOUND": "Esa partida ya no está.",
      "err.MATCH_CHANGED": "Algo cambió al mismo tiempo. Probá de nuevo.",
      "err.network": "Sin conexión. Probá de nuevo.",
      "err.UNEXPECTED": "Algo salió mal. Probá de nuevo."
    },
    en: {
      name: "URBANO Papelitos",
      cancel: "Cancel",
      "mode.DESCRIBE": "Describe",
      "mode.MIME": "Mime",
      "mode.ONE_WORD": "One word",
      "rule.DESCRIBE": "Explain it without saying any part of what is written, and without translating it.",
      "rule.MIME": "Gestures only. No sounds.",
      "rule.ONE_WORD": "One single word. No acting.",
      "play.round": "Round {n} of 3 · {mode}",
      "play.jar": "{n} slips left in this round",
      "play.jarOne": "1 slip left in this round",
      "play.yourTurn": "Your turn ({team})",
      "play.turnOf": "{name}'s turn ({team})",
      "play.waiting": "Waiting for {name} to start.",
      "play.start": "Start my turn",
      "play.startHint": "The time runs from your tap. Only you will see the slip.",
      "play.guessed": "Guessed!",
      "play.foul": "Foul",
      "play.undo": "Undo the last guess",
      "play.guess": "Guess out loud.",
      "play.watch": "Watch out: call it if there is a foul.",
      "play.referee": "You are refereeing: tap “Foul” if there is one.",
      "play.timeUp": "Time's up!",
      "play.late": "They got it just in time",
      "play.skip": "Skip {name}",
      "end.TIME": "Time ran out.",
      "end.JAR_EMPTY": "No slips left: the round is over.",
      "end.FOUL": "Only slips fouled in this turn were left.",
      "review.none": "None guessed.",
      "review.one": "1 guessed:",
      "review.many": "{n} guessed:",
      "review.done": "Done, next turn",
      "review.finish": "See the result",
      "review.waiting": "{name} is checking the turn.",
      "review.close": "Close {name}'s turn",
      "score.title": "Score",
      "score.team": "Team",
      "score.round": "Round {n}",
      "score.total": "Total",
      "final.win": "{team} wins!",
      "final.tie": "It's a tie!",
      "final.again": "Play another game",
      "final.wait": "Waiting for another game to be set up.",
      "confirm.skip.title": "Skip {name}?",
      "confirm.skip.body": "The turn passes to the next person on their team.",
      "confirm.skip.ok": "Skip",
      "confirm.close.title": "Close {name}'s turn?",
      "confirm.close.body": "They will not be able to undo. Do it only if they cannot close it.",
      "confirm.close.ok": "Close turn",
      "err.STALE_TURN": "That turn is over.",
      "err.STALE_SLIP": "That slip has already changed.",
      "err.WRONG_PHASE": "Too late: the turn changed or the time ran out.",
      "err.NOT_YOUR_TURN": "It is not your turn.",
      "err.NOTHING_TO_UNDO": "There is nothing to undo.",
      "err.CANNOT_SKIP": "The turn has started: it cannot be skipped.",
      "err.NOT_PLAYING": "The game is already over.",
      "idle.lead": "Describe, act it out and say a single word. Played in person, in teams, by 4 to 20 people.",
      "idle.prepare": "Set up a game",
      "idle.wait": "Waiting for the game to be set up.",
      "config.new": "Set up a game",
      "config.edit": "Change settings",
      "config.change": "Change settings",
      "config.role": "Are you playing?",
      "config.play": "Yes, I play",
      "config.referee": "No, I only referee",
      "config.slips": "Slips per person",
      "config.seconds": "Seconds per turn",
      "config.capacity": "Maximum players",
      "config.topic": "Topic (optional)",
      "config.create": "Create game",
      "config.save": "Save settings",
      "summary.topic": "Topic: {topic}",
      "summary.rules": "Slips per person: {slips} · {seconds}-second turns",
      "mine.out": "You are not playing this game.",
      "mine.referee": "You will referee: you write no slips and are on no team.",
      "mine.full": "The game is full.",
      "mine.join": "I want to play",
      "mine.leave": "I am not playing",
      "slips.title": "Your slips",
      "slips.hint": "Nobody else can see them. One word, phrase or idea on each.",
      "slips.field": "Slip {n}",
      "slips.save": "Save my slips",
      "slips.done": "✓ Your slips are ready.",
      "slips.edit": "See or change",
      "players.title": "Players ({n} of {capacity})",
      "players.ready": "Ready",
      "players.writing": "Writing",
      "players.you": "You",
      "players.referee": "{name} referees and does not play.",
      "players.options": "Game options for {name}",
      "players.remove": "Take out of the game",
      "teams.title": "Teams",
      "teams.none": "No teams yet. If the players change, the teams have to be made again.",
      "teams.few": "Teams need at least 4 players.",
      "teams.count": "Number of teams",
      "teams.random": "Draw teams",
      "teams.manual": "Make them by hand",
      "teams.name": "Team {n}",
      "manual.hint": "Tap a team and then the names, in the order they will play. Tap a name inside a team to take it out.",
      "manual.teamName": "Name of team {n} (optional)",
      "manual.namePlaceholder": "Name (optional)",
      "manual.pool": "No team",
      "manual.save": "Save teams",
      "manual.unassigned": "Still to place: {n}.",
      "manual.small": "Every team needs at least 2 people.",
      "start.players": "More players needed: there are {n} and the minimum is 4.",
      "start.slips": "Still writing: {names}.",
      "start.teams": "Teams are missing.",
      "start.ready": "All set: {players} players in {teams} teams.",
      "start.wait": "The game starts once everything is ready.",
      "start.button": "Start the game",
      "match.cancel": "Cancel the game",
      "confirm.start.title": "Start the game?",
      "confirm.start.body": "Teams are locked and nobody else can come in.",
      "confirm.start.ok": "Start",
      "confirm.cancel.title": "Cancel the game?",
      "confirm.cancel.body": "Slips and teams are erased. The room stays open.",
      "confirm.cancel.ok": "Cancel the game",
      "confirm.remove.title": "Take {name} out of the game?",
      "confirm.remove.body": "They stay in the room. If they already wrote their slips, those are erased.",
      "confirm.remove.ok": "Take out",
      "confirm.leave.title": "Not playing?",
      "confirm.leave.body": "Your slips are erased. You stay in the room.",
      "confirm.leave.ok": "I am not playing",
      "confirm.slips.title": "Change the number of slips?",
      "confirm.slips.body": "Slips already written are erased and everyone writes them again.",
      "confirm.slips.ok": "Change",
      "err.empty": "Fill in every slip.",
      "err.DUPLICATE_OWN_SLIP": "You wrote the same slip twice.",
      "err.INVALID_SLIP": "Check your slips: each can have up to 80 characters.",
      "err.WRONG_SLIP_COUNT": "The number of slips changed. Check them and save again.",
      "err.INVALID_CONFIG": "Check the settings.",
      "err.MATCH_FULL": "The game is full.",
      "err.INVALID_TEAMS": "Check the teams: at least 2, with 2 or more people each.",
      "err.NAME_NOT_ALLOWED": "That team name is not allowed. Choose another one.",
      "err.NOT_ENOUGH_PLAYERS": "More players are needed.",
      "err.SLIPS_MISSING": "Someone still has to write their slips.",
      "err.TEAMS_NOT_SET": "Teams are missing.",
      "err.NOT_HOST": "Only the person running the room can do that.",
      "err.NOT_IN_SETUP": "The game has already started.",
      "err.NOT_A_PLAYER": "That person is no longer in the game.",
      "err.MATCH_ACTIVE": "There is already a game in the room.",
      "err.MATCH_NOT_FOUND": "That game is gone.",
      "err.MATCH_CHANGED": "Something changed at the same time. Try again.",
      "err.network": "No connection. Try again.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  /**
   * api: {
   *   lang()                 the chosen language
   *   request(method, path, { token, body })  resolves to { status, json }; status 0 means no connection
   *   confirm({ title, body, ok, vars, translate, onConfirm }) and closeDialog()
   *   invalidate()           an older room read must not undo what a command is about to change
   *   refresh()              read the room again now
   *   seatLost(token)
   * }
   */
  function create(api) {
    var doc = root.document;
    var st = blank();
    var seen = []; // what is remembered below, also kept here: a phone may refuse to store anything
    var wake = { wanted: false, lock: null };
    var audio = null;
    var ticker = null;

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every command, so a read that left before it cannot undo it
        busy: false,
        walkedIn: null, // the match this page has already tried to enter by itself
        config: null, // "new" or "edit" while the settings form is open
        editingSlips: false,
        manual: null,
        openPlayer: null,
        errors: {},
        clock: null, // when the running turn ends, counted from what the server said was left
        slip: null, // the slip this phone is showing, and since when
        summary: null, // the end-of-turn summary on screen, and since when
        bringUp: false // a new turn of one's own scrolls itself into sight
      };
    }

    // ---- words and DOM -----------------------------------------------------

    function t(key, vars) {
      var table = STRINGS[api.lang()] || STRINGS.es;
      var text = table[key] === undefined ? STRINGS.es[key] : table[key];
      return text.replace(/\{(\w+)\}/g, function (whole, name) {
        return vars && vars[name] !== undefined ? String(vars[name]) : whole;
      });
    }

    function $(id) {
      return doc.getElementById(id);
    }

    function el(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function button(className, text, key, onClick) {
      var node = el("button", className, text);
      node.type = "button";
      node.setAttribute("data-focus", key);
      node.addEventListener("click", onClick);
      return node;
    }

    function show(id, visible) {
      $(id).hidden = !visible;
    }

    /** Rebuilds a list without losing the keyboard's place in it. */
    function redraw(container, fill) {
      var active = doc.activeElement;
      var focused = active && container.contains(active) ? active.getAttribute("data-focus") : null;
      container.textContent = "";
      fill(container);
      if (focused) {
        var again = container.querySelector('[data-focus="' + focused + '"]');
        if (again) again.focus();
      }
    }

    /** Fills a list of choices only when it changes, so an open or chosen value is not reset by a poll. */
    function choices(select, values, labelFor, chosen) {
      var signature = values.join(",") + "|" + api.lang();
      if (select.getAttribute("data-choices") !== signature) {
        var previous = select.value;
        select.textContent = "";
        values.forEach(function (value) {
          var option = el("option", "", labelFor ? labelFor(value) : String(value));
          option.value = String(value);
          select.appendChild(option);
        });
        select.setAttribute("data-choices", signature);
        if (previous && values.indexOf(Number(previous)) !== -1) select.value = previous;
      }
      if (chosen !== undefined) select.value = String(chosen);
    }

    function range(from, to) {
      var out = [];
      for (var n = from; n <= to; n++) out.push(n);
      return out;
    }

    // ---- what this phone remembers -----------------------------------------

    function readJson(storage, key, fallback) {
      try {
        var raw = root[storage].getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (err) {
        return fallback;
      }
    }

    function writeJson(storage, key, value) {
      try {
        if (value === null) root[storage].removeItem(key);
        else root[storage].setItem(key, JSON.stringify(value));
      } catch (err) {
        // storage blocked: the screens still work
      }
    }

    /** Matches this phone has already played in or run: it never walks back into one by itself. */
    function known(matchId) {
      var list = readJson("localStorage", JOINED_KEY, []);
      return seen.indexOf(matchId) !== -1 || (Array.isArray(list) && list.indexOf(matchId) !== -1);
    }

    function remember(matchId) {
      if (known(matchId)) return;
      seen.push(matchId);
      var list = readJson("localStorage", JOINED_KEY, []);
      if (!Array.isArray(list)) list = [];
      list.push(matchId);
      writeJson("localStorage", JOINED_KEY, list.slice(-10));
    }

    function draftFor(matchId) {
      var draft = readJson("sessionStorage", DRAFT_KEY, null);
      return draft && draft.matchId === matchId && Array.isArray(draft.texts) ? draft.texts : null;
    }

    function dropDraft() {
      writeJson("sessionStorage", DRAFT_KEY, null);
    }

    // ---- errors ------------------------------------------------------------

    var ERROR_PLACES = ["config", "mine", "players", "teams", "start", "play"];

    function setError(place, key) {
      st.errors = {};
      if (place) st.errors[place] = key;
      drawErrors();
    }

    function drawErrors() {
      ERROR_PLACES.forEach(function (place) {
        var key = st.errors[place];
        var node = $("pp-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    // ---- the server --------------------------------------------------------

    /** A cancelled match has nothing to show; a finished one keeps its final screen (PR-8). */
    function shown(match) {
      return match && match.status !== "CANCELLED" ? match : null;
    }

    /** Called with every room read: brings the match up to date. */
    function sync(token, room) {
      if (st.token && (token !== st.token || !st.room || st.room.code !== room.code)) reset();
      st.token = token;
      st.room = room;
      var status = mine(room) ? room.match.status : null; // another game's match is not this file's business
      if (status !== "SETUP") {
        dropDraft(); // whatever was half typed belonged to a game that is gone, even one this page never saw
      }
      if (status !== "SETUP" && status !== "PLAYING" && status !== "FINISHED") {
        if (!st.busy) take(null);
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      var sentAt = Date.now();
      return api.request("GET", "/api/party/match", { token: token }).then(function (result) {
        if (token !== st.token || generation !== st.generation) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status !== 200) return; // the room read says whether there is a connection
        take(shown(result.json.match), sentAt);
        render();
        return autoJoin();
      });
    }

    function mine(room) {
      return !!room.match && room.match.game === "PAPELITOS";
    }

    function take(match, sentAt) {
      var previous = st.match;
      if ((previous ? previous.matchId : null) !== (match ? match.matchId : null)) {
        // Another match, or none: nothing half-done carries over. The form for a first match stays open while there is none.
        st.editingSlips = false;
        st.manual = null;
        st.openPlayer = null;
        st.errors = {};
        st.clock = null;
        st.slip = null;
        if (st.config === "edit" || match) st.config = null;
        clearSlipFields();
      } else if (match && previous.config.slipsPerPlayer !== match.config.slipsPerPlayer) {
        st.editingSlips = false;
      }
      st.match = match;
      if (match && (match.viewer.isPlayer || match.viewer.isHost)) remember(match.matchId);
      if (match && match.status !== "SETUP") {
        if (match.status !== "FINISHED" || st.config !== "new") st.config = null; // the next game may be being prepared
        st.manual = null;
        clearSlipFields();
        dropDraft();
      }
      var before = previous && previous.turn ? previous.turn.seq : null;
      var now = match && match.turn ? match.turn.seq : null;
      if (before !== now) delete st.errors.play; // what went wrong belonged to that turn
      readClock(match, sentAt);
      readSlip(match);
      if (before !== now && match && match.turn && match.turn.isMine && $("pp-play").scrollIntoView) st.bringUp = true;
    }

    /** The server says how long is left. Counted from when we asked, an estimate can only be early, so the latest one is kept. */
    function readClock(match, sentAt) {
      var turn = match && match.turn;
      if (!turn || turn.phase !== "RUNNING" || turn.msLeft === null) return;
      var key = match.matchId + ":" + turn.seq + ":" + turn.endsAt;
      var end = sentAt + turn.msLeft;
      if (!st.clock || st.clock.key !== key) st.clock = { key: key, seq: turn.seq, end: end, rang: false, closed: false };
      else if (end > st.clock.end) {
        st.clock.end = end;
        if (end > Date.now()) st.clock.rang = st.clock.closed = false; // there was time left after all
      }
    }

    function readSlip(match) {
      var turn = match && match.turn;
      var dealt = turn && turn.currentSlip;
      if (dealt) {
        if (!st.slip || st.slip.id !== dealt.id || st.slip.seq !== turn.seq) st.slip = { seq: turn.seq, id: dealt.id, text: dealt.text, at: Date.now() };
        return;
      }
      // When time runs out the last slip stays at hand while a press on it can still count (RT-8); otherwise it goes.
      if (!turn || !st.slip || st.slip.seq !== turn.seq || turn.endReason !== "TIME") st.slip = null;
    }

    /** Entering the room during setup means playing, unless the person has already said otherwise (MC-3). */
    function autoJoin() {
      var match = st.match;
      if (!match || match.status !== "SETUP" || st.busy || st.walkedIn === match.matchId) return;
      if (match.viewer.isPlayer || known(match.matchId)) return; // the host's phone always knows the match: see take()
      if (match.players.length >= match.config.capacity) return;
      st.walkedIn = match.matchId; // once: a refusal must not turn into a loop of requests
      return command("join", {}, "mine", null, function () {
        st.walkedIn = null; // nothing was decided: the next read tries again
      });
    }

    /**
     * One command at a time. `name` is the last part of the address (null creates a match); every command names its match.
     * `undecided` runs when the server never decided: no connection, or too many changes at once.
     */
    function command(name, body, place, after, undecided) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var creating = name === null;
      var path = creating ? "/api/party/match" : "/api/party/match/" + name;
      if (!creating) {
        if (!st.match) return Promise.resolve();
        body.matchId = st.match.matchId;
      }
      st.busy = true;
      st.generation += 1;
      api.invalidate();
      setError(null);
      drawBusy();
      var sentAt = Date.now();
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate(); // a room read that left while this was travelling is older than the answer
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          take(shown(result.json.match), sentAt);
          if (after) after();
          render();
          return api.refresh();
        }
        var code = result.status === 0 ? "network" : result.json && result.json.error;
        var again = result.status === 0 || code === "MATCH_CHANGED";
        if (again && undecided) undecided();
        setError(place, STRINGS.es["err." + code] ? "err." + code : "err.UNEXPECTED");
        render();
        if (!again) return api.refresh();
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

    // ---- settings ----------------------------------------------------------

    function openConfig(mode) {
      st.config = mode;
      setError(null);
      var match = mode === "edit" ? st.match : null;
      var last = mode === "new" && st.match && st.match.status === "FINISHED" ? st.match : null; // same group, same rules
      var current = match ? match.config : last ? last.config : DEFAULTS;
      var fewest = match ? Math.max(MIN_PLAYERS, match.players.length) : MIN_PLAYERS;
      var turns = TURN_CHOICES.indexOf(current.turnSeconds) === -1 ? TURN_CHOICES.concat(current.turnSeconds).sort(function (a, b) { return a - b; }) : TURN_CHOICES;
      choices($("pp-slips"), range(1, 10), null, current.slipsPerPlayer);
      choices($("pp-seconds"), turns, null, current.turnSeconds);
      choices($("pp-capacity"), range(fewest, 20), null, current.capacity);
      $("pp-topic").value = match && match.topic ? match.topic : "";
      $(last && last.viewer.isReferee ? "pp-role-referee" : "pp-role-play").checked = true;
      render();
      $("pp-slips").focus();
    }

    function saveConfig() {
      var config = {
        slipsPerPlayer: Number($("pp-slips").value),
        turnSeconds: Number($("pp-seconds").value),
        capacity: Number($("pp-capacity").value),
        topic: $("pp-topic").value.trim() || null
      };
      if (st.config === "new") {
        return command(null, { hostPlays: !$("pp-role-referee").checked, config: config }, "config", function () {
          st.config = null;
        });
      }
      if (!st.match) return;
      var save = function () {
        command("config", { config: config }, "config", function () {
          st.config = null;
        });
      };
      var written = st.match.players.some(function (p) { return p.slipsReady; });
      if (written && config.slipsPerPlayer !== st.match.config.slipsPerPlayer) return confirm("confirm.slips", {}, save);
      return save();
    }

    // ---- slips -------------------------------------------------------------

    function slipFields() {
      return Array.prototype.slice.call($("pp-slip-inputs").querySelectorAll("input"));
    }

    function clearSlipFields() {
      var box = $("pp-slip-inputs");
      box.textContent = "";
      box.removeAttribute("data-for");
    }

    /** Builds the fields once per match and slip count; after that a poll only renames them. */
    function drawSlipFields(match) {
      var box = $("pp-slip-inputs");
      var key = match.matchId + ":" + match.config.slipsPerPlayer;
      if (box.getAttribute("data-for") !== key) {
        var typed = box.getAttribute("data-for") ? slipFields().map(function (f) { return f.value; }) : draftFor(match.matchId) || match.mySlips || [];
        box.textContent = "";
        box.setAttribute("data-for", key);
        range(1, match.config.slipsPerPlayer).forEach(function (n) {
          var field = el("input", "pp-slip");
          field.maxLength = 80;
          field.autocomplete = "off";
          field.value = typed[n - 1] || "";
          field.addEventListener("input", function () {
            writeJson("sessionStorage", DRAFT_KEY, { matchId: match.matchId, texts: slipFields().map(function (f) { return f.value; }) });
          });
          box.appendChild(field);
        });
      }
      slipFields().forEach(function (field, index) {
        var label = t("slips.field", { n: index + 1 });
        field.placeholder = label;
        field.setAttribute("aria-label", label);
      });
    }

    function saveSlips() {
      var texts = slipFields().map(function (f) { return f.value.trim(); });
      if (texts.some(function (text) { return !text; })) return setError("mine", "err.empty");
      return command("slips", { slips: texts }, "mine", function () {
        st.editingSlips = false;
        clearSlipFields(); // once saved, the words leave the screen
        dropDraft();
      });
    }

    function editSlips() {
      if (!st.match) return;
      st.editingSlips = true;
      clearSlipFields();
      dropDraft();
      render();
      var first = slipFields()[0];
      if (first) first.focus();
    }

    function leaveMatch() {
      var go = function () {
        command("remove-player", {}, "mine", dropDraft);
      };
      var written = st.match && st.match.mySlips && st.match.mySlips.length > 0;
      if (written) return confirm("confirm.leave", {}, go);
      go();
    }

    // ---- teams -------------------------------------------------------------

    function maxTeams(match) {
      return Math.floor(match.players.length / MIN_TEAM_SIZE);
    }

    function teamName(team, index) {
      return team && team.name ? team.name : t("teams.name", { n: index + 1 });
    }

    function openManual() {
      var match = st.match;
      var from = match.teams.length ? match.teams : [{ memberIds: [] }, { memberIds: [] }];
      st.manual = {
        teams: from.map(function (team) { return team.memberIds.slice(); }),
        names: from.map(function (team) { return team.name || ""; }),
        selected: 0
      };
      $("pp-manual-teams").textContent = "";
      setError(null);
      render();
    }

    function resizeManual(count) {
      var manual = st.manual;
      while (manual.teams.length < count) {
        manual.teams.push([]);
        manual.names.push("");
      }
      manual.teams.length = count;
      manual.names.length = count;
      if (manual.selected >= count) manual.selected = 0;
    }

    /** People who left the match leave the draft; the number of teams stays possible. */
    function reconcileManual(match) {
      var present = {};
      match.players.forEach(function (p) { present[p.memberId] = true; });
      st.manual.teams = st.manual.teams.map(function (ids) {
        return ids.filter(function (id) { return present[id]; });
      });
      if (st.manual.teams.length > maxTeams(match)) resizeManual(maxTeams(match));
    }

    function unassigned(match) {
      var placed = {};
      st.manual.teams.forEach(function (ids) {
        ids.forEach(function (id) { placed[id] = true; });
      });
      return match.players.filter(function (p) { return !placed[p.memberId]; });
    }

    function drawManual(match) {
      var manual = st.manual;
      var names = {};
      match.players.forEach(function (p) { names[p.memberId] = p.displayName; });
      choices($("pp-manual-count"), range(2, maxTeams(match)), null, manual.teams.length);

      var box = $("pp-manual-teams");
      if (box.children.length !== manual.teams.length) {
        box.textContent = "";
        manual.teams.forEach(function (unused, index) {
          var block = el("div", "pp-block");
          block.appendChild(button("pp-pick", "", "pick:" + index, function () {
            manual.selected = index;
            render();
          }));
          var name = el("input", "pp-team-name");
          name.maxLength = 30;
          name.autocomplete = "off";
          name.addEventListener("input", function () {
            manual.names[index] = name.value;
          });
          block.appendChild(name);
          block.appendChild(el("div", "pp-chips"));
          box.appendChild(block);
        });
      }

      manual.teams.forEach(function (ids, index) {
        var block = box.children[index];
        var pick = block.querySelector(".pp-pick");
        pick.textContent = t("teams.name", { n: index + 1 }) + " (" + ids.length + ")";
        pick.setAttribute("aria-pressed", String(manual.selected === index));
        var name = block.querySelector(".pp-team-name");
        name.placeholder = t("manual.namePlaceholder"); // short: the team is named right above it
        name.setAttribute("aria-label", t("manual.teamName", { n: index + 1 }));
        if (doc.activeElement !== name && name.value !== manual.names[index]) name.value = manual.names[index];
        redraw(block.querySelector(".pp-chips"), function (chips) {
          ids.forEach(function (id, order) {
            chips.appendChild(button("pp-chip", order + 1 + ". " + names[id], "in:" + id, function () {
              manual.teams[index] = manual.teams[index].filter(function (other) { return other !== id; });
              render();
            }));
          });
        });
      });

      var pool = unassigned(match);
      redraw($("pp-manual-pool"), function (chips) {
        pool.forEach(function (player) {
          chips.appendChild(button("pp-chip", player.displayName, "pool:" + player.memberId, function () {
            manual.teams[manual.selected].push(player.memberId);
            render();
          }));
        });
      });

      var small = manual.teams.some(function (ids) { return ids.length < MIN_TEAM_SIZE; });
      $("pp-manual-missing").textContent = pool.length
        ? t("manual.unassigned", { n: pool.map(function (p) { return p.displayName; }).join(", ") })
        : small ? t("manual.small") : "";
      $("pp-manual-save").disabled = pool.length > 0 || small;
    }

    function saveManual() {
      var teams = st.manual.teams.map(function (ids, index) {
        return { name: st.manual.names[index].trim() || null, memberIds: ids };
      });
      return command("teams-manual", { teams: teams }, "teams", function () {
        st.manual = null;
      });
    }

    // ---- playing -----------------------------------------------------------

    function namesOf(match) {
      var names = {};
      match.players.forEach(function (p) { names[p.memberId] = p.displayName; });
      return names;
    }

    /** What the turn looks like on this phone right now: ready, running, over, grace (a last press can count) or review. */
    function stage(match) {
      var turn = match.turn;
      if (turn.phase === "READY") return "ready";
      var left = st.clock && st.clock.seq === turn.seq ? st.clock.end - Date.now() : null;
      var overdue = left !== null && left <= 0;
      var atHand = turn.isMine && st.slip && st.slip.seq === turn.seq && !st.slip.spent;
      if (atHand && overdue && left > -GRACE_MS && (turn.phase === "RUNNING" || turn.endReason === "TIME")) return "grace";
      if (turn.phase === "REVIEW") return "review";
      return overdue ? "over" : "running";
    }

    function drawTimer(match) {
      var turn = match.turn;
      var left = st.clock && st.clock.seq === turn.seq ? st.clock.end - Date.now() : turn.msLeft;
      var seconds = Math.max(0, Math.ceil(left / 1000));
      $("pp-timer").textContent = Math.floor(seconds / 60) + ":" + (seconds % 60 < 10 ? "0" : "") + (seconds % 60);
    }

    /** Counts down between reads. At zero it says so at once; once no press can count any more it asks the server. */
    function beat() {
      var match = st.match;
      var turn = match && match.status === "PLAYING" ? match.turn : null;
      if (!turn || !st.clock || st.clock.seq !== turn.seq) return watchClock();
      var left = st.clock.end - Date.now();
      if (left <= 0 && !st.clock.rang) {
        st.clock.rang = true;
        if (turn.isMine && left > -GRACE_MS) ring(); // not for a phone that was away when it happened
        return render();
      }
      if (left <= -GRACE_MS && !st.clock.closed) {
        st.clock.closed = true;
        render();
        return api.refresh();
      }
      if (left > 0 && turn.phase === "RUNNING") drawTimer(match);
    }

    function watchClock() {
      var match = st.match;
      var turn = match && match.status === "PLAYING" ? match.turn : null;
      var counting = !!turn && !!st.clock && st.clock.seq === turn.seq && !st.clock.closed && (turn.phase === "RUNNING" || turn.endReason === "TIME");
      if (counting && ticker === null) ticker = root.setInterval(beat, 200);
      if (!counting && ticker !== null) {
        root.clearInterval(ticker);
        ticker = null;
      }
    }

    // LG-4: the screen stays on while this phone is running a turn, where the browser allows it.
    function keepAwake(wanted) {
      if (wanted === wake.wanted) return;
      wake.wanted = wanted;
      if (wanted) takeLock();
      else if (wake.lock) {
        release(wake.lock);
        wake.lock = null;
      }
    }

    function release(lock) {
      Promise.resolve(lock.release()).catch(function () {});
    }

    function takeLock() {
      var screen = root.navigator.wakeLock;
      if (!screen) return;
      screen.request("screen").then(function (lock) {
        if (!wake.wanted || wake.lock) return release(lock);
        wake.lock = lock;
        if (lock.addEventListener) {
          lock.addEventListener("release", function () {
            if (wake.lock === lock) wake.lock = null; // the browser takes it back when the page is hidden
          });
        }
      }, function () {}); // refused (low battery): the game goes on
    }

    // Browsers only play sound once the person has touched the page: the presses of a turn unlock it (LG-4).
    function tone(delay, length, volume) {
      var at = audio.currentTime + delay;
      var wave = audio.createOscillator();
      var gain = audio.createGain();
      wave.type = "square";
      wave.frequency.value = 880;
      gain.gain.value = volume;
      wave.connect(gain);
      gain.connect(audio.destination);
      wave.start(at);
      wave.stop(at + length);
    }

    function unlockSound() {
      try {
        var Context = root.AudioContext || root.webkitAudioContext;
        if (!Context) return;
        if (!audio) audio = new Context();
        if (audio.state === "suspended") audio.resume();
        tone(0, 0.01, 0); // iPhones want something played inside the touch itself
      } catch (err) {
        audio = null; // no sound on this phone: the screen still says it
      }
    }

    function ring() {
      if (!audio) return;
      try {
        tone(0, 0.18, 0.2);
        tone(0.28, 0.18, 0.2);
        tone(0.56, 0.45, 0.2);
      } catch (err) {
        audio = null;
      }
    }

    function startTurn() {
      if (!st.match || !st.match.turn) return;
      unlockSound();
      command("turn-start", { turnSeq: st.match.turn.seq }, "play");
    }

    /** Guessed or Foul, always on the very slip that was on the screen when it was pressed. */
    function press(name) {
      var turn = st.match && st.match.turn;
      var slip = st.slip;
      if (!turn || !slip || slip.seq !== turn.seq || Date.now() - slip.at < GHOST_TAP_MS) return;
      unlockSound();
      command(name, { slipId: slip.id }, "play", function () {
        slip.spent = true;
      });
    }

    function drawBusy() {
      PLAY_BUTTONS.forEach(function (id) { $(id).disabled = st.busy; });
    }

    /** Secret words never stay on a page that is not showing them (VI-3, VI-4). */
    function clearPlay() {
      $("pp-slip").textContent = "";
      $("pp-review-list").textContent = "";
    }

    function line(id, text) {
      $(id).textContent = text;
      show(id, !!text);
    }

    function drawPlay(match) {
      var turn = match.turn;
      var at = stage(match);
      var name = namesOf(match)[turn.playerId] || "";
      var team = teamName(match.teams[turn.teamIndex], turn.teamIndex);
      var mine = turn.isMine;
      var referee = match.viewer.isReferee;
      var mate = match.players.some(function (p) { return p.memberId === match.viewer.memberId && p.teamIndex === turn.teamIndex; });
      var running = at === "running";
      var review = at === "review";
      var ended = at === "over" || at === "grace";

      line("pp-play-topic", match.topic ? t("summary.topic", { topic: match.topic }) : "");
      $("pp-round").textContent = t("play.round", { n: match.round.number, mode: t("mode." + match.round.mode) });
      $("pp-rule").textContent = t("rule." + match.round.mode);
      var left = match.jar.remaining;
      line("pp-jar", left === 0 ? "" : left === 1 ? t("play.jarOne") : t("play.jar", { n: left }));
      $("pp-turn-of").textContent = mine ? t("play.yourTurn", { team: team }) : t("play.turnOf", { name: name, team: team });
      $("pp-play").classList.toggle("pp-play--over", ended);

      show("pp-timer", running);
      if (running) drawTimer(match);
      show("pp-timeup", ended);

      var dealt = running && turn.currentSlip ? turn.currentSlip.text : at === "grace" ? st.slip.text : "";
      line("pp-slip", dealt);

      var say = "";
      if (!mine && at === "ready") say = t("play.waiting", { name: name });
      if (!mine && review) say = t("review.waiting", { name: name });
      if (!mine && running) say = t(referee ? "play.referee" : mate ? "play.guess" : match.viewer.isPlayer ? "play.watch" : "mine.out");
      line("pp-say", say);

      show("pp-turn-start", mine && at === "ready");
      show("pp-start-hint", mine && at === "ready");
      show("pp-guessed", mine && running);
      show("pp-foul", running && !!turn.currentSlip); // the slip is only sent to who may call a foul
      show("pp-late", at === "grace");
      show("pp-undo", turn.canUndo && (running || review));

      line("pp-end-reason", review && turn.endReason ? t("end." + turn.endReason) : "");
      var guessed = review && turn.summary ? turn.summary.guessed : null;
      line("pp-review-title", !guessed ? "" : guessed.length === 0 ? t("review.none") : guessed.length === 1 ? t("review.one") : t("review.many", { n: guessed.length }));
      redraw($("pp-review-list"), function (list) {
        (guessed || []).forEach(function (text) { list.appendChild(el("li", "", text)); });
      });
      show("pp-done", mine && review);
      // after the last slip of the last round there is no next turn
      $("pp-done").textContent = t(match.round.number === 3 && left === 0 ? "review.finish" : "review.done");
      var summary = match.matchId + ":" + turn.seq;
      if (!review) st.summary = null;
      else if (!st.summary || st.summary.key !== summary) st.summary = { key: summary, at: Date.now() };

      var forOther = match.viewer.isHost && !mine;
      show("pp-host-skip", forOther && at === "ready");
      $("pp-host-skip").textContent = t("play.skip", { name: name });
      show("pp-host-close", forOther && review);
      $("pp-host-close").textContent = t("review.close", { name: name });
      drawBusy();
    }

    /** RT-12, RT-13: the host acts for someone who is away; the turn is the one named when the button was pressed. */
    function forAbsent(question, name) {
      var turn = st.match && st.match.turn;
      if (!turn) return;
      var seq = turn.seq;
      var who = namesOf(st.match)[turn.playerId] || "";
      confirm(question, { name: who }, function () { command(name, { turnSeq: seq }, "play"); });
    }

    function drawScore(match) {
      var names = namesOf(match);
      var playingTeam = match.turn ? match.turn.teamIndex : null;
      [1, 2, 3].forEach(function (n) {
        $("pp-score-r" + n).setAttribute("aria-label", t("score.round", { n: n }));
      });
      redraw($("pp-score-body"), function (body) {
        match.scores.forEach(function (score) {
          var row = el("tr", score.teamIndex === playingTeam ? "pp-score-now" : "");
          var head = el("th");
          head.scope = "row";
          head.appendChild(el("span", "pp-score-name", teamName(score, score.teamIndex)));
          if (match.status === "FINISHED") {
            var members = match.teams[score.teamIndex].memberIds.map(function (id) { return names[id]; });
            head.appendChild(el("span", "pp-score-members", members.join(", ")));
          }
          row.appendChild(head);
          score.byRound.forEach(function (points) { row.appendChild(el("td", "", String(points))); });
          row.appendChild(el("td", "pp-score-total", String(score.total)));
          body.appendChild(row);
        });
      });
    }

    /** One team wins, or it is a tie: a tie names nobody, the points below say how it ended (SC-3). */
    function drawFinal(match, hosting) {
      var winners = match.result.winners;
      $("pp-winner").textContent = winners.length === 1 ? t("final.win", { team: teamName(match.teams[winners[0]], winners[0]) }) : t("final.tie");
      show("pp-again", hosting);
      show("pp-final-wait", !hosting);
    }

    // ---- drawing -----------------------------------------------------------

    function translate() {
      var nodes = $("game").querySelectorAll("[data-pp]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-pp"));
    }

    function drawPlayers(match) {
      var hosting = match.viewer.isHost;
      var setup = match.status === "SETUP";
      $("pp-players-title").textContent = t("players.title", { n: match.players.length, capacity: match.config.capacity });

      var host = st.room.members.filter(function (m) { return m.isHost; })[0];
      var refereeing = !!host && !match.players.some(function (p) { return p.memberId === host.id; });
      $("pp-referee").textContent = refereeing ? t("players.referee", { name: host.displayName }) : "";
      show("pp-referee", refereeing);

      redraw($("pp-players"), function (list) {
        match.players.forEach(function (player) {
          var mine = player.memberId === match.viewer.memberId;
          var item = el("li");
          var row = el("div", "sala-member-row");
          row.appendChild(el("span", "sala-member-name pp-player", player.displayName));
          if (mine) row.appendChild(el("span", "sala-badge sala-badge--you", t("players.you")));
          if (setup) {
            row.appendChild(el("span", "pp-state" + (player.slipsReady ? " pp-state--ready" : ""), t(player.slipsReady ? "players.ready" : "players.writing")));
          }
          var open = st.openPlayer === player.memberId;
          if (setup && hosting && !mine) {
            var more = button("sala-more", "⋯", "more:" + player.memberId, function () {
              st.openPlayer = open ? null : player.memberId;
              render();
            });
            more.setAttribute("aria-label", t("players.options", { name: player.displayName }));
            more.setAttribute("aria-expanded", String(open));
            row.appendChild(more);
          }
          item.appendChild(row);
          if (setup && hosting && !mine && open) {
            var actions = el("div", "sala-actions");
            actions.appendChild(button("pp-remove", t("players.remove"), "remove:" + player.memberId, function () {
              confirm("confirm.remove", { name: player.displayName }, function () {
                st.openPlayer = null;
                command("remove-player", { memberId: player.memberId }, "players");
              });
            }));
            item.appendChild(actions);
          }
          list.appendChild(item);
        });
      });
    }

    function drawTeams(match) {
      var names = {};
      match.players.forEach(function (p) { names[p.memberId] = p.displayName; });
      show("pp-no-teams", match.status === "SETUP" && match.teams.length === 0 && !st.manual);
      var turn = match.turn;
      redraw($("pp-teams"), function (list) {
        match.teams.forEach(function (team, index) {
          var item = el("li", "pp-team" + (turn && turn.teamIndex === index ? " pp-team--now" : ""));
          item.appendChild(el("h3", "", teamName(team, index)));
          var members = el("ol");
          team.memberIds.forEach(function (id) {
            members.appendChild(el("li", turn && turn.playerId === id ? "pp-now" : "", names[id] || ""));
          });
          item.appendChild(members);
          list.appendChild(item);
        });
      });
      show("pp-teams", match.teams.length > 0 && !st.manual);

      var canHost = match.viewer.isHost && match.status === "SETUP";
      var enough = match.players.length >= MIN_PLAYERS;
      if (st.manual && (!canHost || !enough)) st.manual = null;
      show("pp-teams-few", canHost && !enough);
      show("pp-teams-host", canHost && enough && !st.manual);
      show("pp-manual", !!st.manual);
      if (canHost && enough) {
        choices($("pp-team-count"), range(2, maxTeams(match)));
        if (st.manual) {
          reconcileManual(match);
          drawManual(match);
        }
      }
    }

    function drawStart(match) {
      var setup = match.status === "SETUP";
      show("pp-start-card", setup);
      if (!setup) return;
      var hosting = match.viewer.isHost;
      var missing = [];
      var writing = match.players.filter(function (p) { return !p.slipsReady; });
      if (match.players.length < MIN_PLAYERS) missing.push(t("start.players", { n: match.players.length }));
      if (writing.length) missing.push(t("start.slips", { names: writing.map(function (p) { return p.displayName; }).join(", ") }));
      if (match.players.length >= MIN_PLAYERS && match.teams.length === 0) missing.push(t("start.teams"));
      var ready = missing.length === 0 && match.teams.length > 0;
      redraw($("pp-missing"), function (list) {
        (ready ? [t("start.ready", { players: match.players.length, teams: match.teams.length })] : missing).forEach(function (line) {
          list.appendChild(el("li", "", line));
        });
      });
      show("pp-start-wait", !hosting);
      show("pp-start", hosting);
      $("pp-start").disabled = !ready;
    }

    function drawMine(match) {
      var setup = match.status === "SETUP";
      show("pp-mine", setup);
      if (!setup) return;
      var playing = match.viewer.isPlayer;
      var full = match.players.length >= match.config.capacity;
      var ready = playing && !!match.mySlips && match.mySlips.length === match.config.slipsPerPlayer;
      var writing = playing && (!ready || st.editingSlips);
      show("pp-out", !playing);
      if (!playing) {
        $("pp-out-text").textContent = t(match.viewer.isReferee ? "mine.referee" : full ? "mine.full" : "mine.out");
        show("pp-join", !full);
      }
      show("pp-slips-form", writing);
      if (writing) drawSlipFields(match);
      show("pp-slips-done", playing && !writing);
      show("pp-leave", playing);
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      var finished = !!match && match.status === "FINISHED";
      // A finished match no longer follows a change of host: the room says who runs it now.
      var hosting = match && !finished ? match.viewer.isHost : st.room.you.isHost;
      if (st.config && !hosting) st.config = null;

      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && !mine(st.room) ? st.room.match.status : null;
      show("game", other !== "SETUP" && other !== "PLAYING");
      show("pp-idle", !match && !st.config);
      show("pp-prepare", hosting);
      show("pp-wait", !hosting);
      show("pp-config", !!st.config);
      if (st.config) {
        $("pp-config-title").textContent = t(st.config === "new" ? "config.new" : "config.edit");
        $("pp-config-save").textContent = t(st.config === "new" ? "config.create" : "config.save");
        show("pp-role", st.config === "new");
      }
      show("pp-match", !!match && !(finished && st.config));
      if (match) {
        var setup = match.status === "SETUP";
        var playing = match.status === "PLAYING";
        show("pp-play", playing);
        show("pp-final", finished);
        show("pp-score", !setup);
        show("pp-summary", setup && st.config !== "edit");
        $("pp-topic-line").textContent = match.topic ? t("summary.topic", { topic: match.topic }) : "";
        show("pp-topic-line", !!match.topic);
        $("pp-rules-line").textContent = t("summary.rules", { slips: match.config.slipsPerPlayer, seconds: match.config.turnSeconds });
        show("pp-edit-config", setup && hosting);
        show("pp-cancel-match", !finished && hosting);
        drawMine(match);
        show("pp-players-card", setup);
        if (setup) drawPlayers(match);
        show("pp-teams-card", !finished);
        if (!finished) drawTeams(match);
        drawStart(match);
        if (playing) drawPlay(match);
        else clearPlay();
        if (!setup) drawScore(match);
        if (finished) drawFinal(match, hosting);
      } else {
        clearPlay();
      }
      drawErrors();
      watchClock();
      keepAwake(!!match && match.status === "PLAYING" && match.turn.phase === "RUNNING" && (match.turn.isMine || match.viewer.isReferee));
      if (st.bringUp) {
        st.bringUp = false;
        $("pp-play").scrollIntoView();
      }
    }

    function reset() {
      st = blank();
      watchClock();
      keepAwake(false);
      clearSlipFields();
      clearPlay();
      $("pp-manual-teams").textContent = "";
      $("pp-topic").value = "";
      ["pp-players", "pp-teams", "pp-manual-pool", "pp-missing", "pp-score-body"].forEach(function (id) {
        $(id).textContent = "";
      });
      $("game").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    $("pp-prepare").addEventListener("click", function () { openConfig("new"); });
    $("pp-edit-config").addEventListener("click", function () { openConfig("edit"); });
    $("pp-config").addEventListener("submit", function (event) {
      event.preventDefault();
      saveConfig();
    });
    $("pp-config-close").addEventListener("click", function () {
      st.config = null;
      setError(null);
      render();
    });
    $("pp-join").addEventListener("click", function () { command("join", {}, "mine"); });
    $("pp-slips-form").addEventListener("submit", function (event) {
      event.preventDefault();
      saveSlips();
    });
    $("pp-slips-edit").addEventListener("click", editSlips);
    $("pp-leave").addEventListener("click", leaveMatch);
    $("pp-random").addEventListener("click", function () {
      command("teams-random", { teamCount: Number($("pp-team-count").value) }, "teams");
    });
    $("pp-manual-open").addEventListener("click", openManual);
    $("pp-manual-count").addEventListener("change", function () {
      resizeManual(Number($("pp-manual-count").value));
      render();
    });
    $("pp-manual-save").addEventListener("click", saveManual);
    $("pp-manual-close").addEventListener("click", function () {
      st.manual = null;
      setError(null);
      render();
    });
    $("pp-start").addEventListener("click", function () {
      confirm("confirm.start", {}, function () { command("start", {}, "start"); });
    });
    $("pp-cancel-match").addEventListener("click", function () {
      var place = st.match && st.match.status === "PLAYING" ? "play" : "start";
      confirm("confirm.cancel", {}, function () { command("cancel", {}, place, dropDraft); });
    });
    $("pp-turn-start").addEventListener("click", startTurn);
    $("pp-guessed").addEventListener("click", function () { press("guessed"); });
    $("pp-late").addEventListener("click", function () { press("guessed"); });
    $("pp-foul").addEventListener("click", function () { press("foul"); });
    $("pp-undo").addEventListener("click", function () { command("undo", {}, "play"); });
    $("pp-done").addEventListener("click", function () {
      if (!st.match || !st.match.turn || !st.summary || Date.now() - st.summary.at < GHOST_TAP_MS) return;
      command("done", { turnSeq: st.match.turn.seq }, "play");
    });
    $("pp-host-skip").addEventListener("click", function () { forAbsent("confirm.skip", "skip"); });
    $("pp-host-close").addEventListener("click", function () { forAbsent("confirm.close", "done"); });
    $("pp-again").addEventListener("click", function () { openConfig("new"); });
    doc.addEventListener("visibilitychange", function () {
      if (!doc.hidden && wake.wanted && !wake.lock) takeLock();
    });

    return {
      sync: sync,
      /** The language changed. */
      relabel: render,
      /** The page left this room. */
      reset: reset,
      /** The seat is gone for good: what was typed for it goes too. */
      discard: dropDraft
    };
  }

  root.UrbanoPapelitos = { create: create, strings: STRINGS };
})(window);
