// URBANO Impostor — the game's screens: preparing a match, your secret card, the vote, the last guess and the result
// (rules in Product/Impostor_Minigame.md).
//
// This file owns the game; sala.js owns the room and gives this file only what it needs (UrbanoImpostor.create). Every rule is the
// server's: these screens show what the server's view says and send commands that name the match.
//
// A person's card is secret (IR-18): it is written into the page only while they hold it, and the server never sends an impostor the
// word. The rest of the screen is the same for everybody, so a glance at a neighbour's phone says nothing. Everything typed by a person
// reaches the page through textContent, never as markup.
(function (root) {
  "use strict";

  var CATEGORIES = ["FOOD", "PLACES", "ANIMALS", "HOME", "JOBS", "HONDURAS"];
  var MIN_PLAYERS = 3;
  var MAX_PLAYERS = 20;

  var STRINGS = {
    es: {
      name: "URBANO Impostor",
      cancel: "Cancelar",
      "idle.lead": "Todos ven la misma palabra menos el impostor. Se juega hablando y votando, de 3 a 20 personas.",
      "idle.prepare": "Preparar partida",
      "config.title": "Preparar Impostor",
      "config.players": "¿Quiénes juegan?",
      "config.impostors": "Impostores",
      "config.categories": "Categorías de palabras",
      "config.start": "Empezar partida",
      "config.lives": "{n} personas: el grupo tiene {lives} vidas.",
      "config.life": "{n} personas: el grupo tiene 1 vida. El primer error termina la partida.",
      "config.few": "Se necesitan al menos 3 personas.",
      "config.many": "Juegan hasta 20 personas.",
      "config.category": "Elegí al menos una categoría.",
      "category.FOOD": "Comida",
      "category.PLACES": "Lugares",
      "category.ANIMALS": "Animales",
      "category.HOME": "Cosas de la casa",
      "category.JOBS": "Oficios",
      "category.HONDURAS": "Honduras",
      "card.category": "Categoría: {category}",
      "card.hold": "Mantené presionado para ver tu carta",
      "card.word": "La palabra es: {word}",
      "card.impostor": "Sos el impostor. Disimulá.",
      "card.watching": "No estás en esta partida.",
      lives: "Vidas del grupo: {left} de {total}",
      "headline.clues": "Vuelta {round}. Empieza {name}.",
      "headline.cluesYou": "Vuelta {round}. Empezás vos.",
      "headline.vote": "¿Quién es el impostor?",
      "headline.runoff": "Desempate",
      "headline.guess": "Última oportunidad",
      "say.clues": "Por turnos, cada quien dice en voz alta una sola palabra sobre la palabra secreta. Después discutan quién les suena raro.",
      "say.vote": "Tocá un nombre. El voto es secreto y no se cambia.",
      "say.voted": "Votaste por {name}. Esperando a los demás.",
      "say.out": "Quedaste fuera. Podés mirar, sin decir palabras ni votar.",
      "say.guessing": "{name} era el último impostor y está adivinando la palabra.",
      "say.guess": "Te atraparon. Si adivinás la palabra, ganás.",
      "vote.open": "Votar",
      "vote.count": "Votaron {n} de {total}.",
      "vote.close": "Cerrar la votación con los votos que hay",
      "guess.skip": "Saltar la adivinanza",
      "news.runoff": "Empate entre {names}. Voten otra vez, solo entre ellos.",
      "news.tie": "Empate otra vez: nadie sale y el grupo pierde una vida.",
      "news.innocent": "Salió {name}. Era inocente: el grupo pierde una vida.",
      "news.impostor": "Salió {name}. ¡Era impostor!",
      "news.more": "Quedan {n} impostores.",
      "news.oneMore": "Queda 1 impostor.",
      "news.ballots": "Quién votó por quién",
      "news.ballot": "{voter} → {target}",
      "final.GROUP": "¡Ganó el grupo!",
      "final.IMPOSTORS": "¡Ganaron los impostores!",
      "final.IMPOSTOR": "¡Ganó el impostor!",
      "final.NO_LIVES": "Al grupo se le acabaron las vidas.",
      "final.GUESSED": "El último impostor adivinó la palabra.",
      "final.WRONG_GUESS": "No adivinó la palabra: eligió «{word}».",
      "final.GUESS_SKIPPED": "Se saltó la adivinanza.",
      "final.word": "La palabra era: {word}",
      "final.one": "El impostor era {names}.",
      "final.several": "Los impostores eran {names}.",
      "final.again": "Otra ronda",
      "final.wait": "Esperando que preparen otra partida.",
      "table.title": "En la partida ({n})",
      "table.out": "fuera",
      "table.impostor": "impostor",
      "table.voted": "votó",
      "match.cancel": "Cancelar partida",
      "confirm.vote.title": "¿Votar por {name}?",
      "confirm.vote.body": "El voto no se puede cambiar.",
      "confirm.vote.ok": "Votar",
      "confirm.close.title": "¿Cerrar la votación?",
      "confirm.close.body": "Se cuentan solo los votos que ya llegaron.",
      "confirm.close.ok": "Cerrar votación",
      "confirm.guess.title": "¿Es «{word}»?",
      "confirm.guess.body": "Solo tenés un intento.",
      "confirm.guess.ok": "Adivinar",
      "confirm.skip.title": "¿Saltar la adivinanza?",
      "confirm.skip.body": "Gana el grupo. Hacelo solo si no puede adivinar.",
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
      "err.INVALID_PLAYERS": "Cambió quién está en la sala. Revisá la lista.",
      "err.INVALID_CONFIG": "Revisá los ajustes de la partida.",
      "err.ALREADY_VOTED": "Tu voto ya quedó.",
      "err.NO_VOTES": "Todavía no ha votado nadie.",
      "err.WRONG_PHASE": "La partida cambió justo ahora. Intentá de nuevo.",
      "err.INVALID_VOTE": "La partida cambió justo ahora. Intentá de nuevo.",
      "err.PLAYER_OUT": "Quedaste fuera: ya no podés votar.",
      "err.UNEXPECTED": "Algo salió mal. Intentá de nuevo."
    },
    en: {
      name: "URBANO Impostor",
      cancel: "Cancel",
      "idle.lead": "Everyone sees the same word except the impostor. Played by talking and voting, by 3 to 20 people.",
      "idle.prepare": "Prepare a game",
      "config.title": "Prepare Impostor",
      "config.players": "Who is playing?",
      "config.impostors": "Impostors",
      "config.categories": "Word categories",
      "config.start": "Start the game",
      "config.lives": "{n} people: the group has {lives} lives.",
      "config.life": "{n} people: the group has 1 life. The first mistake ends the game.",
      "config.few": "At least 3 people are needed.",
      "config.many": "Up to 20 people can play.",
      "config.category": "Choose at least one category.",
      "category.FOOD": "Food",
      "category.PLACES": "Places",
      "category.ANIMALS": "Animals",
      "category.HOME": "Things at home",
      "category.JOBS": "Jobs",
      "category.HONDURAS": "Honduras",
      "card.category": "Category: {category}",
      "card.hold": "Press and hold to see your card",
      "card.word": "The word is: {word}",
      "card.impostor": "You are the impostor. Blend in.",
      "card.watching": "You are not in this game.",
      lives: "Group lives: {left} of {total}",
      "headline.clues": "Round {round}. {name} starts.",
      "headline.cluesYou": "Round {round}. You start.",
      "headline.vote": "Who is the impostor?",
      "headline.runoff": "Tie-break",
      "headline.guess": "Last chance",
      "say.clues": "In turns, each one says a single word aloud about the secret word. Then talk about who sounds odd.",
      "say.vote": "Tap a name. Your vote is secret and cannot be changed.",
      "say.voted": "You voted for {name}. Waiting for the others.",
      "say.out": "You are out. You can watch, without saying words or voting.",
      "say.guessing": "{name} was the last impostor and is guessing the word.",
      "say.guess": "They caught you. Guess the word and you win.",
      "vote.open": "Vote",
      "vote.count": "{n} of {total} have voted.",
      "vote.close": "Close the vote with what has arrived",
      "guess.skip": "Skip the guess",
      "news.runoff": "A tie between {names}. Vote again, only between them.",
      "news.tie": "Tied again: nobody leaves and the group loses a life.",
      "news.innocent": "{name} is out. They were innocent: the group loses a life.",
      "news.impostor": "{name} is out. They were an impostor!",
      "news.more": "{n} impostors left.",
      "news.oneMore": "1 impostor left.",
      "news.ballots": "Who voted for whom",
      "news.ballot": "{voter} → {target}",
      "final.GROUP": "The group wins!",
      "final.IMPOSTORS": "The impostors win!",
      "final.IMPOSTOR": "The impostor wins!",
      "final.NO_LIVES": "The group ran out of lives.",
      "final.GUESSED": "The last impostor guessed the word.",
      "final.WRONG_GUESS": "They did not guess the word: they chose “{word}”.",
      "final.GUESS_SKIPPED": "The guess was skipped.",
      "final.word": "The word was: {word}",
      "final.one": "The impostor was {names}.",
      "final.several": "The impostors were {names}.",
      "final.again": "Another round",
      "final.wait": "Waiting for another game to be set up.",
      "table.title": "In the game ({n})",
      "table.out": "out",
      "table.impostor": "impostor",
      "table.voted": "voted",
      "match.cancel": "Cancel the game",
      "confirm.vote.title": "Vote for {name}?",
      "confirm.vote.body": "A vote cannot be changed.",
      "confirm.vote.ok": "Vote",
      "confirm.close.title": "Close the vote?",
      "confirm.close.body": "Only the votes that have arrived are counted.",
      "confirm.close.ok": "Close the vote",
      "confirm.guess.title": "Is it “{word}”?",
      "confirm.guess.body": "You only get one try.",
      "confirm.guess.ok": "Guess",
      "confirm.skip.title": "Skip the guess?",
      "confirm.skip.body": "The group wins. Do it only if they cannot guess.",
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
      "err.INVALID_PLAYERS": "Who is in the room changed. Check the list.",
      "err.INVALID_CONFIG": "Check the game settings.",
      "err.ALREADY_VOTED": "Your vote is already in.",
      "err.NO_VOTES": "Nobody has voted yet.",
      "err.WRONG_PHASE": "The game changed just now. Try again.",
      "err.INVALID_VOTE": "The game changed just now. Try again.",
      "err.PLAYER_OUT": "You are out: you can no longer vote.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  /** The same two numbers the server uses (IR-4, IR-5); the server has the last word. */
  function maxImpostors(players) {
    return Math.max(1, Math.floor(players / 5));
  }

  function groupLives(players) {
    return Math.ceil(players / 5);
  }

  /** api: the same one sala.js gives every game (see papelitos.js). */
  function create(api) {
    var doc = root.document;
    var st = blank();
    var holding = false;

    function blank() {
      return {
        token: null,
        room: null,
        match: null,
        generation: 0, // bumped around every command, so a read that left before it cannot undo it
        busy: false,
        config: false,
        excluded: {}, // member ids left out of the last match this phone prepared
        count: 1,
        categories: CATEGORIES.slice(),
        errors: {},
        drawn: "" // what the buttons currently show, so a poll does not take one from under a finger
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
      var nodes = doc.querySelectorAll("[data-im]");
      for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-im"));
    }

    function word(value) {
      return value[api.lang()] || value.es;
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
      ["config", "play"].forEach(function (place) {
        var key = st.errors[place];
        var node = $("im-error-" + place);
        node.textContent = key ? t(key) : "";
        node.hidden = !key;
      });
    }

    /** name null: deal a new match. */
    function command(name, body, place, after) {
      if (st.busy || !st.token) return Promise.resolve();
      var token = st.token;
      var path = "/api/party/impostor";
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
      return api.request("POST", path, { token: token, body: body }).then(function (result) {
        if (token !== st.token) return;
        st.busy = false;
        st.generation += 1;
        api.invalidate();
        if (result.status === 401) return api.seatLost(token);
        if (result.status === 200 || result.status === 201) {
          take(result.json.match);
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
      var mine = room.match && room.match.game === "IMPOSTOR";
      if (!mine || (room.match.status !== "PLAYING" && room.match.status !== "FINISHED")) {
        if (!st.busy) take(null);
        render();
        return Promise.resolve();
      }
      var generation = st.generation;
      return api.request("GET", "/api/party/impostor", { token: token }).then(function (result) {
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
        hideSecret();
        if (match) {
          st.config = false;
          st.count = match.impostorCount;
          st.categories = match.categoryIds.slice();
        }
      }
      st.match = match && match.status !== "CANCELLED" ? match : null;
    }

    // ---- preparing a match --------------------------------------------------

    function chosenPlayers() {
      return st.room.members.filter(function (m) { return !st.excluded[m.id]; });
    }

    function checkbox(box, value, label, checked, onChange) {
      var row = el("label", "im-check");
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
      var players = $("im-players");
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
      var categories = $("im-categories");
      if (categories.getAttribute("data-drawn") !== api.lang()) {
        categories.setAttribute("data-drawn", api.lang());
        categories.textContent = "";
        CATEGORIES.forEach(function (id) {
          checkbox(categories, id, t("category." + id), st.categories.indexOf(id) !== -1, function (on) {
            st.categories = CATEGORIES.filter(function (other) {
              return other === id ? on : st.categories.indexOf(other) !== -1;
            });
            render();
          });
        });
      }
      var most = maxImpostors(Math.min(chosen, MAX_PLAYERS));
      if (st.count > most) st.count = most;
      var select = $("im-count");
      if (select.options.length !== most) {
        select.textContent = "";
        for (var n = 1; n <= most; n++) {
          var option = doc.createElement("option");
          option.value = String(n);
          option.textContent = String(n);
          select.appendChild(option);
        }
      }
      select.value = String(st.count);
      var problem = chosen < MIN_PLAYERS ? "config.few" : chosen > MAX_PLAYERS ? "config.many" : st.categories.length === 0 ? "config.category" : null;
      var lives = groupLives(chosen);
      text("im-lives-hint", problem ? t(problem) : t(lives === 1 ? "config.life" : "config.lives", { n: chosen, lives: lives }));
      $("im-start").disabled = !!problem || st.busy;
    }

    function deal() {
      command(null, {
        playerIds: chosenPlayers().map(function (m) { return m.id; }),
        impostorCount: st.count,
        categories: st.categories
      }, "config", function () { st.config = false; });
    }

    // ---- your card -----------------------------------------------------------

    function cardText() {
      var match = st.match;
      if (!match.you.playing) return t("card.watching");
      if (match.you.impostor) return t("card.impostor");
      return t("card.word", { word: word(match.word) });
    }

    /** The card is in the page only while it is held. */
    function drawSecret() {
      var open = holding && !!st.match;
      text("im-secret-text", open ? cardText() : t("card.hold"));
      $("im-secret").classList.toggle("im-secret--open", open);
      $("im-secret").setAttribute("aria-pressed", String(open));
    }

    function hold() {
      holding = true;
      drawSecret();
    }

    function hideSecret() {
      holding = false;
      drawSecret();
    }

    // ---- playing ------------------------------------------------------------

    function drawNews() {
      var match = st.match;
      var last = match.last;
      show("im-news", !!last);
      if (!last) return;
      var line;
      if (last.runoffNext) line = t("news.runoff", { names: names(last.topIds) });
      else if (!last.outId) line = t("news.tie");
      else if (!last.wasImpostor) line = t("news.innocent", { name: playerName(last.outId) });
      else {
        line = t("news.impostor", { name: playerName(last.outId) });
        if (match.impostorsLeft === 1) line += " " + t("news.oneMore");
        else if (match.impostorsLeft > 1) line += " " + t("news.more", { n: match.impostorsLeft });
      }
      text("im-news-text", line);
      var list = $("im-ballot-list");
      var signature = JSON.stringify([api.lang(), last.seq]);
      if (list.getAttribute("data-drawn") === signature) return;
      list.setAttribute("data-drawn", signature);
      list.textContent = "";
      Object.keys(last.ballots).forEach(function (voter) {
        list.appendChild(el("li", "", t("news.ballot", { voter: playerName(voter), target: playerName(last.ballots[voter]) })));
      });
    }

    function drawChoices(match) {
      var vote = match.phase === "VOTE" ? match.vote : null;
      var guess = match.phase === "GUESS" && match.guess && match.guess.isYou ? match.guess : null;
      var voting = !!vote && match.you.playing && !match.you.out;
      var signature = JSON.stringify([
        api.lang(), match.id, st.busy,
        voting ? [vote.seq, vote.yourVote] : null,
        guess ? guess.options.map(function (o) { return o.id; }) : null
      ]);
      if (signature === st.drawn) return;
      st.drawn = signature;
      var box = $("im-choices");
      box.textContent = "";
      if (voting) {
        vote.candidateIds.forEach(function (id) {
          if (id === match.you.memberId) return;
          var choice = button("im-choice", playerName(id), function () {
            var seq = vote.seq;
            confirm("confirm.vote", { name: playerName(id) }, function () {
              command("vote", { voteSeq: seq, targetId: id }, "play");
            });
          });
          choice.setAttribute("data-player", id);
          choice.disabled = vote.yourVote !== null || st.busy;
          if (vote.yourVote === id) choice.classList.add("im-choice--mine");
          box.appendChild(choice);
        });
      }
      if (guess) {
        guess.options.forEach(function (option) {
          var choice = button("im-choice", word(option), function () {
            confirm("confirm.guess", { word: word(option) }, function () {
              command("guess", { wordId: option.id }, "play");
            });
          });
          choice.setAttribute("data-word", option.id);
          choice.disabled = st.busy;
          box.appendChild(choice);
        });
      }
    }

    function drawTurn(match) {
      var vote = match.phase === "VOTE" ? match.vote : null;
      var guessing = match.phase === "GUESS" ? match.guess : null;
      text("im-lives", t("lives", { left: match.livesLeft, total: match.livesTotal }));
      var headline, say;
      if (vote) {
        headline = t(vote.runoff ? "headline.runoff" : "headline.vote");
        say = match.you.out ? t("say.out") : vote.yourVote ? t("say.voted", { name: playerName(vote.yourVote) }) : match.you.playing ? t("say.vote") : "";
      } else if (guessing) {
        headline = t("headline.guess");
        say = guessing.isYou ? t("say.guess") : t("say.guessing", { name: playerName(guessing.guesserId) });
      } else {
        headline = match.starterId === match.you.memberId
          ? t("headline.cluesYou", { round: match.round })
          : t("headline.clues", { round: match.round, name: playerName(match.starterId) });
        say = match.you.out ? t("say.out") : t("say.clues");
      }
      text("im-headline", headline);
      text("im-say", say);
      show("im-open-vote", !vote && !guessing && hosting());
      text("im-vote-count", vote ? t("vote.count", { n: vote.votedIds.length, total: vote.voterCount }) : "");
      show("im-vote-count", !!vote);
      show("im-close-vote", !!vote && hosting() && vote.votedIds.length > 0);
      show("im-skip-guess", !!guessing && hosting());
      $("im-open-vote").disabled = st.busy;
      drawChoices(match);
    }

    function drawFinal(match) {
      var alone = match.impostorCount === 1;
      text("im-winner", t(match.winner === "GROUP" ? "final.GROUP" : alone ? "final.IMPOSTOR" : "final.IMPOSTORS"));
      text("im-reason", t("final." + match.endReason, { word: match.guessedWord ? word(match.guessedWord) : "" }));
      text("im-final-word", t("final.word", { word: word(match.word) }));
      var spies = match.players.filter(function (p) { return p.impostor; }).map(function (p) { return p.displayName; });
      text("im-final-impostors", t(spies.length === 1 ? "final.one" : "final.several", { names: spies.join(", ") }));
      show("im-again", hosting());
      show("im-final-wait", !hosting());
    }

    function drawSeats(match) {
      text("im-table-title", t("table.title", { n: match.players.length }));
      var voted = match.vote ? match.vote.votedIds : [];
      var signature = JSON.stringify([api.lang(), match.players, voted]);
      var list = $("im-seats");
      if (list.getAttribute("data-drawn") === signature) return;
      list.setAttribute("data-drawn", signature);
      list.textContent = "";
      match.players.forEach(function (player) {
        var item = el("li");
        var row = el("div", "sala-member-row");
        row.appendChild(el("span", "sala-member-name" + (player.out ? " im-gone" : ""), player.displayName));
        if (player.out) row.appendChild(el("span", "sala-badge", t("table.out")));
        if (player.impostor) row.appendChild(el("span", "sala-badge sala-badge--you", t("table.impostor")));
        if (voted.indexOf(player.id) !== -1) row.appendChild(el("span", "im-voted", "✓ " + t("table.voted")));
        item.appendChild(row);
        list.appendChild(item);
      });
    }

    function render() {
      if (!st.room) return;
      translate();
      var match = st.match;
      // While another game is being set up or played, this one is not offered.
      var other = st.room.match && st.room.match.game !== "IMPOSTOR" ? st.room.match.status : null;
      show("impostor", other !== "SETUP" && other !== "PLAYING");
      if (!hosting()) st.config = false;
      var finished = !!match && match.status === "FINISHED";

      show("im-idle", !match && !st.config);
      show("im-prepare", hosting());
      show("im-config", st.config);
      if (st.config) drawConfig();
      show("im-match", !!match && !(finished && st.config));
      if (match) {
        show("im-card", !finished);
        show("im-turn", !finished);
        show("im-final", finished);
        show("im-cancel-match", !finished && hosting());
        drawNews();
        if (finished) {
          hideSecret();
          drawFinal(match);
        } else {
          text("im-category", t("card.category", { category: t("category." + match.categoryId) }));
          drawSecret();
          drawTurn(match);
        }
        drawSeats(match);
      }
      drawErrors();
    }

    function reset() {
      st = blank();
      hideSecret();
      ["im-players", "im-categories", "im-choices", "im-seats", "im-ballot-list"].forEach(function (id) {
        $(id).textContent = "";
        $(id).removeAttribute("data-drawn");
      });
      $("impostor").hidden = true;
    }

    // ---- buttons -----------------------------------------------------------

    function openConfig() {
      st.config = true;
      st.errors = {};
      $("im-players").removeAttribute("data-drawn");
      $("im-categories").removeAttribute("data-drawn");
      render();
    }

    $("im-prepare").addEventListener("click", openConfig);
    $("im-again").addEventListener("click", openConfig);
    $("im-config-close").addEventListener("click", function () {
      st.config = false;
      st.errors = {};
      render();
    });
    $("im-count").addEventListener("change", function () {
      st.count = Number($("im-count").value);
    });
    $("im-config").addEventListener("submit", function (event) {
      event.preventDefault();
      deal();
    });

    var secret = $("im-secret");
    secret.addEventListener("pointerdown", hold);
    ["pointerup", "pointercancel", "pointerleave", "blur"].forEach(function (name) {
      secret.addEventListener(name, hideSecret);
    });
    secret.addEventListener("contextmenu", function (event) { event.preventDefault(); });
    secret.addEventListener("keydown", function (event) {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        hold();
      }
    });
    secret.addEventListener("keyup", function (event) {
      if (event.key === " " || event.key === "Enter") hideSecret();
    });
    doc.addEventListener("visibilitychange", hideSecret);

    $("im-open-vote").addEventListener("click", function () {
      if (st.match) command("open-vote", { round: st.match.round }, "play");
    });
    $("im-close-vote").addEventListener("click", function () {
      if (!st.match || !st.match.vote) return;
      var seq = st.match.vote.seq;
      confirm("confirm.close", {}, function () { command("close-vote", { voteSeq: seq }, "play"); });
    });
    $("im-skip-guess").addEventListener("click", function () {
      confirm("confirm.skip", {}, function () { command("skip-guess", {}, "play"); });
    });
    $("im-cancel-match").addEventListener("click", function () {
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

  root.UrbanoImpostor = { create: create, strings: STRINGS };
})(window);
