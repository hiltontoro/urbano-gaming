/**
 * The level list of URBANO Towers and URBANO Rutas, and the progress through it.
 *
 * Levels come from /niveles/<game>.json and open one at a time: every solved level, and the first one not solved yet.
 *
 * Progress lives in the player's profile when they are signed in (/api/gaming/puzzles/progress), and on this device until
 * then. What travels to the profile is the attemptId of a level played to the end: the server reads that attempt itself, so
 * the browser never states a result. A claim that cannot be sent yet is kept and sent again later.
 *
 * The words are written in English; /puzzleLanguage.js shows them in Spanish.
 */
(function () {
  'use strict';

  var PER_GROUP = 10;
  var MAX_CLAIMS = 60;
  var ACCOUNT_WAIT_MS = 5000;
  var ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var GUEST_KEY = 'urbano.puzzles.guest';
  var MEMBER_KEY = 'urbano.puzzles.member.';

  function readStore(key) {
    try {
      var value = JSON.parse(window.localStorage.getItem(key));
      return value && typeof value === 'object' ? value : {};
    } catch (_) { return {}; }
  }
  function writeStore(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* private window: progress lasts the visit */ }
  }
  function keepFewest(map, levelId, moves) {
    if (!(levelId in map) || moves < map[levelId]) map[levelId] = moves;
  }
  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** options: { game: 'towers' | 'rutas', root: element to draw the list in, onPlay: function (level, number) } */
  function create(options) {
    var game = options.game;
    var root = options.root;
    var levels = [];
    var load = 'loading'; // 'loading' | 'ready' | 'failed'
    var member; // undefined: not known yet; null: nobody; otherwise the Gaming Member's id
    var unfinishedProfile = false;
    var syncing = false;
    var again = false;
    var saveFailed = false;
    var memory = {}; // what could not be written to storage still counts for this visit
    var listeners = [];

    // ---- progress -----------------------------------------------------------------------------------------------------------

    /** Level id to fewest moves, for whoever is signed in (or for this device's guest). */
    function solvedMap() {
      var out = {};
      var guest = readStore(GUEST_KEY)[game] || {};
      Object.keys(guest).forEach(function (id) { keepFewest(out, id, guest[id].moves); });
      if (member) {
        var mine = readStore(MEMBER_KEY + member);
        var saved = (mine.solved && mine.solved[game]) || {};
        Object.keys(saved).forEach(function (id) { keepFewest(out, id, saved[id]); });
        (mine.pending || []).forEach(function (claim) { if (claim.game === game) keepFewest(out, claim.levelId, claim.moves); });
      }
      Object.keys(memory).forEach(function (id) { keepFewest(out, id, memory[id]); });
      return out;
    }

    function numberOf(levelId) {
      for (var i = 0; i < levels.length; i++) if (levels[i].scenarioId === levelId) return i + 1;
      return 0;
    }

    /** The first level not solved yet (1-based), or 0 when every level is solved. */
    function nextUnsolved(solved) {
      for (var i = 0; i < levels.length; i++) if (!(levels[i].scenarioId in solved)) return i + 1;
      return 0;
    }

    function isOpen(number, solved) {
      var level = levels[number - 1];
      return !!level && (level.scenarioId in solved || number === nextUnsolved(solved));
    }

    /** A level was played to the end. Safe to call again for the same attempt. */
    function record(levelId, attemptId, moves) {
      if (!numberOf(levelId)) return;
      keepFewest(memory, levelId, moves);
      if (member) {
        var mine = readStore(MEMBER_KEY + member);
        var pending = (mine.pending || []).filter(function (claim) { return claim.attemptId !== attemptId; });
        pending.push({ game: game, levelId: levelId, attemptId: attemptId, moves: moves });
        mine.pending = pending;
        writeStore(MEMBER_KEY + member, mine);
      } else {
        var guest = readStore(GUEST_KEY);
        guest[game] = guest[game] || {};
        var known = guest[game][levelId];
        if (!known || moves < known.moves) guest[game][levelId] = { moves: moves, attemptId: attemptId };
        writeStore(GUEST_KEY, guest);
      }
      draw();
      sync();
    }

    // ---- the profile --------------------------------------------------------------------------------------------------------

    function token() {
      var slow = new Promise(function (resolve) { window.setTimeout(function () { resolve(null); }, ACCOUNT_WAIT_MS); });
      return Promise.race([
        Promise.resolve().then(function () { return UrbanoAuth.getAccessToken(); }).catch(function () { return null; }),
        slow,
      ]);
    }

    /** Everything not yet in the profile of the signed-in person, from this device. */
    function waiting() {
      var claims = (readStore(MEMBER_KEY + member).pending || []).map(function (c) { return { game: c.game, attemptId: c.attemptId }; });
      var guest = readStore(GUEST_KEY);
      Object.keys(guest).forEach(function (name) {
        Object.keys(guest[name]).forEach(function (id) { claims.push({ game: name, attemptId: guest[name][id].attemptId }); });
      });
      // The server refuses a whole batch for one entry it cannot read, so a damaged one is never sent.
      return claims.filter(function (claim) { return (claim.game === 'towers' || claim.game === 'rutas') && ATTEMPT_ID.test(claim.attemptId); });
    }

    function keep(who, list, sent) {
      var solved = {};
      list.forEach(function (row) {
        solved[row.game] = solved[row.game] || {};
        solved[row.game][row.levelId] = row.bestMoves;
      });
      var mine = readStore(MEMBER_KEY + who);
      mine.solved = solved;
      mine.pending = (mine.pending || []).filter(function (claim) { return !sent[claim.attemptId]; });
      writeStore(MEMBER_KEY + who, mine);
      // Handed over: a guest's level now belongs to this profile, and to no one who signs in here later.
      var guest = readStore(GUEST_KEY);
      Object.keys(guest).forEach(function (name) {
        Object.keys(guest[name]).forEach(function (id) { if (sent[guest[name][id].attemptId]) delete guest[name][id]; });
      });
      writeStore(GUEST_KEY, guest);
    }

    function sync() {
      if (!member) return Promise.resolve();
      if (syncing) { again = true; return Promise.resolve(); }
      syncing = true;
      var who = member;
      var more = false;
      return token().then(function (access) {
        if (!access || member !== who) throw new Error('no session');
        var all = waiting();
        var claims = all.slice(0, MAX_CLAIMS);
        var headers = { Authorization: 'Bearer ' + access };
        var request = { method: 'GET', cache: 'no-store', headers: headers };
        if (claims.length) {
          headers['Content-Type'] = 'application/json';
          request = { method: 'POST', cache: 'no-store', headers: headers, body: JSON.stringify({ claims: claims }) };
        }
        return window.fetch('/api/gaming/puzzles/progress', request).then(function (response) {
          if (!response.ok) throw new Error('not saved');
          return response.json();
        }).then(function (body) {
          if (member !== who) return;
          var sent = {};
          claims.forEach(function (claim) { sent[claim.attemptId] = true; });
          keep(who, body.solved || [], sent);
          saveFailed = false;
          more = all.length > claims.length;
        });
      }).catch(function () {
        if (member === who) saveFailed = true;
      }).then(function () {
        syncing = false;
        draw();
        if (again || more) { again = false; return sync(); }
      });
    }

    function identity(state) {
      var id = state && state.status === 'authenticated' ? state.gamingMemberId : null;
      var unfinished = !!state && state.status === 'profile_incomplete';
      if (id === member && unfinished === unfinishedProfile) return;
      if (member && id !== member) memory = {}; // the last person's levels are not the next one's
      member = id;
      unfinishedProfile = unfinished;
      saveFailed = false;
      draw();
      sync();
    }

    function watchAccount() {
      if (typeof UrbanoAuth === 'undefined' || typeof UrbanoAuth.getState !== 'function') { identity(null); return; }
      // A slow or broken sign-in never keeps a guest waiting.
      window.setTimeout(function () { if (member === undefined) identity(null); }, ACCOUNT_WAIT_MS);
      UrbanoAuth.getState().then(identity, function () { identity(null); });
      if (UrbanoAuth.onIdentityChange) UrbanoAuth.onIdentityChange(identity).catch(function () {});
      // The moment the person changes, stop showing (and saving under) the last one; who is here now follows.
      if (UrbanoAuth.onIdentityReset) UrbanoAuth.onIdentityReset(function () { identity(null); }).catch(function () {});
    }

    // ---- the list -----------------------------------------------------------------------------------------------------------

    function accountLine() {
      var line = element('p', 'lv-account');
      if (member) {
        line.appendChild(element('span', '', saveFailed
          ? 'We could not save to your profile yet. It stays on this device and we will try again.'
          : 'Your progress is saved in your profile.'));
        return line;
      }
      if (unfinishedProfile) {
        line.appendChild(element('span', '', 'Your progress stays on this device. Finish your profile to keep it there.'));
        return line;
      }
      line.appendChild(element('span', '', 'Your progress stays on this device. Sign in to keep it in your profile.'));
      var signIn = element('button', 'lv-link tile', 'Sign in');
      signIn.type = 'button';
      signIn.setAttribute('data-signin', '');
      line.appendChild(signIn);
      return line;
    }

    function levelButton(number, solved, current) {
      var level = levels[number - 1];
      var moves = solved[level.scenarioId];
      var done = moves !== undefined;
      var best = done && moves <= level.knownMinimumMoves;
      var open = done || number === current;
      var button = element('button', 'lv-level tile' + (done ? ' solved' : '') + (best ? ' best' : '') + (number === current ? ' current' : ''));
      button.type = 'button';
      button.disabled = !open;
      button.setAttribute('data-level', String(number));
      button.setAttribute('aria-label', 'Level ' + number + ', ' + (best ? 'solved in the fewest moves' : done ? 'solved' : open ? 'next' : 'locked'));
      button.appendChild(element('span', 'lv-number', String(number)));
      var mark = element('span', 'lv-mark', best ? '★' : done ? '✓' : '');
      mark.setAttribute('aria-hidden', 'true');
      button.appendChild(mark);
      return button;
    }

    function draw() {
      root.textContent = '';
      if (load === 'failed') {
        root.appendChild(element('p', 'lv-note', 'Could not load the levels.'));
        var retry = element('button', 'btn primary lv-play', 'Try again');
        retry.type = 'button';
        retry.setAttribute('data-retry', '');
        root.appendChild(retry);
        return;
      }
      if (load === 'loading' || member === undefined) {
        root.appendChild(element('p', 'lv-note', 'Loading levels…'));
        return;
      }
      var solved = solvedMap();
      var current = nextUnsolved(solved);
      var count = levels.filter(function (level) { return level.scenarioId in solved; }).length;

      root.appendChild(element('p', 'lv-count', count + ' of ' + levels.length + ' levels solved'));
      var bar = element('div', 'lv-bar');
      var fill = element('span', '');
      fill.style.width = (levels.length ? (100 * count) / levels.length : 0) + '%';
      bar.appendChild(fill);
      root.appendChild(bar);

      if (current) {
        var play = element('button', 'btn primary lv-play', 'Play level ' + current);
        play.type = 'button';
        play.setAttribute('data-level', String(current));
        root.appendChild(play);
      } else {
        root.appendChild(element('p', 'lv-done', 'You solved every level! More are on the way.'));
      }
      root.appendChild(accountLine());

      for (var first = 1; first <= levels.length; first += PER_GROUP) {
        var last = Math.min(first + PER_GROUP - 1, levels.length);
        root.appendChild(element('h2', 'lv-group', 'Levels ' + first + '–' + last));
        var grid = element('div', 'lv-grid');
        for (var number = first; number <= last; number++) grid.appendChild(levelButton(number, solved, current));
        root.appendChild(grid);
      }
    }

    root.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if (!button || !root.contains(button)) return;
      if (button.hasAttribute('data-retry')) { fetchLevels(); return; }
      if (button.hasAttribute('data-signin')) {
        var header = document.getElementById('btn-signin');
        if (header) header.click();
        return;
      }
      var number = Number(button.getAttribute('data-level'));
      if (number && isOpen(number, solvedMap())) options.onPlay(levels[number - 1], number);
    });

    function fetchLevels() {
      load = 'loading';
      draw();
      return window.fetch('/niveles/' + game + '.json', { cache: 'no-cache' }).then(function (response) {
        if (!response.ok) throw new Error('no levels');
        return response.json();
      }).then(function (list) {
        levels = list;
        load = 'ready';
        draw();
        listeners.splice(0).forEach(function (ready) { ready(); });
      }).catch(function () {
        load = 'failed';
        draw();
      });
    }

    watchAccount();
    fetchLevels();

    return {
      /** Runs once the list has arrived (at once if it already has). */
      whenReady: function (callback) { if (load === 'ready') callback(); else listeners.push(callback); },
      level: function (number) { return levels[number - 1] || null; },
      numberOf: numberOf,
      total: function () { return levels.length; },
      solved: record,
      refresh: draw,
    };
  }

  window.UrbanoPuzzleLevels = { create: create };
})();
