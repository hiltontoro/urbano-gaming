// URBANO Confesiones — the game's screens: preparing a match, the phrase and your secret answer, who got a letter and the result
// (rules in Product/Confesiones_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoConfesiones.create). Every rule is the
// server's: these screens show what the server's view says and send commands that name the match.
//
// An answer is secret (CF-14): the server never sends anybody's answer to anybody else before the reveal, so a glance at a neighbour's
// phone says nothing. Time is the server's clock (CF-7): the view says how many ms are left and this file counts down from when it
// asked; when the count reaches zero every phone tells the server, which only agrees if its own clock does. Everything typed by a
// person reaches the page through textContent, never as markup.
(function (root) {
  "use strict";

  var LEVELS = [1, 2, 3];
  var MIN_PLAYERS = 3;
  var MAX_PLAYERS = 20;
  var CHILI = "\uD83C\uDF36\uFE0F";

  var STRINGS = {
    es: {
      name: "URBANO Confesiones",
      cancel: "Cancelar",
      "idle.lead": "Yo nunca he… Cada «sí» te da una letra de PECADO y con las seis quedás fuera. Se juega en persona, de 3 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "config.title": "Preparar Confesiones",
      "config.players": "¿Quiénes juegan?",
      "config.level": "Nivel de picante",
      "config.start": "Empezar partida",
      "config.hint": "{n} personas, 10 frases. Cada «sí» da una letra de PECADO; con las seis quedás fuera.",
      "config.few": "Se necesitan al menos 3 personas.",
      "config.many": "Juegan hasta 20 personas.",
      "level.1": "Suave",
      "level.2": "Picante",
      "level.3": "Muy picante",
      "level.1.d": "Cosas de todos los días.",
      "level.2.d": "Fiestas, travesuras y mentirillas.",
      "level.3.d": "Tragos, crushes y ex. Solo para mayores de edad.",
      "level.badge": "{chilis} {level}",
      "phrase.progress": "Frase {n} de {total}",
      "answer.YES": "Yo sí lo he hecho",
      "answer.NO": "Yo nunca",
      "say.answer": "Respondé en secreto y sin cambiar. Si no respondés a tiempo, cuenta como «sí».",
      "say.answered": "Respondiste: «{answer}». Esperando a los demás.",
      "say.out": "Quedaste fuera: tenés las seis letras. Podés mirar, sin responder.",
      "say.watching": "No estás en esta partida.",
      "say.wait": "Esperando la siguiente frase.",
      count: "Han respondido {n} de {total}.",
      "timer.label": "Segundos que quedan",
      "reveal.now": "Mostrar ya",
      "next.level": "Nivel de la siguiente frase",
      "next.go": "Siguiente frase",
      "news.letter": "Suma una letra: {names}.",
      "news.letters": "Suman una letra: {names}.",
      "news.late": "Sin responder a tiempo (cuenta como «sí»): {names}.",
      "news.outOne": "¡Queda fuera! {names}",
      "news.out": "¡Quedan fuera! {names}",
      "news.none": "Nadie suma letra. ¡Qué santos!",
      "final.tie": "¡Empate!",
      "final.winner": "¡Gana {names}!",
      "final.winners": "¡Ganan {names}!",
      "final.COMPLETED": "Se jugaron las {total} frases.",
      "final.ONE_LEFT": "Solo quedó una persona en pie.",
      "final.NONE_LEFT": "Nadie quedó en pie.",
      "final.out": "Pecadores (las seis letras): {names}.",
      "final.top": "La frase más confesada ({n}): {phrase}",
      "final.again": "Otra partida",
      "final.wait": "Esperando que preparen otra partida.",
      "table.title": "En la partida ({n})",
      "table.out": "fuera",
      "table.answered": "respondió",
      "match.cancel": "Cancelar partida",
      "confirm.reveal.title": "¿Mostrar ya?",
      "confirm.reveal.body": "Quien no haya respondido cuenta como «sí».",
      "confirm.reveal.ok": "Mostrar",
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
      "err.INVALID_CONFIG": "Revisá los ajustes de la partida.",
      "err.INVALID_ANSWER": "Esa respuesta no vale. Intentá de nuevo.",
      "err.ALREADY_ANSWERED": "Tu respuesta ya quedó.",
      "err.PLAYER_OUT": "Quedaste fuera: ya no podés responder.",
      "err.NOT_A_PLAYER": "No estás en esta partida.",
      "err.UNEXPECTED": "Algo salió mal. Intentá de nuevo."
    },
    en: {
      name: "URBANO Confesiones",
      cancel: "Cancel",
      "idle.lead": "Never have I ever… Every “yes” gives you a letter of PECADO and with all six you are out. Played in person, by 3 to 20 people.",
      "idle.prepare": "Prepare a game",
      "config.title": "Prepare Confesiones",
      "config.players": "Who is playing?",
      "config.level": "Spice level",
      "config.start": "Start the game",
      "config.hint": "{n} people, 10 phrases. Every “yes” gives a letter of PECADO; with all six you are out.",
      "config.few": "At least 3 people are needed.",
      "config.many": "Up to 20 people can play.",
      "level.1": "Mild",
      "level.2": "Spicy",
      "level.3": "Very spicy",
      "level.1.d": "Everyday things.",
      "level.2.d": "Parties, mischief and little lies.",
      "level.3.d": "Drinks, crushes and exes. Adults only.",
      "level.badge": "{chilis} {level}",
      "phrase.progress": "Phrase {n} of {total}",
      "answer.YES": "Yes, I have",
      "answer.NO": "Never have I",
      "say.answer": "Answer in secret, and no changing it. If you do not answer in time, it counts as “yes”.",
      "say.answered": "You answered: “{answer}”. Waiting for the others.",
      "say.out": "You are out: you have all six letters. You can watch, without answering.",
      "say.watching": "You are not in this game.",
      "say.wait": "Waiting for the next phrase.",
      count: "{n} of {total} have answered.",
      "timer.label": "Seconds left",
      "reveal.now": "Show it now",
      "next.level": "Level of the next phrase",
      "next.go": "Next phrase",
      "news.letter": "Gets a letter: {names}.",
      "news.letters": "They get a letter: {names}.",
      "news.late": "Did not answer in time (counts as “yes”): {names}.",
      "news.outOne": "Out! {names}",
      "news.out": "They are out! {names}",
      "news.none": "Nobody gets a letter. What saints!",
      "final.tie": "It's a tie!",
      "final.winner": "{names} wins!",
      "final.winners": "{names} win!",
      "final.COMPLETED": "All {total} phrases were played.",
      "final.ONE_LEFT": "Only one person was left standing.",
      "final.NONE_LEFT": "Nobody was left standing.",
      "final.out": "Sinners (all six letters): {names}.",
      "final.top": "The most confessed phrase ({n}): {phrase}",
      "final.again": "Another game",
      "final.wait": "Waiting for another game to be set up.",
      "table.title": "In the game ({n})",
      "table.out": "out",
      "table.answered": "answered",
      "match.cancel": "Cancel the game",
      "confirm.reveal.title": "Show it now?",
      "confirm.reveal.body": "Whoever has not answered counts as “yes”.",
      "confirm.reveal.ok": "Show it",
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
      "err.INVALID_CONFIG": "Check the game settings.",
      "err.INVALID_ANSWER": "That answer is not valid. Try again.",
      "err.ALREADY_ANSWERED": "Your answer is already in.",
      "err.PLAYER_OUT": "You are out: you can no longer answer.",
      "err.NOT_A_PLAYER": "You are not in this game.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  /** api: the same one sala.js gives every game (see papelitos.js). */
  function create(api) {
    var doc = root.document;
    var st = blank();
    var ticker = null;

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every command, so a read that left before it cannot undo it
        busy: false,
        config: false,
        excluded: {}, // member ids left out of the last match this phone prepared
        level: 1,
        nextLevel: null, // the level the person running the room has picked for the next phrase
        pickedFor: null, // the phrase that pick belongs to
        broughtUp: "", // the phrase this phone was last scrolled back to
        errors: {},
        drawn: "", // what the buttons currently show, so a poll does not take one from under a finger
        expect: null // { key, end, fired }: when the open phrase's time is up, by the server's clock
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

    function button(className, text, onClick) {
      var node = el("button", className, text);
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

    function translate() {
      var nodes = doc.querySelectorAll("[data-cf]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-cf"));
    }

    function phraseText(phrase) {
      return phrase[api.lang()] || phrase.es;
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

    function levelBadge(level) {
      return t("level.badge", { chilis: new Array(level + 1).join(CHILI), level: t("level." + level) });
    }

    // ---- server ------------------------------------------------------------

    function setError(place, key) {
      st.errors = {};
      if (key) st.errors[place] = key;
    }

    function drawErrors() {
      ["config", "play"].forEach(function (place) {
        var key = st.errors[place];
        var node = $("cf-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    /** name null: deal a new match. */
    function command(name, body, place, after) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var path = "/api/party/confesiones";
      if (name !== null) {
        if (!st.match) return Promise.resolve();
        path += "/" + name;
        body.matchId = st.match.id;
      }
      st.busy = true;
      st.generation += 1;
      api.invalidate();
      setError(null);
      drawErrors();
      var sentAt = Date.now();
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate();
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          take(result.json.match, sentAt);
          if (after) after();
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
      var mine = room.match && room.match.game === "CONFESIONES";
      if (!mine || (room.match.status !== "PLAYING" && room.match.status !== "FINISHED")) {
        if (!st.busy) take(null, Date.now());
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      var sentAt = Date.now();
      return api.request("GET", "/api/party/confesiones", { token: token }).then(function (result) {
        if (token !== st.token || generation !== st.generation) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status !== 200) return;
        take(result.json.match, sentAt);
        render();
      });
    }

    function take(match, sentAt) {
      var previous = st.match;
      if ((previous ? previous.id : null) !== (match ? match.id : null)) {
        st.errors = {};
        st.nextLevel = null;
        st.pickedFor = null;
        st.expect = null;
        if (match) {
          st.config = false;
          st.level = match.startLevel;
        }
      }
      st.match = match && match.status !== "CANCELLED" ? match : null;
      readClock(sentAt);
    }

    // ---- the clock (CF-7) ---------------------------------------------------

    /** The server says how long is left. Counted from when we asked, an estimate can only be early, so the latest one is kept. */
    function readClock(sentAt) {
      var match = st.match;
      if (!match) st.expect = null;
      // The view may already say REVEAL (it reads the clock too) while the server still holds the phrase open: the countdown is
      // kept until this phone has told the server, so what is left to do never depends on what the view says.
      if (match && match.status === "PLAYING" && match.phase === "ANSWER" && match.msLeft !== null) {
        var key = match.id + ":" + match.phraseNumber;
        var end = sentAt + match.msLeft;
        if (!st.expect || st.expect.key !== key) st.expect = { key: key, end: end, fired: false, tries: 0, at: end + Math.floor(Math.random() * 1200) };
        else if (end > st.expect.end) st.expect.end = end;
      }
      runTicker();
    }

    function runTicker() {
      var wanted = !!st.expect && !st.expect.fired;
      if (wanted && !ticker) ticker = root.setInterval(tick, 250);
      if (!wanted && ticker) {
        root.clearInterval(ticker);
        ticker = null;
      }
    }

    function msLeft() {
      return st.expect ? st.expect.end - Date.now() : 0;
    }

    function drawClock() {
      var open = !!st.match && st.match.status === "PLAYING" && st.match.phase === "ANSWER" && !!st.expect;
      show("cf-timer", open);
      text("cf-timer", open ? String(Math.max(0, Math.ceil(msLeft() / 1000))) : "");
    }

    function tick() {
      if (!st.expect) return;
      drawClock();
      if (st.expect.fired || Date.now() < st.expect.at) return;
      // Whatever the view says by now, the server may still hold this phrase open: every phone tells it, once (it agrees only on time).
      st.expect.fired = true;
      sendTimeUp(st.expect.key.split(":")[0], 0);
      runTicker();
    }

    function sendTimeUp(matchId, attempt) {
      var token = st.token;
      if (!token) return;
      var sentAt = Date.now();
      api.request("POST", "/api/party/confesiones/time-up", { token: token, body: { matchId: matchId } }).then(function (result) {
        if (token !== st.token) return;
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 && st.match && st.match.id === matchId) {
          take(result.json.match, sentAt);
          // The estimate of the end is early by about one trip: if the server's clock had not reached it yet, the phrase is still
          // open there, so ask again just after the end it now reports (a few times at most).
          var again = result.json.match;
          if (st.expect && st.expect.key.split(":")[0] === matchId && again.status === "PLAYING" && again.phase === "ANSWER" && st.expect.tries < 6) {
            st.expect.tries += 1;
            st.expect.fired = false;
            st.expect.at = st.expect.end + 150;
            runTicker();
          }
          render();
        } else if (result.status === 0 && attempt < 3) {
          root.setTimeout(function () { sendTimeUp(matchId, attempt + 1); }, 2000);
        }
        api.refresh();
      });
    }

    // ---- preparing a match --------------------------------------------------

    function chosenPlayers() {
      return st.room.members.filter(function (m) { return !st.excluded[m.id]; });
    }

    function checkbox(box, value, label, checked, onChange) {
      var row = el("label", "cf-check");
      var input = doc.createElement("input");
      input.type = "checkbox";
      input.value = value;
      input.checked = checked;
      input.addEventListener("change", function () { onChange(input.checked); });
      row.appendChild(input);
      row.appendChild(el("span", "", label));
      box.appendChild(row);
    }

    function drawConfig() {
      var members = st.room.members;
      var chosen = chosenPlayers().length;
      var signature = JSON.stringify([api.lang(), members.map(function (m) { return [m.id, m.displayName]; })]);
      var players = $("cf-players");
      if (players.getAttribute("data-drawn") !== signature) {
        players.setAttribute("data-drawn", signature);
        players.textContent = "";
        members.forEach(function (member) {
          checkbox(players, member.id, member.displayName, !st.excluded[member.id], function (on) {
            if (on) delete st.excluded[member.id];
            else st.excluded[member.id] = true;
            render();
          });
        });
      }
      var levels = $("cf-levels");
      if (levels.getAttribute("data-drawn") !== api.lang()) {
        levels.setAttribute("data-drawn", api.lang());
        levels.textContent = "";
        LEVELS.forEach(function (level) {
          var row = el("label", "cf-level");
          var input = doc.createElement("input");
          input.type = "radio";
          input.name = "cf-level";
          input.value = String(level);
          input.addEventListener("change", function () {
            if (input.checked) st.level = level;
          });
          var words = el("span", "cf-level-words");
          words.appendChild(el("strong", "", levelBadge(level)));
          words.appendChild(el("span", "sala-hint", t("level." + level + ".d")));
          row.appendChild(input);
          row.appendChild(words);
          levels.appendChild(row);
        });
      }
      var radios = levels.querySelectorAll("input");
      for (var i = 0; i < radios.length; i++) radios[i].checked = Number(radios[i].value) === st.level;
      var problem = chosen < MIN_PLAYERS ? "config.few" : chosen > MAX_PLAYERS ? "config.many" : null;
      text("cf-config-hint", problem ? t(problem) : t("config.hint", { n: chosen }));
      $("cf-start").disabled = !!problem || st.busy;
    }

    function deal() {
      command(null, {
        playerIds: chosenPlayers().map(function (m) { return m.id; }),
        level: st.level
      }, "config", function () { st.config = false; });
    }

    // ---- playing ------------------------------------------------------------

    function letters(word, count) {
      var strip = el("div", "cf-letters");
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", word.slice(0, count) || "—");
      for (var i = 0; i < word.length; i++) {
        strip.appendChild(el("span", "cf-letter" + (i < count ? " cf-letter--on" : ""), word.charAt(i)));
      }
      return strip;
    }

    function drawNews(match) {
      var last = match.last;
      // The result of a phrase is shown from its reveal until the next one is dealt.
      var visible = !!last && (match.phase === "REVEAL" || match.status === "FINISHED");
      show("cf-news", visible);
      if (!visible) return;
      var lines = [];
      var gained = last.yesIds.concat(last.lateIds);
      lines.push(gained.length ? t(gained.length === 1 ? "news.letter" : "news.letters", { names: names(gained) }) : t("news.none"));
      if (last.lateIds.length) lines.push(t("news.late", { names: names(last.lateIds) }));
      if (last.outIds.length) lines.push(t(last.outIds.length === 1 ? "news.outOne" : "news.out", { names: names(last.outIds) }));
      var list = $("cf-news-lines");
      var signature = JSON.stringify([api.lang(), lines]);
      if (list.getAttribute("data-drawn") === signature) return;
      list.setAttribute("data-drawn", signature);
      list.textContent = "";
      lines.forEach(function (line) { list.appendChild(el("li", "", line)); });
    }

    function drawChoices(match) {
      var answering = match.status === "PLAYING" && match.phase === "ANSWER" && match.you.playing && !match.you.out;
      var signature = JSON.stringify([api.lang(), match.id, match.phraseNumber, st.busy, answering ? match.you.answered : "x"]);
      if (signature === st.drawn) return;
      st.drawn = signature;
      var box = $("cf-choices");
      box.textContent = "";
      if (!answering) return;
      ["YES", "NO"].forEach(function (answer) {
        // `tile` is the site shell's opt-out for game pieces: without it siteShell.css shrinks every button to its own 14 px pill.
        var choice = button("tile cf-choice cf-choice--" + answer.toLowerCase(), t("answer." + answer), function () {
          command("answer", { seq: match.phraseNumber, answer: answer }, "play");
        });
        choice.setAttribute("data-answer", answer);
        choice.disabled = match.you.answered !== null || st.busy;
        if (match.you.answered === answer) choice.classList.add("cf-choice--mine");
        box.appendChild(choice);
      });
    }

    function drawNextLevels(match) {
      var picking = hosting() && match.status === "PLAYING" && match.phase === "REVEAL";
      show("cf-next-box", picking);
      if (!picking) return;
      if (st.pickedFor !== match.phraseNumber) {
        st.pickedFor = match.phraseNumber;
        st.nextLevel = match.level;
      }
      var box = $("cf-next-levels");
      var signature = JSON.stringify([api.lang(), match.phraseNumber, st.nextLevel]);
      if (box.getAttribute("data-drawn") === signature) return;
      box.setAttribute("data-drawn", signature);
      box.textContent = "";
      LEVELS.forEach(function (level) {
        // `tile` keeps the site shell from shrinking it, as with the two answers.
        var pick = button("tile cf-pick" + (st.nextLevel === level ? " cf-pick--on" : ""), levelBadge(level), function () {
          st.nextLevel = level;
          render();
        });
        pick.setAttribute("aria-pressed", String(st.nextLevel === level));
        pick.setAttribute("data-level", String(level));
        box.appendChild(pick);
      });
    }

    function drawTurn(match) {
      var answering = match.phase === "ANSWER";
      text("cf-progress", t("phrase.progress", { n: match.phraseNumber, total: match.phraseTotal }));
      text("cf-level", levelBadge(match.level));
      text("cf-phrase", match.phrase ? phraseText(match.phrase) : "");
      var say;
      if (!match.you.playing) say = t("say.watching");
      else if (match.you.out) say = t("say.out");
      else if (answering) say = match.you.answered ? t("say.answered", { answer: t("answer." + match.you.answered) }) : t("say.answer");
      else say = hosting() ? "" : t("say.wait");
      text("cf-say", say);
      show("cf-say", say !== "");
      show("cf-count", answering);
      text("cf-count", answering ? t("count", { n: match.answeredIds.length, total: match.answererCount }) : "");
      show("cf-reveal", answering && hosting());
      show("cf-next", !answering && hosting());
      $("cf-reveal").disabled = st.busy;
      $("cf-next").disabled = st.busy;
      drawClock();
      drawChoices(match);
      drawNextLevels(match);
      bringPhrase(match);
    }

    // A phrase has a clock running: a phone that was reading the letters further down is taken back to it, once.
    function bringPhrase(match) {
      if (match.phase !== "ANSWER" || !match.you.playing || match.you.out || match.you.answered !== null) return;
      var key = match.id + ":" + match.phraseNumber;
      if (st.broughtUp === key) return;
      st.broughtUp = key;
      var card = $("cf-phrase-card");
      if (card.scrollIntoView) card.scrollIntoView({ block: "nearest" });
    }

    function drawFinal(match) {
      var names_ = names(match.winnerIds);
      text("cf-winner", match.tie ? t("final.tie") : t(match.winnerIds.length === 1 ? "final.winner" : "final.winners", { names: names_ }));
      text("cf-reason", t("final." + match.endReason, { total: match.phraseTotal }));
      var out = match.players.filter(function (p) { return p.out; }).map(function (p) { return p.displayName; });
      show("cf-final-out", out.length > 0);
      text("cf-final-out", out.length ? t("final.out", { names: out.join(", ") }) : "");
      show("cf-final-top", !!match.topPhrase);
      text("cf-final-top", match.topPhrase ? t("final.top", { n: match.topPhrase.count, phrase: phraseText(match.topPhrase.phrase) }) : "");
      show("cf-again", hosting());
      show("cf-final-wait", !hosting());
    }

    function drawSeats(match) {
      text("cf-table-title", t("table.title", { n: match.players.length }));
      var answered = match.status === "PLAYING" && match.phase === "ANSWER" ? match.answeredIds : [];
      var signature = JSON.stringify([api.lang(), match.players, answered]);
      var list = $("cf-seats");
      if (list.getAttribute("data-drawn") === signature) return;
      list.setAttribute("data-drawn", signature);
      list.textContent = "";
      match.players.forEach(function (player) {
        var item = el("li");
        var row = el("div", "sala-member-row");
        row.appendChild(el("span", "sala-member-name" + (player.out ? " cf-gone" : ""), player.displayName));
        if (player.out) row.appendChild(el("span", "sala-badge", t("table.out")));
        if (answered.indexOf(player.id) !== -1) row.appendChild(el("span", "cf-answered", "✓ " + t("table.answered")));
        item.appendChild(row);
        item.appendChild(letters(match.word, player.letters));
        list.appendChild(item);
      });
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && st.room.match.game !== "CONFESIONES" ? st.room.match.status : null;
      show("confesiones", other !== "SETUP" && other !== "PLAYING");
      if (!hosting()) st.config = false;
      var finished = !!match && match.status === "FINISHED";

      show("cf-idle", !match && !st.config);
      show("cf-prepare", hosting());
      show("cf-config", st.config);
      if (st.config) drawConfig();
      show("cf-match", !!match && !(finished && st.config));
      if (match) {
        show("cf-phrase-card", !finished);
        show("cf-final", finished);
        show("cf-cancel-match", !finished && hosting());
        drawNews(match);
        if (finished) drawFinal(match);
        else drawTurn(match);
        drawSeats(match);
      }
      drawErrors();
    }

    function reset() {
      if (ticker) root.clearInterval(ticker);
      ticker = null;
      st = blank();
      ["cf-players", "cf-levels", "cf-choices", "cf-seats", "cf-news-lines", "cf-next-levels"].forEach(function (id) {
        $(id).textContent = "";
        $(id).removeAttribute("data-drawn");
      });
      $("confesiones").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    function openConfig() {
      st.config = true;
      st.errors = {};
      $("cf-players").removeAttribute("data-drawn");
      $("cf-levels").removeAttribute("data-drawn");
      render();
    }

    $("cf-prepare").addEventListener("click", openConfig);
    $("cf-again").addEventListener("click", openConfig);
    $("cf-config-close").addEventListener("click", function () {
      st.config = false;
      st.errors = {};
      render();
    });
    $("cf-config").addEventListener("submit", function (event) {
      event.preventDefault();
      deal();
    });
    $("cf-reveal").addEventListener("click", function () {
      if (!st.match) return;
      var seq = st.match.phraseNumber;
      confirm("confirm.reveal", {}, function () { command("reveal", { seq: seq }, "play"); });
    });
    $("cf-next").addEventListener("click", function () {
      if (!st.match) return;
      command("next", { seq: st.match.phraseNumber, level: st.nextLevel === null ? st.match.level : st.nextLevel }, "play");
    });
    $("cf-cancel-match").addEventListener("click", function () {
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

  root.UrbanoConfesiones = { create: create, strings: STRINGS };
})(window);
