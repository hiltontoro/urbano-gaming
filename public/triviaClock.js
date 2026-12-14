/*
 * URBANO Gaming — the clock of a Trivia room, on the host page. It only says when to go on: the host page does the going, with
 * the same calls as its own button, so nothing new reaches the server. A question ends when everyone has answered, or when
 * its time is up if the host set one. The answer then stays for a while before the next question. The host can pause.
 * No DOM, no network, no timers: the caller gives the time and what the room shows.
 */
(function (root) {
  "use strict";

  var REVEAL_SECONDS = 12; // the answer, and then the places
  var RETRY_MS = 4000; // a step that did not happen is asked for again

  function create() {
    var phaseKey = "";
    var endsAt = 0;
    var leftMs = 0; // while paused
    var paused = false;
    var asked = -Infinity;
    var finished = null; // the question whose answer ended the round: a new round is started by a person, not by the clock

    function setPaused(value, now) {
      if (Boolean(value) === paused) return;
      paused = Boolean(value);
      if (paused) leftMs = Math.max(0, endsAt - now);
      else endsAt = now + leftMs;
    }

    /**
     * s: { seconds, auto, key, state, submitted, eligible, hasNext } — `seconds` 0 means no time limit, `auto` that the game
     * still goes on by itself without one, `key` null that there is no question.
     */
    function tick(now, s) {
      if (!(s.seconds || s.auto) || !s.key) {
        phaseKey = "";
        return { view: null, advance: false };
      }
      var reveal = s.state === "RESULT_REVEAL";
      if (reveal && (!s.hasNext || finished === s.key)) {
        finished = s.key;
        phaseKey = "";
        return { view: { key: s.key, phase: "last", remaining: 0, total: 0, paused: paused }, advance: false };
      }
      var phase = reveal ? "reveal" : "answer";
      var total = reveal ? REVEAL_SECONDS : s.seconds;
      var id = s.key + ":" + phase + ":" + total;
      if (id !== phaseKey) {
        phaseKey = id;
        endsAt = now + total * 1000;
        leftMs = total * 1000;
        asked = -Infinity;
      }
      var untimed = total === 0;
      var left = paused ? leftMs : Math.max(0, endsAt - now);
      var everyone = !reveal && s.eligible > 0 && s.submitted >= s.eligible;
      var due = !paused && ((!untimed && left === 0) || everyone || s.state === "SUBMISSIONS_CLOSED");
      var advance = due && now - asked >= RETRY_MS;
      if (advance) asked = now;
      return { view: untimed ? null : { key: s.key, phase: phase, remaining: Math.ceil(left / 1000), total: total, paused: paused }, advance: advance };
    }

    return { tick: tick, setPaused: setPaused, isPaused: function () { return paused; } };
  }

  root.TriviaClock = { create: create, REVEAL_SECONDS: REVEAL_SECONDS };
})(typeof window !== "undefined" ? window : globalThis);
