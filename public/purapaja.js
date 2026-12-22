// URBANO Pura Paja — the game's screens: preparing a match, writing two truths and a lie, voting which is the lie, the reveal and
// the result (rules in Product/Pura_Paja_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoPuraPaja.create). Every rule is the
// server's: these screens show what the server's view says and send commands that name the match.
//
// Before a reveal no phone is sent which statement is the lie, nor anybody's vote (PP-16). The three writing boxes are part of the
// page and are filled once per match, so a poll never takes away what somebody is typing. Everything typed by a person reaches the
// page through textContent or a box's value, never as markup.
(function (root) {
  "use strict";

  var MIN_PLAYERS = 3;
  var MAX_PLAYERS = 20;
  var MIN_WRITERS = 2;
  var BOXES = ["truth1", "truth2", "lie"];
  var THEMES = ["childhood", "trip", "work", "school", "family", "food", "animals", "scare", "shame", "talent"];

  var STRINGS = {
    es: {
      name: "URBANO Pura Paja",
      cancel: "Cancelar",
      "idle.lead": "Dos verdades y una mentira: ¿cuál es la pura paja? Se juega en persona, de 3 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "config.title": "Preparar Pura Paja",
      "config.players": "¿Quiénes juegan?",
      "config.start": "Empezar partida",
      "config.hint": "{n} personas. Cada quien escribe dos verdades y una mentira; después se vota cuál es la paja.",
      "config.few": "Se necesitan al menos 3 personas.",
      "config.many": "Juegan hasta 20 personas.",
      "write.title": "Escribí lo tuyo",
      "write.lead": "Dos cosas ciertas y una mentira sobre vos. Nadie las ve hasta tu turno.",
      "write.themes": "Ideas, por si no se te ocurre nada:",
      "theme.childhood": "tu infancia",
      "theme.trip": "un viaje",
      "theme.work": "tu trabajo o tus estudios",
      "theme.school": "la escuela",
      "theme.family": "tu familia",
      "theme.food": "comida",
      "theme.animals": "animales",
      "theme.scare": "un susto",
      "theme.shame": "una vergüenza",
      "theme.talent": "un talento raro",
      "write.truth1": "Verdad 1",
      "write.truth2": "Verdad 2",
      "write.lie": "La pura paja (la mentira)",
      "write.send": "Listo",
      "write.save": "Guardar cambios",
      "write.saved": "✓ Guardado. Podés cambiarlo hasta que empiecen los turnos.",
      "write.unsaved": "Tenés cambios sin guardar.",
      "write.count": "Han escrito {n} de {total}.",
      "write.start": "Empezar los turnos",
      "write.needTwo": "Para empezar tienen que escribir al menos 2 personas.",
      "write.wait": "Los turnos empiezan cuando lo indique quien maneja la sala.",
      "turn.progress": "Turno {n} de {total}",
      "turn.of": "Le toca a {name}",
      "turn.yours": "Te toca a vos",
      "say.author": "Leelas en voz alta y aguantá las preguntas. Que no se te note la paja.",
      "say.vote": "¿Cuál es la pura paja? Votá en secreto; podés cambiar hasta que cierren.",
      "say.voted": "Votaste por la {n}. Podés cambiar hasta que cierren.",
      "say.watching": "No estás en esta partida.",
      "vote.count": "Han votado {n} de {total}.",
      "vote.close": "Cerrar votación",
      "vote.skip": "Saltar este turno",
      "reveal.title": "La paja de {name}",
      "reveal.lie": "Pura paja",
      "reveal.truth": "Verdad",
      "reveal.spotted": "La descubrieron: {names}.",
      "reveal.noneSpotted": "Nadie la descubrió.",
      "reveal.fooled": "Se la creyeron: {names}.",
      "reveal.gain": "{name} gana {n} por paja bien contada.",
      "reveal.noVotes": "Nadie votó.",
      "reveal.next": "Siguiente persona",
      "reveal.result": "Ver resultado",
      "reveal.end": "Terminar aquí",
      "reveal.wait": "Esperando el siguiente turno.",
      "final.tie": "¡Empate!",
      "final.winner": "¡Gana {names}!",
      "final.winners": "¡Ganan {names}!",
      "final.COMPLETED": "Todos tuvieron su turno.",
      "final.ENDED_EARLY": "La partida terminó antes de que pasaran todos.",
      "final.fooled": "Mejor paja: {names} (engañó {n}).",
      "final.spotted": "Mejor olfato: {names} (descubrió {n}).",
      "final.again": "Otra partida",
      "final.wait": "Esperando que preparen otra partida.",
      "table.title": "En la partida ({n})",
      "table.wrote": "escribió",
      "table.voted": "votó",
      "table.turn": "su turno",
      "table.points": "{n} pts",
      "table.point": "1 pt",
      "match.cancel": "Cancelar partida",
      "confirm.start.title": "¿Empezar ya?",
      "confirm.start.body": "Sin escribir: {names}. No tendrán turno, pero sí votan.",
      "confirm.start.ok": "Empezar",
      "confirm.reveal.title": "¿Cerrar la votación?",
      "confirm.reveal.body": "Quien no haya votado no gana ni da puntos.",
      "confirm.reveal.ok": "Cerrar",
      "confirm.skip.title": "¿Saltar el turno de {name}?",
      "confirm.skip.body": "Nadie gana puntos en este turno.",
      "confirm.skip.ok": "Saltar",
      "confirm.end.title": "¿Terminar aquí?",
      "confirm.end.body": "Turnos que faltan: {n}.",
      "confirm.end.ok": "Terminar",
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
      "err.INVALID_PLAYERS": "Cambió quién está en la sala. Revisá la lista.",
      "err.INVALID_STATEMENT": "Llená las tres, con hasta 100 letras cada una.",
      "err.REPEATED_STATEMENT": "Las tres tienen que ser distintas.",
      "err.WRITING_CLOSED": "Ya empezaron los turnos: ya no se puede cambiar.",
      "err.NOT_ENOUGH_WRITERS": "Tienen que escribir al menos 2 personas.",
      "err.INVALID_VOTE": "Ese voto no vale. Intentá de nuevo.",
      "err.OWN_TURN": "En tu turno no votás.",
      "err.NOT_A_PLAYER": "No estás en esta partida.",
      "err.UNEXPECTED": "Algo salió mal. Intentá de nuevo."
    },
    en: {
      name: "URBANO Pura Paja",
      cancel: "Cancel",
      "idle.lead": "Two truths and a lie: which one is the tall tale? Played in person, by 3 to 20 people.",
      "idle.prepare": "Prepare a game",
      "config.title": "Prepare Pura Paja",
      "config.players": "Who is playing?",
      "config.start": "Start the game",
      "config.hint": "{n} people. Each one writes two truths and a lie; then everybody votes for the lie.",
      "config.few": "At least 3 people are needed.",
      "config.many": "Up to 20 people can play.",
      "write.title": "Write yours",
      "write.lead": "Two true things and one lie about you. Nobody sees them until your turn.",
      "write.themes": "Ideas, in case nothing comes to mind:",
      "theme.childhood": "your childhood",
      "theme.trip": "a trip",
      "theme.work": "your job or studies",
      "theme.school": "school",
      "theme.family": "your family",
      "theme.food": "food",
      "theme.animals": "animals",
      "theme.scare": "a scare",
      "theme.shame": "an embarrassment",
      "theme.talent": "an odd talent",
      "write.truth1": "Truth 1",
      "write.truth2": "Truth 2",
      "write.lie": "The tall tale (the lie)",
      "write.send": "Done",
      "write.save": "Save changes",
      "write.saved": "✓ Saved. You can change it until the turns start.",
      "write.unsaved": "You have unsaved changes.",
      "write.count": "{n} of {total} have written.",
      "write.start": "Start the turns",
      "write.needTwo": "At least 2 people have to write before starting.",
      "write.wait": "The turns start when the person running the room says so.",
      "turn.progress": "Turn {n} of {total}",
      "turn.of": "{name}'s turn",
      "turn.yours": "Your turn",
      "say.author": "Read them aloud and take the questions. Keep a straight face.",
      "say.vote": "Which one is the lie? Vote in secret; you can change it until voting closes.",
      "say.voted": "You voted for number {n}. You can change it until voting closes.",
      "say.watching": "You are not in this game.",
      "vote.count": "{n} of {total} have voted.",
      "vote.close": "Close the voting",
      "vote.skip": "Skip this turn",
      "reveal.title": "{name}'s tall tale",
      "reveal.lie": "Tall tale",
      "reveal.truth": "Truth",
      "reveal.spotted": "Spotted it: {names}.",
      "reveal.noneSpotted": "Nobody spotted it.",
      "reveal.fooled": "Fell for it: {names}.",
      "reveal.gain": "{name} wins {n} for a tale well told.",
      "reveal.noVotes": "Nobody voted.",
      "reveal.next": "Next person",
      "reveal.result": "See the result",
      "reveal.end": "End it here",
      "reveal.wait": "Waiting for the next turn.",
      "final.tie": "It's a tie!",
      "final.winner": "{names} wins!",
      "final.winners": "{names} win!",
      "final.COMPLETED": "Everybody had their turn.",
      "final.ENDED_EARLY": "The game ended before everybody had a turn.",
      "final.fooled": "Best tale: {names} (fooled {n}).",
      "final.spotted": "Best nose: {names} (spotted {n}).",
      "final.again": "Another game",
      "final.wait": "Waiting for another game to be set up.",
      "table.title": "In the game ({n})",
      "table.wrote": "wrote",
      "table.voted": "voted",
      "table.turn": "their turn",
      "table.points": "{n} pts",
      "table.point": "1 pt",
      "match.cancel": "Cancel the game",
      "confirm.start.title": "Start now?",
      "confirm.start.body": "Not written yet: {names}. They get no turn, but they do vote.",
      "confirm.start.ok": "Start",
      "confirm.reveal.title": "Close the voting?",
      "confirm.reveal.body": "Whoever has not voted wins and gives no points.",
      "confirm.reveal.ok": "Close",
      "confirm.skip.title": "Skip {name}'s turn?",
      "confirm.skip.body": "Nobody wins points this turn.",
      "confirm.skip.ok": "Skip",
      "confirm.end.title": "End it here?",
      "confirm.end.body": "Turns left: {n}.",
      "confirm.end.ok": "End it",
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
      "err.INVALID_PLAYERS": "Who is in the room changed. Check the list.",
      "err.INVALID_STATEMENT": "Fill in all three, up to 100 letters each.",
      "err.REPEATED_STATEMENT": "The three have to be different.",
      "err.WRITING_CLOSED": "The turns have started: it can no longer be changed.",
      "err.NOT_ENOUGH_WRITERS": "At least 2 people have to write.",
      "err.INVALID_VOTE": "That vote is not valid. Try again.",
      "err.OWN_TURN": "You do not vote on your own turn.",
      "err.NOT_A_PLAYER": "You are not in this game.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  /** api: the same one sala.js gives every game (see papelitos.js). */
  function create(api) {
    var doc = root.document;
    var st = blank();

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every command, so a read that left before it cannot undo it
        busy: false,
        config: false,
        excluded: {}, // member ids left out of the last match this phone prepared
        formFor: null, // the match whose text is in the three boxes
        broughtUp: "", // the turn this phone was last scrolled back to
        errors: {},
        drawn: "" // what the vote buttons currently show, so a poll does not take one from under a finger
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

    function button(className, onClick) {
      var node = el("button", className);
      node.type = "button";
      node.addEventListener("click", onClick);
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
      var nodes = doc.querySelectorAll("[data-pj]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-pj"));
    }

    function playerName(id) {
      var players = st.match ? st.match.players : [];
      for (var i = 0; i < players.length; i++) if (players[i].id === id) return players[i].displayName;
      return "";
    }

    function names(ids) {
      return ids.map(playerName).join(", ");
    }

    function hosting() {
      return !!st.room && st.room.you.isHost;
    }

    // ---- server ------------------------------------------------------------

    function setError(place, key) {
      st.errors = {};
      if (key) st.errors[place] = key;
    }

    function drawErrors() {
      ["config", "write", "play"].forEach(function (place) {
        var key = st.errors[place];
        var node = $("pj-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    /** name null: deal a new match. */
    function command(name, body, place, after) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var path = "/api/party/pura-paja";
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
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate();
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          take(result.json.match);
          if (after) after(result.json.match);
          render();
          return api.refresh();
        }
        var code = result.status === 0 ? "network" : result.json && result.json.error;
        // Saved too late: the writing card is about to go, so the turn's card says it.
        setError(code === "WRITING_CLOSED" ? "play" : place, STRINGS.es["err." + code] ? "err." + code : "err.UNEXPECTED");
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
      var mine = room.match && room.match.game === "PURA_PAJA";
      if (!mine || (room.match.status !== "PLAYING" && room.match.status !== "FINISHED")) {
        if (!st.busy) take(null);
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      return api.request("GET", "/api/party/pura-paja", { token: token }).then(function (result) {
        if (token !== st.token || generation !== st.generation) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status !== 200) return;
        take(result.json.match);
        render();
      });
    }

    function take(match) {
      var previous = st.match;
      if ((previous ? previous.id : null) !== (match ? match.id : null)) {
        st.errors = {};
        if (match) st.config = false;
      }
      st.match = match && match.status !== "CANCELLED" ? match : null;
      fillBoxes();
    }

    // ---- preparing a match --------------------------------------------------

    function chosenPlayers() {
      return st.room.members.filter(function (m) { return !st.excluded[m.id]; });
    }

    function drawConfig() {
      var members = st.room.members;
      var chosen = chosenPlayers().length;
      redraw("pj-players", members.map(function (m) { return [m.id, m.displayName]; }), function (box) {
        members.forEach(function (member) {
          var row = el("label", "pj-check");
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
      text("pj-config-hint", problem ? t(problem) : t("config.hint", { n: chosen }));
      $("pj-start").disabled = !!problem || st.busy;
    }

    function deal() {
      command(null, { playerIds: chosenPlayers().map(function (m) { return m.id; }) }, "config", function () { st.config = false; });
    }

    // ---- writing ------------------------------------------------------------

    function box(name) {
      return $("pj-" + name);
    }

    /** Once per match: what this person had already written, or empty. Later polls never touch the boxes. */
    function fillBoxes() {
      var match = st.match;
      if (!match || match.id === st.formFor) return;
      st.formFor = match.id;
      var written = match.you.written;
      BOXES.forEach(function (name) { box(name).value = written ? written[name] : ""; });
    }

    function sendStatements() {
      var sent = {};
      BOXES.forEach(function (name) { sent[name] = box(name).value; });
      var body = { truth1: sent.truth1, truth2: sent.truth2, lie: sent.lie };
      command("write", body, "write", function (match) {
        // Show the text as it was kept (spaces tidied), unless the person has typed more meanwhile.
        var kept = match.you.written;
        if (!kept) return;
        BOXES.forEach(function (name) { if (box(name).value === sent[name]) box(name).value = kept[name]; });
      });
    }

    /** What the line under the boxes says: nothing saved yet, saved, or changed since. */
    function drawSaved() {
      var match = st.match;
      if (!match) return;
      var written = match.you.written;
      var changed = !!written && BOXES.some(function (name) { return box(name).value.replace(/\s+/g, " ").trim() !== written[name]; });
      text("pj-saved", written ? t(changed ? "write.unsaved" : "write.saved") : "");
      show("pj-saved", !!written);
      text("pj-send", t(written ? "write.save" : "write.send"));
    }

    function drawWrite(match) {
      var playing = match.you.playing;
      show("pj-form", playing);
      show("pj-watching-write", !playing);
      redraw("pj-themes", "themes", function (list) {
        THEMES.forEach(function (theme) { list.appendChild(el("li", "pj-theme", t("theme." + theme))); });
      });
      drawSaved();
      $("pj-send").disabled = st.busy;
      var total = match.players.length;
      var wrote = match.wroteIds.length;
      text("pj-wrote-count", t("write.count", { n: wrote, total: total }));
      show("pj-start-turns", hosting());
      $("pj-start-turns").disabled = st.busy || wrote < MIN_WRITERS;
      text("pj-write-say", hosting() ? (wrote < MIN_WRITERS ? t("write.needTwo") : "") : t("write.wait"));
      show("pj-write-say", $("pj-write-say").textContent !== "");
    }

    function askStart() {
      var match = st.match;
      if (!match) return;
      var missing = match.players.filter(function (p) { return match.wroteIds.indexOf(p.id) === -1; });
      if (!missing.length) return command("start", {}, "write");
      confirm("confirm.start", { names: missing.map(function (p) { return p.displayName; }).join(", ") }, function () {
        command("start", {}, "write");
      });
    }

    // ---- turns --------------------------------------------------------------

    /** One statement as it is shown, numbered so the table can talk about "the second one". */
    function statement(node, index, words, tag) {
      node.appendChild(el("span", "pj-number", String(index + 1)));
      var body = el("span", "pj-words", words);
      if (tag) body.appendChild(el("span", "pj-tag", tag));
      node.appendChild(body);
    }

    function drawChoices(match) {
      var turn = match.turn;
      var canVote = match.you.playing && turn.authorId !== match.you.memberId;
      var key = JSON.stringify([api.lang(), match.id, turn.seq, turn.statements, turn.yourVote, canVote, st.busy]);
      if (key === st.drawn) return;
      st.drawn = key;
      var list = $("pj-choices");
      list.textContent = "";
      turn.statements.forEach(function (words, index) {
        var node;
        if (canVote) {
          // `tile` is the site shell's opt-out for game pieces: without it siteShell.css shrinks every button to its own 14 px pill.
          node = button("tile pj-statement pj-statement--vote" + (turn.yourVote === index ? " pj-statement--mine" : ""), function () {
            command("vote", { seq: turn.seq, choice: index }, "play");
          });
          node.disabled = st.busy;
          node.setAttribute("aria-pressed", String(turn.yourVote === index));
        } else {
          node = el("div", "pj-statement");
        }
        node.setAttribute("data-index", String(index));
        statement(node, index, words);
        list.appendChild(node);
      });
    }

    function drawVote(match) {
      var turn = match.turn;
      var yours = turn.authorId === match.you.memberId;
      text("pj-progress", t("turn.progress", { n: turn.seq, total: turn.total }));
      text("pj-headline", yours ? t("turn.yours") : t("turn.of", { name: playerName(turn.authorId) }));
      var say;
      if (yours) say = t("say.author");
      else if (!match.you.playing) say = t("say.watching");
      else say = turn.yourVote === null ? t("say.vote") : t("say.voted", { n: turn.yourVote + 1 });
      text("pj-say", say);
      text("pj-voted-count", t("vote.count", { n: turn.votedIds.length, total: turn.voterCount }));
      show("pj-reveal", hosting());
      show("pj-skip", hosting());
      $("pj-reveal").disabled = st.busy;
      $("pj-skip").disabled = st.busy;
      drawChoices(match);
      bringTurn(match, "vote:" + turn.seq);
    }

    function drawReveal(match) {
      var last = match.last;
      var isLast = last.seq >= last.total;
      text("pj-progress", t("turn.progress", { n: last.seq, total: last.total }));
      text("pj-headline", t("reveal.title", { name: playerName(last.authorId) }));
      redraw("pj-answers", [match.id, last.seq, last.statements, last.lieIndex], function (list) {
        last.statements.forEach(function (words, index) {
          var lie = index === last.lieIndex;
          var node = el("div", "pj-statement " + (lie ? "pj-statement--lie" : "pj-statement--truth"));
          node.setAttribute("data-index", String(index));
          statement(node, index, words, t(lie ? "reveal.lie" : "reveal.truth"));
          list.appendChild(node);
        });
      });
      var lines = [];
      if (!last.spottedIds.length && !last.fooledIds.length) lines.push(t("reveal.noVotes"));
      else {
        lines.push(last.spottedIds.length ? t("reveal.spotted", { names: names(last.spottedIds) }) : t("reveal.noneSpotted"));
        if (last.fooledIds.length) {
          lines.push(t("reveal.fooled", { names: names(last.fooledIds) }));
          lines.push(t("reveal.gain", { name: playerName(last.authorId), n: last.fooledIds.length }));
        }
      }
      redraw("pj-news-lines", lines, function (list) {
        lines.forEach(function (line) { list.appendChild(el("li", "", line)); });
      });
      text("pj-next", t(isLast ? "reveal.result" : "reveal.next"));
      show("pj-next", hosting());
      show("pj-end", hosting() && !isLast);
      show("pj-reveal-wait", !hosting());
      $("pj-next").disabled = st.busy;
      $("pj-end").disabled = st.busy;
      bringTurn(match, "reveal:" + last.seq);
    }

    // Each step of a turn is brought to the top of the card once: a phone that was reading the list below is taken back to it.
    function bringTurn(match, step) {
      var key = match.id + ":" + step;
      if (st.broughtUp === key) return;
      st.broughtUp = key;
      var card = $("pj-turn");
      if (card.scrollIntoView) card.scrollIntoView({ block: "nearest" });
    }

    function drawFinal(match) {
      text("pj-winner", match.tie ? t("final.tie") : t(match.winnerIds.length === 1 ? "final.winner" : "final.winners", { names: names(match.winnerIds) }));
      text("pj-reason", t("final." + match.endReason));
      var fooled = match.mostFooled;
      var spotted = match.mostSpotted;
      show("pj-fooled", !!fooled);
      text("pj-fooled", fooled ? t("final.fooled", { names: names(fooled.ids), n: fooled.count }) : "");
      show("pj-spotted", !!spotted);
      text("pj-spotted", spotted ? t("final.spotted", { names: names(spotted.ids), n: spotted.count }) : "");
      show("pj-again", hosting());
      show("pj-final-wait", !hosting());
    }

    function drawSeats(match) {
      var finished = match.status === "FINISHED";
      var writing = !finished && match.phase === "WRITE";
      var turn = finished ? null : match.turn;
      // The result lists people by points; during the match they stay where they sit.
      var players = finished ? match.players.slice().sort(function (a, b) { return b.points - a.points; }) : match.players;
      text("pj-table-title", t("table.title", { n: players.length }));
      redraw("pj-seats", [match.id, players, writing ? match.wroteIds : null, turn ? [turn.authorId, turn.votedIds] : null], function (list) {
        players.forEach(function (player) {
          var item = el("li");
          var row = el("div", "sala-member-row");
          row.appendChild(el("span", "sala-member-name", player.displayName));
          if (writing) {
            if (match.wroteIds.indexOf(player.id) !== -1) row.appendChild(el("span", "pj-done", "✓ " + t("table.wrote")));
          } else {
            if (turn && turn.authorId === player.id) row.appendChild(el("span", "sala-badge", t("table.turn")));
            else if (turn && turn.votedIds.indexOf(player.id) !== -1) row.appendChild(el("span", "pj-done", "✓ " + t("table.voted")));
            row.appendChild(el("span", "pj-points", player.points === 1 ? t("table.point") : t("table.points", { n: player.points })));
          }
          item.appendChild(row);
          list.appendChild(item);
        });
      });
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && st.room.match.game !== "PURA_PAJA" ? st.room.match.status : null;
      show("purapaja", other !== "SETUP" && other !== "PLAYING");
      if (!hosting()) st.config = false;
      var finished = !!match && match.status === "FINISHED";
      var phase = match && !finished ? match.phase : null;

      show("pj-idle", !match && !st.config);
      show("pj-prepare", hosting());
      show("pj-config", st.config);
      if (st.config) drawConfig();
      show("pj-match", !!match && !(finished && st.config));
      if (match) {
        show("pj-final", finished);
        show("pj-write", phase === "WRITE");
        show("pj-turn", phase === "VOTE" || phase === "REVEAL");
        show("pj-vote-part", phase === "VOTE");
        show("pj-reveal-part", phase === "REVEAL");
        show("pj-cancel-match", !finished && hosting());
        if (finished) drawFinal(match);
        else if (phase === "WRITE") drawWrite(match);
        else if (phase === "VOTE") drawVote(match);
        else drawReveal(match);
        drawSeats(match);
      }
      drawErrors();
    }

    function reset() {
      st = blank();
      ["pj-players", "pj-themes", "pj-choices", "pj-answers", "pj-news-lines", "pj-seats"].forEach(function (id) {
        $(id).textContent = "";
        $(id).removeAttribute("data-drawn");
      });
      BOXES.forEach(function (name) { box(name).value = ""; });
      $("purapaja").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    function openConfig() {
      st.config = true;
      st.errors = {};
      $("pj-players").removeAttribute("data-drawn");
      render();
    }

    $("pj-prepare").addEventListener("click", openConfig);
    $("pj-again").addEventListener("click", openConfig);
    $("pj-config-close").addEventListener("click", function () {
      st.config = false;
      st.errors = {};
      render();
    });
    $("pj-config").addEventListener("submit", function (event) {
      event.preventDefault();
      deal();
    });
    $("pj-form").addEventListener("submit", function (event) {
      event.preventDefault();
      sendStatements();
    });
    BOXES.forEach(function (name) { box(name).addEventListener("input", drawSaved); });
    $("pj-start-turns").addEventListener("click", askStart);
    $("pj-reveal").addEventListener("click", function () {
      var match = st.match;
      if (!match || !match.turn) return;
      var seq = match.turn.seq;
      if (match.turn.votedIds.length >= match.turn.voterCount) return command("reveal", { seq: seq }, "play");
      confirm("confirm.reveal", {}, function () { command("reveal", { seq: seq }, "play"); });
    });
    $("pj-skip").addEventListener("click", function () {
      var match = st.match;
      if (!match || !match.turn) return;
      var seq = match.turn.seq;
      confirm("confirm.skip", { name: playerName(match.turn.authorId) }, function () { command("skip", { seq: seq }, "play"); });
    });
    $("pj-next").addEventListener("click", function () {
      if (!st.match || !st.match.last) return;
      command("next", { seq: st.match.last.seq }, "play");
    });
    $("pj-end").addEventListener("click", function () {
      var match = st.match;
      if (!match || !match.last) return;
      var seq = match.last.seq;
      confirm("confirm.end", { n: match.last.total - seq }, function () { command("end", { seq: seq }, "play"); });
    });
    $("pj-cancel-match").addEventListener("click", function () {
      confirm("confirm.cancel", {}, function () { command("cancel", {}, "play"); });
    });

    return {
      sync: sync,
      /** The language changed. */
      relabel: function () {
        st.drawn = "";
        render();
      },
      /** The page left this room. */
      reset: reset,
      /** The seat is gone for good: nothing of this game is kept on the phone. */
      discard: function () {}
    };
  }

  root.UrbanoPuraPaja = { create: create, strings: STRINGS };
})(window);
