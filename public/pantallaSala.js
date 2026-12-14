/*
 * URBANO Gaming — what the big screen shows for a room. It turns the room as the server shows it to its host into the data
 * triviaScreenModel draws. No DOM, no network, no timers.
 *
 * The big screen is in front of the players, so it takes from the host's read only what they may see: an answer only after
 * its reveal, and from the prepared questions (which carry every answer) nothing but the points of the question on screen.
 */
(function (root) {
  "use strict";

  /** What this screen remembers between reads: which match this is, the places before the question, and each reveal. */
  function initialMemory(number) {
    return { number: number || 1, before: null, tallies: {}, finale: null, lastKey: null };
  }

  var bestScore = function (standings) {
    return standings.reduce(function (most, s) { return Math.max(most, s.score); }, 0);
  };

  /** Best first; people with the same score share the place, and the next place counts all of them. */
  function ranked(standings) {
    var sorted = standings.slice().sort(function (a, b) { return b.score - a.score; });
    var rank = 0;
    return sorted.map(function (s, i) {
      if (i === 0 || s.score !== sorted[i - 1].score) rank = i + 1;
      return { id: s.participantId, name: s.displayName, score: s.score, rank: rank };
    });
  }

  /** The current places, each with where it stood before this question when this screen saw it. */
  function moved(standings, before) {
    return ranked(standings).map(function (s) {
      var index = before ? before.findIndex(function (b) { return b.id === s.id; }) : -1;
      var was = index >= 0 ? before[index] : null;
      return Object.assign(s, {
        previousRank: was ? was.rank : null,
        previousOrder: was ? index : null,
        gained: was ? s.score - was.score : 0,
      });
    });
  }

  function message(key, kicker, title, lines) {
    return { scene: "MENSAJE", key: key, kicker: kicker, title: title, lines: lines || [] };
  }

  function consumed(room) {
    return (room.preparedQuestions || [])
      .filter(function (q) { return q.consumedAt; })
      .sort(function (a, b) { return String(a.consumedAt).localeCompare(String(b.consumedAt)); });
  }

  /** The points of the question on screen, when it is the last prepared one that was asked; otherwise none are shown. */
  function pointsOf(room) {
    var asked = consumed(room);
    var last = asked[asked.length - 1];
    return last && room.currentPrompt && last.promptText === room.currentPrompt.text ? last.pointsForCorrect : null;
  }

  /** The end of a match: the ceremony when somebody scored, and a plain closing when nobody did. */
  function ending(session, room, memory, asked) {
    var key = session + ":" + asked; // a later round has a ceremony of its own
    var standings = room.standings || [];
    if (bestScore(standings) === 0) return asked > 0 ? message(key, "Trivia", "¡Gracias por jugar!", ["Esta vez nadie sumó puntos."]) : message(key, "Trivia", "La sala terminó", []);
    var tallies = Object.keys(memory.tallies).map(function (k) { return memory.tallies[k]; });
    var whole = asked > 0 && tallies.length === asked; // a screen opened late does not know the earlier answers
    var sum = function (field) { return tallies.reduce(function (total, t) { return total + t[field]; }, 0); };
    return {
      scene: "FINAL",
      final: {
        key: key,
        number: memory.number,
        standings: ranked(standings),
        questionCount: asked || null,
        playerCount: standings.length,
        correctAnswers: whole ? sum("correct") : null,
        sentAnswers: whole ? sum("sent") : null,
      },
    };
  }

  function question(room, memory) {
    var prompt = room.currentPrompt;
    var key = room.currentInteractionInstanceId;
    var standings = room.standings || [];
    var progress = room.questionProgress || { current: 0, total: 0 };
    var ordinal = progress.current > 0 ? progress.current : room.interactionNumber || 1;
    var live = {
      key: key,
      number: memory.number,
      playerCount: room.eligibleParticipantCount === null || room.eligibleParticipantCount === undefined ? room.participants.length : room.eligibleParticipantCount,
      questionCount: progress.total >= ordinal ? progress.total : null,
      question: { ordinal: ordinal, prompt: prompt.text, options: prompt.options, points: pointsOf(room) },
    };
    var revealed = room.interactionState === "RESULT_REVEAL" && typeof prompt.correctOptionIndex === "number";
    if (!revealed) {
      memory.before = { key: key, places: ranked(standings) };
      live.phase = room.interactionState === "PROMPT_ACTIVE" ? "OPEN" : "CLOSED";
      live.answered = room.submittedCount || 0;
      return { scene: "LIVE", live: live };
    }
    var correct = prompt.correctOptionIndex;
    var sent = room.submissions || [];
    var counts = prompt.options.map(function () { return 0; });
    sent.forEach(function (s) {
      var index = s.isCorrect ? correct : prompt.options.findIndex(function (option, i) { return option === s.text && i !== correct; });
      if (index < 0) index = prompt.options.indexOf(s.text);
      if (index >= 0) counts[index] += 1;
    });
    memory.tallies[key] = { correct: counts[correct], sent: sent.length };
    live.phase = "REVEALED";
    live.playerCount = room.participants.length;
    live.reveal = { correctOptionIndex: correct, counts: counts, noAnswer: Math.max(0, room.participants.length - sent.length) };
    live.standings = moved(standings, memory.before && memory.before.key === key ? memory.before.places : null);
    var prepared = room.preparedQuestions || [];
    if (prepared.length > 0 && consumed(room).length === prepared.length) memory.lastKey = key;
    live.last = memory.lastKey === key; // stays so when the next round is queued before the podium has played
    // once the screen has decided the match is over (memory.finale), it shows the ending without the room having been closed;
    // another question, or closing the room, goes on from here
    if (memory.finale === key) return ending(room.sessionId, room, memory, consumed(room).length);
    return { scene: "LIVE", live: live };
  }

  /**
   * The screen data for one read of the room. `code` is the room's code, which the host page knows. `memory` is updated in
   * place with what a later read cannot tell anymore.
   */
  function adapt(room, code, memory) {
    var session = room.sessionId;
    var players = room.participants || [];
    if (room.state === "SESSION_COMPLETE") return ending(session, room, memory, consumed(room).length);
    if (room.state === "LOBBY_OPEN") {
      return { scene: "LOBBY", lobby: { key: session, number: memory.number, roomCode: code, players: players.map(function (p) { return { name: p.displayName }; }) } };
    }
    if (!room.currentPrompt || !room.interactionState) {
      var prepared = (room.preparedQuestions || []).length;
      return { scene: "LIVE", live: { key: session, number: memory.number, playerCount: players.length, phase: "STARTING", questionCount: prepared || null } };
    }
    if (room.currentEngineType === "MULTIPLE_CHOICE" && room.currentPrompt.options) return question(room, memory);
    return message(room.currentInteractionInstanceId, "Sala " + code, "Miren sus teléfonos", []);
  }

  root.PantallaSala = { initialMemory: initialMemory, ranked: ranked, adapt: adapt };
})(typeof window !== "undefined" ? window : globalThis);
