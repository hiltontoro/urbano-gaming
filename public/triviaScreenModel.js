// TRIVIA-PRESENTATION-INTEGRATION-001 — the pure part of the public screen: what is on screen for the server's answer and
// the presenter's local position, and what each presenter action changes. No DOM, no network, no timers. The layout is the
// approved TRIVIA-PRESENTATION-002 one; the facts are the server's.
//
// The presenter's actions only move what this screen shows (a page of names, a page of a long text, the places after a
// reveal, the steps of a finished match's ceremony). They never send anything: the match itself is moved only from the
// manager's page.
(function (root) {
  "use strict";

  // How much one screen holds at a size meant to be read across a room: layout numbers, not limits of the game.
  var NAMES_PER_PAGE = 9; // the lobby: three rows of three
  var TOP_ROWS = 7; // the table of places
  var LIST_ROWS = 14; // the full list: two columns of seven

  /** Names one podium column can hold; with a single column there is twice the width. */
  function podiumNameLimit(columns) {
    return columns === 1 ? 8 : 4;
  }

  /** One page of a list. The page number wraps, so a rotation can keep counting. */
  function pageOf(items, size, page) {
    var pages = Math.max(1, Math.ceil(items.length / size));
    var index = (((Number.isInteger(page) ? page : 0) % pages) + pages) % pages;
    var start = index * size;
    return { items: items.slice(start, start + size), page: index, pages: pages, from: items.length ? start + 1 : 0, to: Math.min(items.length, start + size), total: items.length };
  }

  /**
   * The first places of a long table, in at most `capacity` rows. A shared place is listed whole or counted whole: when the
   * people who share it do not all fit, one row says how many they are, so none of them is picked over another.
   */
  function topPlaces(standings, capacity) {
    var room = capacity || TOP_ROWS;
    var rows = [];
    for (var i = 0; i < standings.length && rows.length < room; ) {
      var end = i;
      while (end < standings.length && standings[end].rank === standings[i].rank) end += 1;
      var level = standings.slice(i, end);
      if (level.length <= room - rows.length) level.forEach(function (s) { rows.push({ kind: "player", source: s }); });
      else rows.push({ kind: "group", rank: level[0].rank, score: level[0].score, count: level.length });
      i = end;
    }
    return rows;
  }

  /** The places 1–3 that someone holds, best first, each with everyone who shares it. A score of zero holds its place too. */
  function podiumGroups(standings) {
    return [1, 2, 3]
      .map(function (place) { return { place: place, players: standings.filter(function (s) { return s.rank === place; }) }; })
      .filter(function (g) { return g.players.length > 0; });
  }

  /** The steps of a finished match, in order. Podium places are presented from the lowest held place up to the first. */
  function endingSteps(standings) {
    var places = podiumGroups(standings).map(function (g) { return "podio-" + g.place; }).reverse();
    var ceremony = places.length > 0 ? ["podio-intro"].concat(places, ["celebracion"]) : [];
    return ["resumen"].concat(ceremony, ["clasificacion", "entre"]);
  }

  var CEREMONY = { "podio-intro": true, "podio-1": true, "podio-2": true, "podio-3": true, celebracion: true };

  // ---- the presenter's position ----------------------------------------------------------------------------------------------

  /** Nothing chosen yet: first pages, no full list. */
  function initialLocal(saved) {
    var ending = saved && typeof saved === "object" && typeof saved.key === "string" && typeof saved.step === "string"
      ? { key: saved.key, step: saved.step, done: saved.done === true }
      : null;
    return { ending: ending, places: null, namesPage: 0, list: null, textPage: 0, on: "" };
  }

  /** The identity of what the server shows: when it changes, local pages start over. */
  function serverId(data) {
    if (!data) return "";
    if (data.scene === "LOBBY") return "LOBBY:" + data.lobby.key;
    if (data.scene === "LIVE") return "LIVE:" + data.live.key + ":" + (data.live.question ? data.live.question.ordinal : 0) + ":" + (data.live.phase === "REVEALED" ? "R" : "Q");
    if (data.scene === "FINAL") return "FINAL:" + data.final.key;
    if (data.scene === "INTERRUPTED") return "INTERRUPTED:" + data.match.key;
    return data.scene;
  }

  /** Called with every server answer: it keeps the local position only while it still refers to what the server shows. */
  function follow(local, data) {
    var id = serverId(data);
    var next = Object.assign({}, local);
    if (id !== local.on) {
      next.on = id;
      next.places = null;
      next.namesPage = 0;
      next.list = null;
      next.textPage = 0;
    }
    if (data && data.scene === "FINAL") {
      var steps = endingSteps(data.final.standings);
      if (!next.ending || next.ending.key !== data.final.key) next.ending = { key: data.final.key, step: "resumen", done: false };
      else if (steps.indexOf(next.ending.step) < 0) next.ending = { key: data.final.key, step: "resumen", done: false };
    }
    return next;
  }

  // ---- what is on screen ------------------------------------------------------------------------------------------------------

  var person = function (p) { return { name: p.name, badge: p.badge }; };
  var ranked = function (s) { return { name: s.name, badge: s.badge, score: s.score, rank: s.rank }; };
  var anyBadge = function (people) { return people.some(function (p) { return p.badge === "URBANO_ACCOUNT" || p.badge === "GUEST"; }); };

  /** A table of places: its first places, or one page of everyone when the presenter asks for the full list. */
  function table(standings, local, rowOf) {
    var top = topPlaces(standings);
    var named = top.filter(function (r) { return r.kind === "player"; }).length;
    var facts = { playerCount: standings.length, more: named < standings.length, legend: anyBadge(standings) };
    if (local.list !== null && facts.more) {
      var page = pageOf(standings.map(ranked), LIST_ROWS, local.list);
      return Object.assign(facts, { list: true, rows: page.items, page: page.page, pages: page.pages });
    }
    return Object.assign(facts, {
      list: false,
      rows: top.map(function (r) { return r.kind === "group" ? r : Object.assign({ kind: "player" }, rowOf(r.source)); }),
    });
  }

  function lobbyScreen(lobby, local, joinUrl) {
    var names = pageOf(lobby.players.map(person), NAMES_PER_PAGE, local.namesPage);
    return {
      scene: "lobby",
      id: "lobby:" + lobby.key,
      matchNumber: lobby.number,
      code: lobby.roomCode,
      joinUrl: joinUrl(lobby.roomCode),
      players: names.items,
      playerCount: names.total,
      page: names.page,
      pages: names.pages,
      from: names.from,
      to: names.to,
      legend: anyBadge(lobby.players),
    };
  }

  function placesAfterReveal(live, local) {
    var standings = live.standings;
    // the table as it stood before this question, to move each row from where it was
    var before = standings.some(function (s) { return s.previousOrder === null; })
      ? null
      : standings.slice().sort(function (a, b) { return a.previousOrder - b.previousOrder; })
          .map(function (s) { return { rank: s.previousRank, score: s.score - s.gained, source: s }; });
    var topBefore = before ? topPlaces(before) : null;
    return table(standings, local, function (s) {
      var row = -1;
      if (topBefore) {
        row = topBefore.findIndex(function (b) { return b.kind === "player" && b.source.source === s; });
      }
      // someone who was not named in the table before comes in from below it
      return Object.assign(ranked(s), { gained: s.gained, previousRank: s.previousRank, previousIndex: topBefore ? (row >= 0 ? row : TOP_ROWS) : null });
    });
  }

  function liveScreen(live, local) {
    var base = { matchNumber: live.number, playerCount: live.playerCount };
    if (live.phase === "STARTING") {
      return Object.assign(base, { scene: "inicio", id: "inicio:" + live.key, questionCount: live.questionCount });
    }
    var q = live.question;
    var question = {
      number: q.ordinal, total: live.questionCount, prompt: q.prompt, options: q.options.slice(), points: q.points,
      trueFalse: q.options.length === 2, textPage: local.textPage,
    };
    if (live.phase !== "REVEALED") {
      return Object.assign(base, question, { scene: "pregunta", id: "pregunta:" + live.key + ":" + q.ordinal, answered: live.answered, closed: live.phase === "CLOSED" });
    }
    if (local.places !== q.ordinal) {
      var r = live.reveal;
      return Object.assign(base, question, {
        scene: "reveal", id: "reveal:" + live.key + ":" + q.ordinal, correctOptionIndex: r.correctOptionIndex,
        counts: r.counts.slice(), noAnswer: r.noAnswer, answered: live.playerCount - r.noAnswer,
      });
    }
    return Object.assign(base, { scene: "posiciones", id: "posiciones:" + live.key + ":" + q.ordinal, number: q.ordinal, total: live.questionCount }, placesAfterReveal(live, local));
  }

  function finalScreen(data, local, joinUrl) {
    var final = data.final;
    var step = local.ending.step;
    var base = { matchNumber: final.number, id: step + ":" + final.key };
    if (local.ending.done) {
      if (data.next) return Object.assign(lobbyScreen(data.next, local, joinUrl), { afterCeremony: true });
      step = "entre";
    }
    if (step === "resumen") {
      return Object.assign(base, { scene: "resumen", questionCount: final.questionCount, playerCount: final.playerCount, correctAnswers: final.correctAnswers, sentAnswers: final.sentAnswers, podium: endingSteps(final.standings).length > 3 });
    }
    if (step === "podio-intro") return Object.assign(base, { scene: "podio-intro" });
    if (step === "celebracion" || step.indexOf("podio-") === 0) {
      var current = step === "celebracion" ? 1 : Number(step.slice("podio-".length));
      var groups = podiumGroups(final.standings);
      var limit = podiumNameLimit(groups.length);
      return Object.assign(base, {
        scene: step === "celebracion" ? "celebracion" : "podio",
        current: current,
        groups: groups.map(function (g) {
          // before a place is presented, nobody who holds it is named
          if (g.place < current) return { place: g.place, hidden: true };
          // too many to name at a readable size: the podium says how many, and the final table can list every one
          var many = g.players.length > limit;
          return { place: g.place, hidden: false, score: g.players[0].score, count: g.players.length, many: many, players: many ? [] : g.players.map(ranked) };
        }),
      });
    }
    if (step === "clasificacion") return Object.assign(base, { scene: "clasificacion" }, table(final.standings, local, ranked));
    return Object.assign(base, { scene: "entre", nextNumber: data.next ? data.next.number : null });
  }

  /**
   * The screen for a server answer. `joinUrl` turns a room code into the address a phone opens.
   * Messages (waiting, night closed…) carry only what they say.
   */
  function screenOf(data, local, joinUrl) {
    if (!data) return { scene: "mensaje", id: "conectando", title: "Conectando…", lines: [] };
    switch (data.scene) {
      case "MENSAJE": // a room between questions, or playing something the big screen only announces (pantallaSala.js)
        return { scene: "mensaje", id: "mensaje:" + data.key, kicker: data.kicker, title: data.title, lines: data.lines || [] };
      case "LOBBY":
        return lobbyScreen(data.lobby, local, joinUrl);
      case "LIVE":
        return liveScreen(data.live, local);
      case "FINAL":
        return finalScreen(data, local, joinUrl);
      case "INTERRUPTED":
        return { scene: "mensaje", id: "interrumpida:" + data.match.key, kicker: "Partida " + data.match.number, title: "La partida se interrumpió", lines: ["Esta partida no tiene resultado."] };
      case "NIGHT_DECLARED":
        return { scene: "mensaje", id: "declarada", kicker: "Noche de Trivia", title: "La noche todavía no empieza", lines: [] };
      case "NIGHT_CLOSED":
        return { scene: "fin", id: "fin" };
      case "NIGHT_CANCELLED":
        return { scene: "mensaje", id: "cancelada", kicker: "Noche de Trivia", title: "La noche se canceló", lines: [] };
      default:
        return { scene: "mensaje", id: "espera", kicker: "Noche de Trivia", title: "La noche está abierta", lines: ["La sala aparecerá aquí cuando se abra."] };
    }
  }

  // ---- the presenter's actions -----------------------------------------------------------------------------------------------

  /** `textPages`: how many pages the question or answer on screen needs (1 unless its texts are very long). */
  function actionsOf(data, local, textPages) {
    var screen = screenOf(data, local, function () { return ""; });
    var scene = screen.scene;
    var actions = { next: null, back: null, skip: false, list: false, names: false };
    if (screen.list) {
      var last = screen.page >= screen.pages - 1;
      actions.next = { label: !last ? "Más nombres" : scene === "posiciones" ? "Volver a las posiciones" : "Volver a la clasificación", move: { list: last ? null : screen.page + 1 } };
      actions.back = { move: { list: screen.page > 0 ? screen.page - 1 : null } };
      actions.list = true;
      return actions;
    }
    actions.list = screen.more === true;
    if (scene === "lobby") {
      actions.names = screen.pages > 1;
      if (screen.afterCeremony) actions.back = { move: { ending: { key: local.ending.key, step: "entre", done: false } } };
      return actions;
    }
    if (scene === "pregunta" || scene === "reveal") {
      var pages = Math.max(1, textPages || 1);
      var page = Math.min(local.textPage, pages - 1);
      if (page < pages - 1) actions.next = { label: "Más texto", move: { textPage: page + 1 } };
      else if (scene === "reveal") actions.next = { label: "Ver posiciones", move: { places: screen.number } };
      if (page > 0) actions.back = { move: { textPage: page - 1 } };
      return actions;
    }
    if (scene === "posiciones") {
      actions.back = { move: { places: null } };
      return actions;
    }
    if (data && data.scene === "FINAL") {
      var ending = local.ending;
      var steps = endingSteps(data.final.standings);
      var at = steps.indexOf(ending.done ? "entre" : ending.step);
      var to = function (step) { return { ending: { key: ending.key, step: step, done: false }, list: null }; };
      if (at > 0) actions.back = { move: to(steps[at - 1]) };
      if (at >= 0 && at < steps.length - 1) {
        var after = steps[at + 1];
        var label = after.indexOf("podio-") === 0 && after !== "podio-intro" ? "Presentar el " + after.slice(6) + ".º puesto"
          : after === "podio-intro" ? "Ver el podio"
          : after === "celebracion" ? "Celebrar"
          : after === "clasificacion" ? "Clasificación final"
          : "Continuar";
        actions.next = { label: label, move: to(after) };
      } else if (data.next) {
        actions.next = { label: "Ver el lobby", move: { ending: { key: ending.key, step: "entre", done: true }, namesPage: 0 } };
      }
      actions.skip = CEREMONY[ending.step] === true && !ending.done;
    }
    return actions;
  }

  /** The local position after «next», «back», «skip» or «list»; the same object when the action does nothing here. */
  function act(data, local, action, textPages) {
    var actions = actionsOf(data, local, textPages);
    if (action === "next" && actions.next) return Object.assign({}, local, actions.next.move);
    if (action === "back" && actions.back) return Object.assign({}, local, actions.back.move);
    if (action === "skip" && actions.skip) return Object.assign({}, local, { ending: { key: local.ending.key, step: "clasificacion", done: false }, list: null });
    if (action === "list" && actions.list) return Object.assign({}, local, { list: local.list === null ? 0 : null });
    if (action === "more" || action === "fewer") {
      var step = action === "more" ? 1 : -1;
      var screen = screenOf(data, local, function () { return ""; });
      if (screen.list) {
        var page = screen.page + step;
        return page < 0 || page >= screen.pages ? local : Object.assign({}, local, { list: page });
      }
      if (screen.scene === "lobby" && screen.pages > 1) return Object.assign({}, local, { namesPage: (screen.page + step + screen.pages) % screen.pages });
      if (screen.scene === "pregunta" || screen.scene === "reveal") {
        var pages = Math.max(1, textPages || 1);
        var next = Math.min(pages - 1, Math.max(0, Math.min(local.textPage, pages - 1) + step));
        return next === local.textPage ? local : Object.assign({}, local, { textPage: next });
      }
    }
    return local;
  }

  /** A short name of a screen, announced to assistive technology. */
  function titleOf(screen) {
    switch (screen.scene) {
      case "lobby": return "Sala de la partida " + screen.matchNumber + ", código " + screen.code.split("").join(" ");
      case "inicio": return "Empieza la partida " + screen.matchNumber;
      case "pregunta": return (screen.closed ? "Respuestas cerradas, pregunta " : "Pregunta ") + screen.number + (screen.total ? " de " + screen.total : "");
      case "reveal": return "Respuesta de la pregunta " + screen.number;
      case "posiciones": return screen.list ? "Lista completa de posiciones, página " + (screen.page + 1) + " de " + screen.pages : "Posiciones después de la pregunta " + screen.number;
      case "resumen": return "Final de partida";
      case "podio-intro": return "Podio";
      case "podio": return "Podio: " + screen.current + ".º puesto";
      case "celebracion": return "Celebración";
      case "clasificacion": return screen.list ? "Lista completa de la clasificación, página " + (screen.page + 1) + " de " + screen.pages : "Clasificación final";
      case "entre": return "Entre partidas";
      case "fin": return "La noche terminó";
      default: return screen.title;
    }
  }

  // ---- long texts ----------------------------------------------------------------------------------------------------------

  /** Pieces that can be cut between: a word with the space after it. */
  function words(text) {
    return String(text).match(/\s*\S+\s*/g) || [String(text)];
  }

  /**
   * Cuts a text into the fewest consecutive chunks that each `fit`, between words; a word that alone does not fit is cut
   * between characters. Joined, the chunks are exactly the text.
   */
  function chunksOf(text, fits) {
    var pieces = words(text);
    var chunks = [];
    var i = 0;
    while (i < pieces.length) {
      var low = i + 1;
      var high = pieces.length;
      // the largest end for which pieces[i..end) fits
      while (low < high) {
        var middle = Math.ceil((low + high) / 2);
        if (fits(pieces.slice(i, middle).join(""))) low = middle;
        else high = middle - 1;
      }
      var chunk = pieces.slice(i, low).join("");
      if (low === i + 1 && !fits(chunk)) {
        var characters = Array.from(pieces[i]);
        if (characters.length > 1) {
          // the longest beginning of the word that fits; the rest of it goes on
          var least = 1;
          var most = characters.length - 1;
          while (least < most) {
            var half = Math.ceil((least + most) / 2);
            if (fits(characters.slice(0, half).join(""))) least = half;
            else most = half - 1;
          }
          pieces.splice(i, 1, characters.slice(0, least).join(""), characters.slice(least).join(""));
          chunk = pieces[i];
          low = i + 1;
        }
      }
      chunks.push(chunk);
      i = low;
    }
    return chunks;
  }

  /**
   * The pages of a question or answer whose texts do not fit one screen: the statement first, complete, then the options in
   * their order, as many per page as fit. Every character appears once, in order. `fits(page)` is the screen's measure.
   */
  function textPagesOf(prompt, options, fits) {
    var statement = chunksOf(prompt, function (text) { return fits({ kind: "prompt", text: text }); })
      .map(function (text) { return { kind: "prompt", text: text }; });
    var pages = [];
    var current = [];
    var flush = function () {
      if (current.length > 0) pages.push({ kind: "options", items: current });
      current = [];
    };
    options.forEach(function (text, index) {
      var item = { index: index, text: text, part: null };
      // up to six options fit the approved grid on one page
      if (current.length < 6 && fits({ kind: "options", items: current.concat([item]) })) {
        current.push(item);
        return;
      }
      flush();
      if (fits({ kind: "options", items: [item] })) {
        current.push(item);
        return;
      }
      // one option longer than a whole page: cut it, and say which part each page shows
      var parts = chunksOf(text, function (chunk) { return fits({ kind: "options", items: [{ index: index, text: chunk, part: "…" }] }); });
      parts.forEach(function (chunk, n) {
        pages.push({ kind: "options", items: [{ index: index, text: chunk, part: (n + 1) + " de " + parts.length }] });
      });
    });
    flush();
    return statement.concat(pages);
  }

  root.TriviaScreenModel = {
    NAMES_PER_PAGE: NAMES_PER_PAGE,
    TOP_ROWS: TOP_ROWS,
    LIST_ROWS: LIST_ROWS,
    podiumNameLimit: podiumNameLimit,
    pageOf: pageOf,
    topPlaces: topPlaces,
    podiumGroups: podiumGroups,
    endingSteps: endingSteps,
    initialLocal: initialLocal,
    serverId: serverId,
    follow: follow,
    screenOf: screenOf,
    actionsOf: actionsOf,
    act: act,
    titleOf: titleOf,
    chunksOf: chunksOf,
    textPagesOf: textPagesOf,
  };
})(typeof window !== "undefined" ? window : globalThis);
