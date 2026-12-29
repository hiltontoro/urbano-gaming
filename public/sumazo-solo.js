/**
 * URBANO Sumazo for one player (public/sumazo.html): levels to solve and an endless game.
 *
 * The deal and the moves are the server's (lib/sumazo/solo.ts), followed here so the phone moves at once;
 * __tests__/sumazoSolo.test.ts holds the two together. The level list and the progress are /puzzleLevels.js.
 * It is played with an account: what is left half done on a phone belongs to whoever was signed in.
 * The words are written in English; /puzzleLanguage.js shows them in Spanish.
 */
(function (root) {
  'use strict';

  var SIZE = 5;
  var CELLS = SIZE * SIZE;
  var LEVEL_KEY = 'urbano.sumazo.level';
  var ENDLESS_KEY = 'urbano.sumazo.endless';
  var AGAIN_MS = 3000; // how long a second tap of «New game» is waited for

  // ---- the rules (the same steps as lib/sumazo/solo.ts) -----------------------------------------------------------------

  function hash(seed, column, index) {
    var x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(column + 1, 0xc2b2ae35) ^ Math.imul(index + 1, 0x27d4eb2f);
    x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d); x ^= x >>> 12; x = Math.imul(x, 0x297a2d39); x ^= x >>> 15;
    return x >>> 0;
  }
  function value(seed, column, index) {
    var at = (hash(seed, column, index) / 4294967296) * 100;
    return at < 45 ? 1 : at < 80 ? 2 : 4;
  }
  function isAdjacent(a, b) {
    return Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE)) + Math.abs((a % SIZE) - (b % SIZE)) === 1;
  }
  function hasPair(cells) {
    for (var i = 0; i < CELLS; i++) {
      if (i % SIZE < SIZE - 1 && cells[i] === cells[i + 1]) return true;
      if (i + SIZE < CELLS && cells[i] === cells[i + SIZE]) return true;
    }
    return false;
  }
  function start(seed) {
    function board(tryNumber) {
      var cells = [];
      for (var cell = 0; cell < CELLS; cell++) cells.push(value(seed, SIZE, tryNumber * CELLS + cell));
      return cells;
    }
    var cells = board(0);
    for (var tryNumber = 1; !hasPair(cells) && tryNumber < 100; tryNumber++) cells = board(tryNumber);
    return cells;
  }
  /** A game at its start: the board, how many numbers each column has taken, and what has been made. */
  function deal(seed) {
    var cells = start(seed);
    return { seed: seed, cells: cells, taken: [0, 0, 0, 0, 0], path: [], score: 0, top: Math.max.apply(null, cells) };
  }
  /** Joins `from` into `to`, when that is possible. */
  function move(game, from, to) {
    if (!(from >= 0 && from < CELLS && to >= 0 && to < CELLS) || !isAdjacent(from, to) || game.cells[from] !== game.cells[to]) return false;
    game.cells[to] *= 2;
    game.score += game.cells[to];
    game.top = Math.max(game.top, game.cells[to]);
    var column = from % SIZE;
    for (var at = from; at >= SIZE; at -= SIZE) game.cells[at] = game.cells[at - SIZE];
    game.cells[column] = value(game.seed, column, game.taken[column]++);
    game.path.push([from, to]);
    return true;
  }
  /** A game played again from its moves, or null when one of them was not possible. */
  function replay(seed, path) {
    var game = deal(seed);
    for (var i = 0; i < path.length; i++) if (!path[i] || !move(game, path[i][0], path[i][1])) return null;
    return game;
  }

  root.UrbanoSumazoSolo = { value: value, start: start, deal: deal, move: move, replay: replay };

  // ---- the page ----------------------------------------------------------------------------------------------------------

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
    } catch (_) { /* private window: the game lasts the visit */ }
  }
  function setText(id, text) {
    var node = $(id);
    if (node.textContent !== text) node.textContent = text;
  }

  var list; // the level list of /puzzleLevels.js
  var game = null; // the game on screen
  var level = null; // its level, or null for an endless game
  var over = null; // null while playing; 'won', 'moves' or 'stuck'
  var record = false; // this endless game beat the best one
  var selected = null;
  var againTimer = null;

  function buildBoard() {
    var board = $('board');
    board.textContent = '';
    for (var i = 0; i < CELLS; i++) {
      // `tile` is the site shell's opt-out for game pieces: without it siteShell.css shrinks every button to its own pill.
      var node = doc.createElement('button');
      node.type = 'button';
      node.className = 'tile sz-cell';
      node.addEventListener('click', tap.bind(null, i));
      board.appendChild(node);
    }
  }

  function drawCells() {
    var nodes = $('board').children;
    for (var i = 0; i < CELLS; i++) {
      var node = nodes[i];
      var number = game.cells[i];
      var near = selected !== null && selected !== i && isAdjacent(selected, i) && game.cells[selected] === number;
      var cls = 'tile sz-cell sz-v' + (number > 128 ? 'big' : number) + (selected === i ? ' sz-cell--on' : '') +
        (near ? ' sz-cell--near' : '') + (number > 999 ? ' sz-cell--long' : '');
      if (node.getAttribute('data-cls') !== cls) { node.setAttribute('data-cls', cls); node.className = cls; }
      if (node.textContent !== String(number)) node.textContent = String(number);
      node.disabled = !!over;
      node.setAttribute('aria-pressed', String(selected === i));
      node.setAttribute('aria-label', number + ', row ' + (Math.floor(i / SIZE) + 1) + ', column ' + ((i % SIZE) + 1));
    }
  }

  function draw() {
    if (!game) return;
    var best = list.best();
    setText('level-title', level ? 'Level ' + list.numberOf(level.scenarioId) : 'Endless');
    setText('stat1-label', level ? 'Target' : 'Score');
    setText('stat1', String(level ? level.goal : game.score));
    setText('stat2', level ? game.path.length + '/' + level.limit : String(game.path.length));
    setText('stat3-label', level ? 'Biggest' : 'Best');
    setText('stat3', String(level ? game.top : Math.max(game.score, best ? best.score : 0)));
    setText('goal-line', level ? '★ in ' + level.knownMinimumMoves + ' moves or fewer.' : '');
    setText('say', over ? '' : 'Tap a number, then an equal one right beside it.');
    drawCells();

    var banner = $('banner');
    banner.hidden = !over;
    banner.className = over && over !== 'won' && level ? 'banner lost' : 'banner';
    setText('banner-title', over === 'won' ? 'You reached ' + level.goal + '!'
      : !over ? ''
      : !level ? 'No pairs left: ' + game.score + ' points.'
      : over === 'moves' ? 'Out of moves.' : 'No pairs left.');
    setText('banner-detail', over === 'won' ? 'in ' + game.path.length + (game.path.length === 1 ? ' move.' : ' moves.') : '');
    setText('banner-note', over === 'won'
      ? (game.path.length < level.knownMinimumMoves ? '★ You beat our best mark!'
        : game.path.length === level.knownMinimumMoves ? '★ You matched our best mark!'
        : 'It can be done in ' + level.knownMinimumMoves + ' moves.')
      : over && level ? 'Try again, or undo a move.'
      : over && record ? 'New record!' : '');
    setText('banner-done', over === 'won' && list.numberOf(level.scenarioId) === list.total() ? 'You solved every level! More are on the way.' : '');

    $('btn-undo').hidden = !level;
    $('btn-undo').disabled = !game.path.length || over === 'won';
    if (!againTimer) setText('btn-restart', level ? 'Restart' : 'New game');
    setText('btn-change', 'All levels');
    $('btn-next').hidden = !(over === 'won' && list.numberOf(level.scenarioId) < list.total());
  }

  /** What this phone keeps under `key` for whoever is signed in, or null. */
  function mine(store, key) {
    var kept = read(store, key);
    return kept && kept.who === list.who() ? kept : null;
  }

  /** What the card of the list says about the endless game. */
  function drawEndless() {
    if (!list) return;
    var best = list.best();
    var line = $('endless-best');
    line.hidden = !best;
    setText('endless-best', best ? 'Your best: ' + best.score : '');
    setText('btn-endless', mine('localStorage', ENDLESS_KEY) ? 'Continue your game' : 'Play endless');
  }

  function keepGame() {
    var who = list.who();
    if (level) write('sessionStorage', LEVEL_KEY, over === 'won' ? null : { who: who, levelId: level.scenarioId, path: game.path });
    else write('localStorage', ENDLESS_KEY, over || !game.path.length ? null : { who: who, seed: game.seed, path: game.path });
  }

  /** An endless game is counted when it ends and when it is left, so it is never lost. */
  function bank() {
    if (game && !level && list.run(game.seed, game.path, game.score, game.top)) record = true;
  }

  function check() {
    if (level && game.top >= level.goal) over = 'won';
    else if (level && game.path.length >= level.limit) over = 'moves';
    else if (!hasPair(game.cells)) over = 'stuck';
    else over = null;
  }

  function tap(index) {
    if (!game || over) return;
    var from = selected;
    if (from === index) selected = null;
    else if (from !== null && move(game, from, index)) {
      selected = null;
      check();
      keepGame();
      if (over === 'won') list.solved(level.scenarioId, game.path.slice(), game.path.length);
      if (over && !level) bank();
      draw();
      // The new number sits where the sum was made, or one square down if the empty square was right under it.
      pop(from === index + SIZE ? from : index);
      return;
    } else selected = index;
    draw();
  }

  function pop(index) {
    var node = $('board').children[index];
    node.classList.remove('sz-cell--pop');
    void node.offsetWidth; // restarts the animation when the same square is used twice in a row
    node.classList.add('sz-cell--pop');
  }

  function show(playing) {
    $('game-card').hidden = !playing;
    $('picker-card').style.display = playing ? 'none' : 'block';
  }

  function open(next, nextLevel) {
    game = next;
    level = nextLevel;
    selected = null;
    record = false;
    clearTimeout(againTimer);
    againTimer = null;
    check();
    keepGame();
    show(true);
    draw();
  }

  /** A game picked from the list: it is brought into view. Starting it over or undoing leaves the screen where it is. */
  function enter(next, nextLevel) {
    open(next, nextLevel);
    if ($('game-card').scrollIntoView) $('game-card').scrollIntoView({ block: 'start' });
  }

  function startLevel(number) {
    var chosen = list.level(number);
    if (chosen) enter(deal(chosen.seed), chosen);
  }

  function newSeed() {
    var one = new Uint32Array(1);
    if (root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(one);
    else one[0] = Math.floor(Math.random() * 4294967296);
    return one[0];
  }

  function startEndless() {
    if (list.locked()) return;
    var kept = mine('localStorage', ENDLESS_KEY);
    var again = kept && Array.isArray(kept.path) ? replay(kept.seed, kept.path) : null;
    enter(again || deal(newSeed()), null);
  }

  function leave() {
    bank();
    write('sessionStorage', LEVEL_KEY, null);
    game = null;
    level = null;
    show(false);
    list.refresh();
    if ($('picker-card').scrollIntoView) $('picker-card').scrollIntoView({ block: 'start' });
  }

  function restart() {
    if (level) return open(deal(level.seed), level);
    // A long endless game is not thrown away by one stray tap.
    if (!over && game.path.length && !againTimer) {
      setText('btn-restart', 'Tap again to start over');
      againTimer = setTimeout(function () { againTimer = null; if (game) draw(); }, AGAIN_MS);
      return;
    }
    bank();
    write('localStorage', ENDLESS_KEY, null);
    open(deal(newSeed()), null);
  }

  function undo() {
    if (!level || !game.path.length || over === 'won') return;
    var back = replay(game.seed, game.path.slice(0, -1));
    if (back) open(back, level);
  }

  /** Signed out, or somebody else signed in: the board on screen was the other person's. */
  function signedOut() {
    // The account may only be unreadable for a moment: a level left half done comes back when it can be read again.
    if (game && level && list.locked()) list.whenPlayable(restore);
    game = null;
    level = null;
    show(false);
  }

  /** A level left half done in this tab is where it was after a reload. */
  function restore() {
    var kept = mine('sessionStorage', LEVEL_KEY);
    var number = kept ? list.numberOf(kept.levelId) : 0;
    if (!number || !Array.isArray(kept.path)) return;
    var chosen = list.level(number);
    var back = replay(chosen.seed, kept.path);
    if (back) enter(back, chosen);
  }

  var player = null; // who the board on screen belongs to

  function listDrawn() {
    if (!list) return; // the first drawing happens while the list is being made
    if (list.locked() || (player && list.who() !== player)) signedOut();
    player = list.who();
    drawEndless();
  }

  buildBoard();
  list = root.UrbanoPuzzleLevels.create({
    game: 'sumazo',
    root: $('levels'),
    needsAccount: true,
    onPlay: function (unused, number) { startLevel(number); },
    onDraw: listDrawn,
    aside: $('endless'),
  });
  drawEndless();
  $('btn-endless').addEventListener('click', startEndless);
  $('btn-next').addEventListener('click', function () { startLevel(list.numberOf(level.scenarioId) + 1); });
  $('btn-undo').addEventListener('click', undo);
  $('btn-restart').addEventListener('click', restart);
  $('btn-change').addEventListener('click', leave);
  root.addEventListener('pagehide', bank);
  // urbanoAuth.js declares UrbanoAuth with `const`: a global name, NOT a property of window (window.UrbanoAuth is undefined).
  if (typeof UrbanoAuth !== 'undefined' && UrbanoAuth.attachSignInButton) {
    UrbanoAuth.attachSignInButton($('btn-signin'), $('signin-status'), { accountLink: $('account-link') });
  }
  list.whenPlayable(restore);
})(typeof window !== 'undefined' ? window : globalThis);
