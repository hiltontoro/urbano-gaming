/**
 * URBANO Sudoku (public/sudoku.html): levels to solve, each harder than the one before.
 *
 * The level list and the progress are /puzzleLevels.js. A number is checked against the level's solution the moment it is put:
 * a right one stays, a wrong one shows in red and adds time to the clock. Each level has a time: solving within it wins a
 * star, and without any wrong number too, a second one. What reaches the server when a level is solved is the numbers put,
 * which it puts again, and the clock's seconds, which it takes as told (lib/sudoku/levels.ts).
 * Who would rather not see the clock taps it away; it goes on counting for the star.
 * It is played with an account: what is left half done on a phone belongs to whoever was signed in.
 * The words are written in English; /puzzleLanguage.js shows them in Spanish.
 */
(function (root) {
  'use strict';

  var CELLS = 81;
  var MISTAKE_SECONDS = 30; // lib/sudoku/levels.ts
  var MAX_SECONDS = 999999; // lib/sudoku/levels.ts
  var MAX_ENTRIES = 400; // the longest proof the server reads: MAX_LEVEL_MOVES of lib/gaming/puzzles/types.ts
  var TICK_MS = 250;
  var BOARDS_KEY = 'urbano.sudoku.boards.'; // + member id: the levels left half done on this phone
  var OPEN_KEY = 'urbano.sudoku.open'; // sessionStorage: the level on screen, to come back to after a reload
  var HIDDEN_KEY = 'urbano.sudoku.clockHidden'; // this phone's choice not to see the clock
  var AGAIN_MS = 3000; // how long a second tap of «Restart» is waited for
  var TIERS = { easy: 'Easy', medium: 'Medium', hard: 'Hard', expert: 'Expert', master: 'Master' };

  var doc = root.document;
  if (!doc || !doc.getElementById('board')) return;

  function $(id) { return doc.getElementById(id); }
  function read(store, key) {
    try { return JSON.parse(root[store].getItem(key)); } catch (_) { return null; }
  }
  function write(store, key, value) {
    try {
      if (value === null) root[store].removeItem(key);
      else root[store].setItem(key, JSON.stringify(value));
    } catch (_) { /* private window: the board lasts the visit */ }
  }
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function rowOf(i) { return Math.floor(i / 9); }
  function colOf(i) { return i % 9; }
  function sees(a, b) {
    return a !== b && (rowOf(a) === rowOf(b) || colOf(a) === colOf(b) ||
      (Math.floor(rowOf(a) / 3) === Math.floor(rowOf(b) / 3) && Math.floor(colOf(a) / 3) === Math.floor(colOf(b) / 3)));
  }
  function bit(digit) { return 1 << (digit - 1); }

  var list; // the level list of /puzzleLevels.js
  var level = null; // the level on screen
  var values, given, wrong, notes; // one entry per square
  var path = []; // every number put, right or wrong: the proof of a solve
  var mistakes = 0;
  var over = false; // true once the board is solved
  var spent = 0; // milliseconds on this level before the clock last started
  var since = null; // when it last started; null while it is stopped
  var ticking = null;
  var counted = -1; // the last whole second the board was saved at
  var hidden = read('localStorage', HIDDEN_KEY) === true; // the clock, by the player's choice
  var selected = null;
  var noting = false;
  var againTimer = null;

  // ---- the board ------------------------------------------------------------------------------------------------------------

  function blank(chosen) {
    stopClock();
    spent = 0;
    counted = -1;
    level = chosen;
    values = chosen.puzzle.split('').map(Number);
    given = values.map(Boolean);
    wrong = values.map(function () { return false; });
    notes = values.map(function () { return 0; });
    path = [];
    mistakes = 0;
    over = false;
    selected = null;
    noting = false;
  }

  function solvedSquare(i) { return !!values[i] && !wrong[i]; }
  function complete() {
    for (var i = 0; i < CELLS; i++) if (!solvedSquare(i)) return false;
    return true;
  }

  function isWhole(v, min, max) { return typeof v === 'number' && v % 1 === 0 && v >= min && v <= max; }

  /** Puts a saved half-done board back. False when what was saved does not fit this level (the level then starts over). */
  function load(kept) {
    if (!kept || !Array.isArray(kept.path)) return false;
    for (var n = 0; n < kept.path.length; n++) {
      var entry = kept.path[n];
      if (!Array.isArray(entry) || !isWhole(entry[0], 0, 80) || !isWhole(entry[1], 1, 9) || values[entry[0]]) return false;
      if (Number(level.solution.charAt(entry[0])) === entry[1]) values[entry[0]] = entry[1];
      else mistakes++;
      path.push([entry[0], entry[1]]);
    }
    (Array.isArray(kept.wrong) ? kept.wrong : []).forEach(function (one) {
      if (Array.isArray(one) && isWhole(one[0], 0, 80) && isWhole(one[1], 1, 9) && !values[one[0]]) {
        values[one[0]] = one[1];
        wrong[one[0]] = true;
      }
    });
    (Array.isArray(kept.notes) ? kept.notes : []).forEach(function (one) {
      if (Array.isArray(one) && isWhole(one[0], 0, 80) && isWhole(one[1], 1, 511) && !values[one[0]]) notes[one[0]] = one[1];
    });
    if (typeof kept.ms === 'number' && kept.ms > 0) spent = kept.ms;
    return !complete();
  }

  function boards() { return read('localStorage', BOARDS_KEY + list.who()) || {}; }

  /** Saves the board half done, or forgets it once the level is over. */
  function keep() {
    if (!list.who()) return;
    var all = boards();
    var marked = [], noted = [];
    for (var i = 0; i < CELLS; i++) {
      if (wrong[i]) marked.push([i, values[i]]);
      if (notes[i]) noted.push([i, notes[i]]);
    }
    var ms = elapsed();
    if (over || (!path.length && !noted.length && ms < 1000)) delete all[level.scenarioId];
    else all[level.scenarioId] = { path: path, wrong: marked, notes: noted, ms: ms };
    write('localStorage', BOARDS_KEY + list.who(), all);
    write('sessionStorage', OPEN_KEY, over ? null : { who: list.who(), levelId: level.scenarioId });
  }

  // ---- the clock ------------------------------------------------------------------------------------------------------------
  // It runs while the board is on screen and the page is being looked at, and stops when the player leaves either one. It is
  // kept with the half-done board, so going out and coming back does not start it again. «Restart» does.

  /** The stretch running now. Never below zero, so a phone whose time is set back mid-game cannot take time away. */
  function running() { return since === null ? 0 : Math.max(0, Date.now() - since); }
  function elapsed() { return spent + running(); }
  function seconds() { return Math.min(MAX_SECONDS, Math.floor(elapsed() / 1000)); }
  /** What counts for the star: the clock plus the wrong numbers' penalty. */
  function total() { return seconds() + mistakes * MISTAKE_SECONDS; }
  function clockText(s) { return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }

  function runClock() {
    if (!level || over || since !== null || doc.hidden) return;
    since = Date.now();
    ticking = root.setInterval(tick, TICK_MS);
  }
  function stopClock() {
    if (since === null) return;
    spent = elapsed();
    since = null;
    root.clearInterval(ticking);
  }
  function tick() {
    drawClock();
    // Saved once a second, so a page closed without a warning loses next to nothing.
    if (seconds() !== counted) { counted = seconds(); keep(); }
  }
  /** 2 within the level's time with no wrong number, 1 within the time, 0 past it. */
  function starsWon() { return total() > level.starSeconds ? 0 : mistakes ? 1 : 2; }

  function nameClock() { $('clock-line').setAttribute('aria-label', hidden ? 'Show the clock' : 'Hide the clock'); }
  function toggleClock() {
    hidden = !hidden;
    write('localStorage', HIDDEN_KEY, hidden ? true : null);
    nameClock();
    draw();
  }

  // ---- what a tap does ------------------------------------------------------------------------------------------------------

  function choose(i) {
    if (!level || over) return;
    selected = i;
    draw();
  }

  function put(digit) {
    if (!level || over || selected === null) return;
    var i = selected;
    if (given[i] || solvedSquare(i)) return;
    if (noting) {
      if (wrong[i]) { values[i] = 0; wrong[i] = false; }
      notes[i] ^= bit(digit);
    } else {
      if (wrong[i] && values[i] === digit) return; // the same wrong number twice is one mistake
      values[i] = digit;
      if (Number(level.solution.charAt(i)) === digit) {
        path.push([i, digit]);
        wrong[i] = false;
        notes[i] = 0;
        for (var p = 0; p < CELLS; p++) if (sees(i, p)) notes[p] &= ~bit(digit);
        if (complete()) {
          stopClock();
          over = true;
          selected = null; // the finished board is shown whole
        }
      } else {
        // Past this many wrong numbers no star is left to lose: the proof keeps room for the right ones.
        if (path.length < MAX_ENTRIES - CELLS) path.push([i, digit]);
        wrong[i] = true;
        mistakes++;
      }
    }
    keep();
    // Saved as 1 (two stars), 2 (one) or 3 (none): the server works out the same from the numbers and the seconds.
    if (over) list.solved(level.scenarioId, path.slice(), 3 - starsWon(), seconds());
    draw();
  }

  function erase() {
    if (!level || over || selected === null || given[selected] || solvedSquare(selected)) return;
    if (wrong[selected]) { values[selected] = 0; wrong[selected] = false; }
    else notes[selected] = 0;
    keep();
    draw();
  }

  function toggleNotes() {
    if (!level || over) return;
    noting = !noting;
    draw();
  }

  // ---- drawing --------------------------------------------------------------------------------------------------------------

  function buildBoard() {
    var board = $('board');
    board.textContent = '';
    for (var i = 0; i < CELLS; i++) {
      // `tile` is the site shell's opt-out for game pieces: without it siteShell.css shrinks every button to its own pill.
      var node = doc.createElement('button');
      node.type = 'button';
      node.addEventListener('click', choose.bind(null, i));
      board.appendChild(node);
    }
    var pad = $('pad');
    pad.textContent = '';
    for (var digit = 1; digit <= 9; digit++) {
      var key = doc.createElement('button');
      key.type = 'button';
      key.className = 'tile sd-key';
      key.setAttribute('data-digit', String(digit));
      var number = doc.createElement('span');
      number.className = 'sd-key-digit';
      number.textContent = String(digit);
      var left = doc.createElement('span');
      left.className = 'sd-key-left';
      left.setAttribute('aria-hidden', 'true');
      key.appendChild(number);
      key.appendChild(left);
      key.addEventListener('click', put.bind(null, digit));
      pad.appendChild(key);
    }
  }

  function drawNotes(node, mask) {
    node.textContent = '';
    var grid = doc.createElement('span');
    grid.className = 'sd-notes';
    grid.setAttribute('aria-hidden', 'true');
    for (var digit = 1; digit <= 9; digit++) {
      var one = doc.createElement('span');
      one.textContent = mask & bit(digit) ? String(digit) : '';
      grid.appendChild(one);
    }
    node.appendChild(grid);
  }

  function drawCells() {
    var nodes = $('board').children;
    var same = selected !== null ? values[selected] : 0;
    for (var i = 0; i < CELLS; i++) {
      var node = nodes[i];
      var cls = 'tile sd-cell' + (colOf(i) % 3 === 2 && colOf(i) < 8 ? ' sd-edge-right' : '') +
        (rowOf(i) % 3 === 2 && rowOf(i) < 8 ? ' sd-edge-bottom' : '') +
        (given[i] ? ' sd-given' : wrong[i] ? ' sd-wrong' : values[i] ? ' sd-solved' : '') +
        (selected === i ? ' sd-on' : selected !== null && sees(selected, i) ? ' sd-peer' : '') +
        (same && selected !== i && values[i] === same ? ' sd-same' : '');
      if (node.className !== cls) node.className = cls;
      var shown = values[i] ? 'v' + values[i] : 'n' + notes[i];
      if (node.getAttribute('data-shown') !== shown) {
        node.setAttribute('data-shown', shown);
        if (values[i]) node.textContent = String(values[i]);
        else if (notes[i]) drawNotes(node, notes[i]);
        else node.textContent = '';
      }
      node.setAttribute('aria-pressed', String(selected === i));
      node.setAttribute('aria-label', 'Row ' + (rowOf(i) + 1) + ', column ' + (colOf(i) + 1) + ': ' + (values[i] || 'empty') + (wrong[i] ? ', wrong' : ''));
    }
  }

  function drawPad() {
    var keys = $('pad').children;
    for (var digit = 1; digit <= 9; digit++) {
      var left = 9;
      for (var i = 0; i < CELLS; i++) if (values[i] === digit && !wrong[i]) left--;
      var key = keys[digit - 1];
      key.disabled = !!over || left <= 0;
      setText(key.lastChild, left > 0 ? String(left) : '');
      key.setAttribute('aria-label', 'Number ' + digit + ', ' + Math.max(left, 0) + ' left');
    }
  }

  function message() {
    if (over) return '';
    if (noting) return 'Notes on: numbers are written small.';
    // With the clock away, nothing talks about time until the board is solved.
    if (selected === null) return hidden ? 'Tap a square, then a number.' : 'Tap a square, then a number. Finish in time to win the star ★.';
    if (wrong[selected]) return hidden ? 'That number does not go there.' : 'That number does not go there. +30 seconds.';
    return '';
  }

  function drawClock() {
    if (!level) return;
    var late = total() > level.starSeconds;
    setText($('clock'), clockText(total()));
    setText($('goal'), late ? 'No ★' : '★ ' + clockText(level.starSeconds));
    $('clock-line').className = 'sd-clock tile' + (hidden ? ' off' : late ? ' late' : '');
  }

  function banner() {
    var stars = over ? starsWon() : 0;
    $('banner').hidden = !over;
    setText($('banner-title'), over ? 'Solved!' : '');
    setText($('banner-detail'), over ? 'in ' + clockText(total()) + '.' : '');
    setText($('banner-note'), !over ? '' : stars === 2 ? '★★ Two stars: in time and with no mistakes.'
      : stars === 1 ? '★ One star. With no mistakes you get two.'
        : 'No star this time: finish within ' + clockText(level.starSeconds) + '.');
  }

  function draw() {
    if (!level) return;
    var number = list.numberOf(level.scenarioId);
    setText($('level-title'), 'Level ' + number);
    setText($('tier'), TIERS[level.tier] || '');
    setText($('mistakes'), String(mistakes));
    $('mistakes-line').className = 'sd-mistakes' + (mistakes ? ' hot' : '');
    drawClock();
    drawCells();
    drawPad();
    setText($('say'), message());
    $('say').hidden = over;

    $('entry').hidden = over;
    $('btn-notes').setAttribute('aria-pressed', String(noting));

    banner();
    setText($('banner-done'), over && number === list.total() ? 'You solved every level! More are on the way.' : '');

    if (!againTimer) setText($('btn-restart'), 'Restart');
    $('btn-next').hidden = !(over && number < list.total());
  }

  // ---- moving around --------------------------------------------------------------------------------------------------------

  function show(playing) {
    $('game-card').hidden = !playing;
    $('picker-card').style.display = playing ? 'none' : 'block';
  }

  function forgetAgain() {
    clearTimeout(againTimer);
    againTimer = null;
  }

  /** A level picked from the list, where it was left on this phone. */
  function startLevel(number) {
    var chosen = list.level(number);
    if (!chosen) return;
    forgetAgain();
    blank(chosen);
    if (!load(boards()[chosen.scenarioId])) blank(chosen);
    show(true);
    runClock();
    keep();
    draw();
    if ($('game-card').scrollIntoView) $('game-card').scrollIntoView({ block: 'start' });
  }

  function restart() {
    if (!level) return;
    // A board well on its way is not thrown away by one stray tap.
    if (!over && path.length && !againTimer) {
      setText($('btn-restart'), 'Tap again to start over');
      againTimer = setTimeout(function () { againTimer = null; if (level) draw(); }, AGAIN_MS);
      return;
    }
    forgetAgain();
    blank(level);
    runClock();
    keep();
    draw();
  }

  function leave() {
    forgetAgain();
    stopClock();
    if (level) keep();
    write('sessionStorage', OPEN_KEY, null);
    level = null;
    show(false);
    list.refresh();
    if ($('picker-card').scrollIntoView) $('picker-card').scrollIntoView({ block: 'start' });
  }

  function keyboard(event) {
    var rules = doc.getElementById('juego-reglas');
    if (!level || over || event.ctrlKey || event.metaKey || event.altKey || (rules && !rules.hidden)) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target && event.target.tagName)) return; // somebody is typing elsewhere
    var move = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (/^[1-9]$/.test(event.key)) put(Number(event.key));
    else if (event.key === 'Backspace' || event.key === 'Delete' || event.key === '0') erase();
    else if (event.key === 'n' || event.key === 'N') toggleNotes();
    else if (move) {
      var next = selected === null ? 0 : selected + move;
      if (next < 0 || next >= CELLS || (Math.abs(move) === 1 && selected !== null && rowOf(next) !== rowOf(selected))) return;
      choose(next);
    } else return;
    event.preventDefault();
  }

  /** Signed out, or somebody else signed in: the board on screen was the other person's. */
  function signedOut() {
    // The account may only be unreadable for a moment: a level left half done comes back when it can be read again.
    if (level && list.locked()) list.whenPlayable(restore);
    forgetAgain();
    stopClock(); // not saved here: who is signed in may already be somebody else. The last tick kept it.
    level = null;
    show(false);
  }

  var player = null; // who the board on screen belongs to

  function listDrawn() {
    if (!list) return; // the first drawing happens while the list is being made
    if (list.locked() || (player && list.who() !== player)) signedOut();
    player = list.who();
  }

  /** The level that was on screen in this tab is there again after a reload. */
  function restore() {
    var open = read('sessionStorage', OPEN_KEY);
    if (open && open.who === list.who() && list.numberOf(open.levelId)) startLevel(list.numberOf(open.levelId));
  }

  buildBoard();
  list = root.UrbanoPuzzleLevels.create({
    game: 'sudoku',
    root: $('levels'),
    needsAccount: true,
    stars: function (unused, moves) { return Math.max(0, 3 - moves); },
    onPlay: function (unused, number) { startLevel(number); },
    onDraw: listDrawn,
  });
  $('btn-erase').addEventListener('click', erase);
  $('btn-notes').addEventListener('click', toggleNotes);
  $('btn-restart').addEventListener('click', restart);
  $('btn-change').addEventListener('click', leave);
  $('btn-next').addEventListener('click', function () { startLevel(list.numberOf(level.scenarioId) + 1); });
  $('clock-line').addEventListener('click', toggleClock);
  nameClock();
  doc.addEventListener('keydown', keyboard);
  // The clock only runs while the board can be seen.
  doc.addEventListener('visibilitychange', function () {
    if (!level || over) return;
    if (doc.hidden) { stopClock(); keep(); }
    else { runClock(); draw(); }
  });
  root.addEventListener('pagehide', function () {
    if (level && !over) { stopClock(); keep(); }
  });
  root.addEventListener('pageshow', runClock);
  // urbanoAuth.js declares UrbanoAuth with `const`: a global name, NOT a property of window (window.UrbanoAuth is undefined).
  if (typeof UrbanoAuth !== 'undefined' && UrbanoAuth.attachSignInButton) {
    UrbanoAuth.attachSignInButton($('btn-signin'), $('signin-status'), { accountLink: $('account-link') });
  }
  list.whenPlayable(restore);
})(typeof window !== 'undefined' ? window : globalThis);
