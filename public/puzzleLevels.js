/**
 * The level list of URBANO Towers, URBANO Rutas, URBANO Sumazo and URBANO Sudoku, and the progress through it.
 *
 * Levels come from /niveles/<game>.json and open one at a time: every solved level, and the first one not solved yet.
 *
 * Progress lives in the player's profile when they are signed in (/api/gaming/puzzles/progress), and on this device until
 * then. What travels to the profile is the proof of a level played to the end, so the browser never states a result: for
 * Towers and Rutas the attemptId, which the server reads itself; for Sumazo and Sudoku, played on the phone, the moves (in
 * Sudoku, the numbers put), which the server plays again. Sumazo's best endless game travels the same way. A claim that
 * cannot be sent yet is kept and sent again later.
 *
 * A game with `needsAccount` (Sumazo and Sudoku: nobody plays without an account, Founder 2026-12-27) shows no levels and
 * nothing of its own until somebody is signed in.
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
  var GUEST_RUN_KEY = 'urbano.puzzles.guest.run';
  var MEMBER_KEY = 'urbano.puzzles.member.';
  // The server's limits (lib/gaming/puzzles/types.ts): a claim over them is never sent.
  var MAX_LEVEL_MOVES = 400;
  var MAX_RUN_MOVES = 20000;
  var MAX_SECONDS = 999999; // lib/sudoku/levels.ts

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
  function isPath(path, max) {
    var cell = function (v) { return typeof v === 'number' && v % 1 === 0 && v >= 0 && v < 25; };
    return Array.isArray(path) && path.length >= 1 && path.length <= max && path.every(function (move) {
      return Array.isArray(move) && move.length === 2 && cell(move[0]) && cell(move[1]);
    });
  }
  /** A Sudoku's numbers: [square 0 to 80, number 1 to 9]. */
  function isEntries(path, max) {
    var whole = function (v, low, high) { return typeof v === 'number' && v % 1 === 0 && v >= low && v <= high; };
    return Array.isArray(path) && path.length >= 1 && path.length <= max && path.every(function (entry) {
      return Array.isArray(entry) && entry.length === 2 && whole(entry[0], 0, 80) && whole(entry[1], 1, 9);
    });
  }
  /** The games played on the phone: their proof is what was played, not the id of an attempt on the server. */
  function playedHere(game) { return game === 'sumazo' || game === 'sudoku'; }
  /** The claim the server reads for a level kept in this browser, or for an endless game. */
  function levelClaim(game, levelId, entry) {
    if (!playedHere(game)) return { game: game, attemptId: entry.attemptId };
    var claim = { game: game, levelId: levelId, path: entry.path };
    if (entry.seconds !== undefined) claim.seconds = entry.seconds; // a timed solve (Sudoku)
    return claim;
  }
  function runClaim(run) { return { game: 'sumazo', seed: run.seed, path: run.path }; }
  function claimKey(claim) {
    if (claim.attemptId !== undefined) return String(claim.attemptId);
    return claim.game + ':' + (claim.levelId !== undefined ? claim.levelId : claim.seed) + ':' + String(claim.path) +
      (claim.seconds === undefined ? '' : ':' + claim.seconds);
  }
  // The server refuses a whole batch for one entry it cannot read, so a damaged one is never sent.
  function sendable(claim) {
    if (claim.game === 'towers' || claim.game === 'rutas') return ATTEMPT_ID.test(claim.attemptId);
    if (claim.game === 'sudoku') {
      var timed = claim.seconds !== undefined;
      return typeof claim.levelId === 'string' && claim.levelId.length <= 40 && isEntries(claim.path, MAX_LEVEL_MOVES) &&
        (!timed || (typeof claim.seconds === 'number' && claim.seconds % 1 === 0 && claim.seconds >= 0 && claim.seconds <= MAX_SECONDS));
    }
    if (claim.game !== 'sumazo') return false;
    if (claim.levelId !== undefined) return typeof claim.levelId === 'string' && claim.levelId.length <= 40 && isPath(claim.path, MAX_LEVEL_MOVES);
    return typeof claim.seed === 'number' && claim.seed % 1 === 0 && claim.seed >= 0 && claim.seed <= 4294967295 && isPath(claim.path, MAX_RUN_MOVES);
  }
  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * options: { game: 'towers' | 'rutas' | 'sumazo' | 'sudoku', root: element to draw the list in,
   *            onPlay: function (level, number), onDraw: function (),
   *            aside: element of the page's own, shown above the numbered levels,
   *            needsAccount: true when only signed-in players may play,
   *            stars: function (level, moves) giving 0, 1 or 2, for a game whose stars are not about the fewest moves }
   */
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
    var memoryRun = null;
    var listeners = [];
    var players = []; // waiting for the levels and somebody allowed to play them

    function locked() { return !!options.needsAccount && !member; }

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

    /**
     * A level was played to the end. `proof` is what the server checks: the attemptId (Towers, Rutas) or the moves (Sumazo,
     * Sudoku). `seconds` is Sudoku's clock.
     * Safe to call again for the same play.
     */
    function record(levelId, proof, moves, seconds) {
      if (!numberOf(levelId)) return;
      keepFewest(memory, levelId, moves);
      var entry = playedHere(game) ? { moves: moves, path: proof } : { moves: moves, attemptId: proof };
      if (seconds !== undefined) entry.seconds = seconds;
      if (member) {
        var mine = readStore(MEMBER_KEY + member);
        var key = claimKey(levelClaim(game, levelId, entry));
        var pending = (mine.pending || []).filter(function (claim) { return claimKey(levelClaim(claim.game, claim.levelId, claim)) !== key; });
        pending.push(Object.assign({ game: game, levelId: levelId }, entry));
        mine.pending = pending;
        writeStore(MEMBER_KEY + member, mine);
      } else {
        var guest = readStore(GUEST_KEY);
        guest[game] = guest[game] || {};
        var known = guest[game][levelId];
        if (!known || moves < known.moves) guest[game][levelId] = entry;
        writeStore(GUEST_KEY, guest);
      }
      draw();
      sync();
    }

    /** The best endless game known on this device or in the profile: { score, top }, or null. */
    function best() {
      var found = [memoryRun, readStore(GUEST_RUN_KEY)];
      if (member) {
        var mine = readStore(MEMBER_KEY + member);
        found.push(mine.run);
        (mine.records || []).forEach(function (row) { if (row.game === game) found.push({ score: row.bestScore, top: row.bestTile }); });
      }
      return found.reduce(function (most, one) {
        if (!one || !(one.score > 0)) return most;
        return !most || one.score > most.score ? { score: one.score, top: one.top } : most;
      }, null);
    }

    /** An endless game ended or was left: kept when it beats the best one known. */
    function run(seed, path, score, top) {
      var known = best();
      if (!(score > 0) || (known && score <= known.score)) return false;
      var entry = { seed: seed, path: path.slice(), score: score, top: top };
      memoryRun = entry;
      if (member) {
        var mine = readStore(MEMBER_KEY + member);
        mine.run = entry;
        writeStore(MEMBER_KEY + member, mine);
      } else writeStore(GUEST_RUN_KEY, entry);
      draw();
      sync();
      return true;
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
      var mine = readStore(MEMBER_KEY + member);
      var claims = (mine.pending || []).map(function (c) { return levelClaim(c.game, c.levelId, c); });
      var guest = readStore(GUEST_KEY);
      Object.keys(guest).forEach(function (name) {
        Object.keys(guest[name]).forEach(function (id) { claims.push(levelClaim(name, id, guest[name][id])); });
      });
      [mine.run, readStore(GUEST_RUN_KEY)].forEach(function (one) {
        if (one && one.seed !== undefined) claims.push(runClaim(one));
      });
      return claims.filter(sendable);
    }

    function keep(who, body, sent) {
      var solved = {};
      (body.solved || []).forEach(function (row) {
        solved[row.game] = solved[row.game] || {};
        solved[row.game][row.levelId] = row.bestMoves;
      });
      var mine = readStore(MEMBER_KEY + who);
      mine.solved = solved;
      if (body.records) mine.records = body.records;
      mine.pending = (mine.pending || []).filter(function (claim) { return !sent[claimKey(levelClaim(claim.game, claim.levelId, claim))]; });
      if (mine.run && sent[claimKey(runClaim(mine.run))]) delete mine.run;
      writeStore(MEMBER_KEY + who, mine);
      // Handed over: a guest's level now belongs to this profile, and to no one who signs in here later.
      var guest = readStore(GUEST_KEY);
      Object.keys(guest).forEach(function (name) {
        Object.keys(guest[name]).forEach(function (id) { if (sent[claimKey(levelClaim(name, id, guest[name][id]))]) delete guest[name][id]; });
      });
      writeStore(GUEST_KEY, guest);
      var guestRun = readStore(GUEST_RUN_KEY);
      if (guestRun.seed !== undefined && sent[claimKey(runClaim(guestRun))]) writeStore(GUEST_RUN_KEY, {});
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
          claims.forEach(function (claim) { sent[claimKey(claim)] = true; });
          keep(who, body, sent);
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
      if (member && id !== member) { memory = {}; memoryRun = null; } // the last person's levels are not the next one's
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
      UrbanoAuth.getState({ remembered: true }).then(identity, function () { identity(null); });
      if (UrbanoAuth.onIdentityChange) UrbanoAuth.onIdentityChange(identity).catch(function () {});
      // What was answered from this tab's memory did not hold: ask again, and lock if the account cannot be read.
      if (UrbanoAuth.onRememberedMemberWrong) {
        UrbanoAuth.onRememberedMemberWrong(function () { UrbanoAuth.getState().then(identity, function () { identity(null); }); });
      }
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
      var stars = done && options.stars ? options.stars(level, moves) : 0;
      var best = done && (options.stars ? stars > 0 : moves <= level.knownMinimumMoves);
      var open = done || number === current;
      var button = element('button', 'lv-level tile' + (done ? ' solved' : '') + (best ? ' best' : '') + (number === current ? ' current' : ''));
      button.type = 'button';
      button.disabled = !open;
      button.setAttribute('data-level', String(number));
      var star = !options.stars ? 'solved in the fewest moves' : stars > 1 ? 'two stars' : 'one star';
      button.setAttribute('aria-label', 'Level ' + number + ', ' + (best ? star : done ? 'solved' : open ? 'next' : 'locked'));
      button.appendChild(element('span', 'lv-number', String(number)));
      var mark = element('span', 'lv-mark', best ? (stars > 1 ? '★★' : '★') : done ? '✓' : '');
      mark.setAttribute('aria-hidden', 'true');
      button.appendChild(mark);
      return button;
    }

    function draw() {
      drawList();
      if (options.onDraw) options.onDraw();
      if (load === 'ready' && !locked()) players.splice(0).forEach(function (play) { play(); });
    }

    /** Something of the page's own (Sumazo's endless mode), kept where it is seen without passing the whole list. */
    function drawAside() {
      if (!options.aside) return;
      options.aside.hidden = locked(); // out of sight but still on the page, where its own code finds it
      root.appendChild(options.aside);
    }

    function drawList() {
      root.textContent = '';
      if (load === 'failed') {
        root.appendChild(element('p', 'lv-note', 'Could not load the levels.'));
        var retry = element('button', 'btn primary lv-play', 'Try again');
        retry.type = 'button';
        retry.setAttribute('data-retry', '');
        root.appendChild(retry);
        drawAside();
        return;
      }
      if (load === 'loading' || member === undefined) {
        root.appendChild(element('p', 'lv-note', 'Loading levels…'));
        drawAside();
        return;
      }
      if (locked()) {
        root.appendChild(element('p', 'lv-note', unfinishedProfile
          ? 'Finish your profile to play.'
          : 'To play you need your URBANO account. Your progress is kept in your profile.'));
        var enter = element('button', 'btn primary lv-play', unfinishedProfile ? 'Finish my profile' : 'Sign in or create account');
        enter.type = 'button';
        enter.setAttribute('data-signin', '');
        root.appendChild(enter);
        drawAside(); // hides it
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
      drawAside();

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
      if (number && !locked() && isOpen(number, solvedMap())) options.onPlay(levels[number - 1], number);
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
      /** Runs once the list has arrived and somebody may play it (at once if both are so). */
      whenPlayable: function (callback) { if (load === 'ready' && !locked()) callback(); else players.push(callback); },
      locked: locked,
      /** The signed-in Gaming Member's id, or null. */
      who: function () { return member || null; },
      level: function (number) { return levels[number - 1] || null; },
      numberOf: numberOf,
      total: function () { return levels.length; },
      solved: record,
      run: run,
      best: best,
      refresh: draw,
    };
  }

  window.UrbanoPuzzleLevels = { create: create };
})();
