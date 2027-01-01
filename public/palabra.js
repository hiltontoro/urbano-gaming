// URBANO Palabra — the word of the day on a phone. Signed-in members only. The server keeps the word, marks every try and
// keeps the streak (/api/gaming/palabra); this page only types, sends and draws what comes back.
(function (root) {
  'use strict';

  var doc = root.document;
  var API = '/api/gaming/palabra';
  var LENGTH = 5;
  var ROWS = 6;
  var ACCOUNT_WAIT_MS = 6000;
  var KEY_ROWS = ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm'];
  var RANK = { miss: 1, near: 2, hit: 3 };
  var SQUARE = { hit: '\uD83D\uDFE8', near: '\uD83D\uDFEA', miss: '\u2B1B' }; // gold, purple, dark
  var LINK = 'https://gaming.urbanohn.com/palabra.html';

  var TEXT = {
    es: {
      back: '← Volver al inicio', tagline: 'La palabra del día', number: '· #{n}', loading: 'Cargando…',
      gateTitle: 'Para jugar necesitás tu cuenta', gateBody: 'Iniciá sesión o creá tu cuenta URBANO. Tu racha queda guardada en tu perfil.',
      gateProfile: 'Completá tu perfil para jugar.', gateFinish: 'Terminar mi perfil', gateButton: 'Iniciar sesión / Crear cuenta', board: 'Tus intentos', keyboard: 'Teclado',
      short: 'Faltan letras.', notAWord: 'Esa palabra no está en la lista.', tried: 'Ya probaste esa palabra.', newDay: 'Hay palabra nueva.',
      failed: 'No pudimos enviar tu intento. Probá de nuevo.', loadFailed: 'No pudimos cargar la palabra de hoy.', retry: 'Reintentar',
      send: 'Enviar', erase: 'Borrar', won1: '¡A la primera!', won: '¡La sacaste en {n}!', lost: 'Se acabaron los intentos',
      answerWas: 'La palabra era', played: 'Jugadas', rate: 'Ganadas', streak: 'Racha', best: 'Mejor racha', distribution: 'En cuántos intentos',
      share: 'Compartir', copied: 'Copiado. Pegalo donde querás.', copyFailed: 'No pudimos copiarlo.', next: 'Próxima palabra en {time}',
      tileHit: '{letter}, en su lugar', tileNear: '{letter}, está en otro lugar', tileMiss: '{letter}, no está',
    },
    en: {
      back: '← Back to home', tagline: 'Word of the day', number: '· #{n}', loading: 'Loading…',
      gateTitle: 'You need your account to play', gateBody: 'Sign in or create your URBANO account. Your streak is kept in your profile.',
      gateProfile: 'Finish your profile to play.', gateFinish: 'Finish my profile', gateButton: 'Sign in / Create account', board: 'Your tries', keyboard: 'Keyboard',
      short: 'Not enough letters.', notAWord: 'That word is not in the list.', tried: 'You already tried that word.', newDay: 'There is a new word.',
      failed: 'We could not send your try. Try again.', loadFailed: 'We could not load today’s word.', retry: 'Try again',
      send: 'Enter', erase: 'Delete', won1: 'First try!', won: 'You got it in {n}!', lost: 'Out of tries',
      answerWas: 'The word was', played: 'Played', rate: 'Won', streak: 'Streak', best: 'Best streak', distribution: 'Tries it took',
      share: 'Share', copied: 'Copied. Paste it anywhere.', copyFailed: 'We could not copy it.', next: 'Next word in {time}',
      tileHit: '{letter}, right place', tileNear: '{letter}, in the word, another place', tileMiss: '{letter}, not in the word',
    },
  };

  var $ = function (id) { return doc.getElementById(id); };

  var who; // the signed-in member; null when signed out; undefined until known
  var unfinished = false; // signed in, profile not finished
  var view = null; // what the server says about today
  var typed = '';
  var busy = false;
  var notice = null; // a key of TEXT
  var loadFailed = false;
  var round = 0; // answers that started for somebody else, or before a newer request, are dropped
  var reveal = -1; // the row that just arrived, to turn its tiles over
  var rolledFrom = null; // the day the countdown already asked again for
  var celebrated = null;

  function lang() {
    return root.UrbanoI18n && root.UrbanoI18n.getLang() === 'en' ? 'en' : 'es';
  }
  function t(key, vars) {
    var text = TEXT[lang()][key];
    return vars ? text.replace(/\{(\w+)\}/g, function (all, name) { return String(vars[name]); }) : text;
  }
  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---- the board and the keyboard, built once -----------------------------------------------------------------------------

  var tiles = [];
  var keys = {};

  function build() {
    var board = $('board');
    for (var r = 0; r < ROWS; r++) {
      var row = el('div', 'pl-row');
      var cells = [];
      for (var c = 0; c < LENGTH; c++) {
        var tile = el('div', 'pl-tile');
        tile.style.setProperty('--i', String(c));
        row.appendChild(tile);
        cells.push(tile);
      }
      board.appendChild(row);
      tiles.push({ row: row, cells: cells });
    }

    var pad = $('keys');
    KEY_ROWS.forEach(function (letters, index) {
      var row = el('div', 'pl-keyrow');
      if (index === 2) row.appendChild(keyButton('enter', 'wide'));
      letters.split('').forEach(function (letter) { row.appendChild(keyButton(letter)); });
      if (index === 2) row.appendChild(keyButton('erase', 'wide'));
      pad.appendChild(row);
    });
    // A tap must not leave the focus on a key, or the Enter of a real keyboard would type it again.
    pad.addEventListener('mousedown', function (event) { event.preventDefault(); });
    pad.addEventListener('click', function (event) {
      var button = event.target.closest('button');
      if (!button) return;
      var key = button.getAttribute('data-key');
      if (key === 'enter') submit();
      else if (key === 'erase') erase();
      else type(key);
    });
  }

  function keyButton(key, extra) {
    var button = el('button', 'key' + (extra ? ' ' + extra : ''), key.length === 1 ? key : '');
    button.type = 'button';
    button.setAttribute('data-key', key);
    keys[key] = button;
    return button;
  }

  // ---- typing --------------------------------------------------------------------------------------------------------------

  function canType() {
    return !!who && !!view && view.status === 'playing' && !busy;
  }

  function type(letter) {
    if (!canType() || typed.length >= LENGTH) return;
    typed += letter;
    notice = null;
    render();
  }

  function erase() {
    if (!canType() || !typed) return;
    typed = typed.slice(0, -1);
    notice = null;
    render();
  }

  function refuse(key) {
    notice = key;
    render();
    var row = tiles[view.rows.length] && tiles[view.rows.length].row;
    if (!row) return;
    row.classList.remove('shake');
    void row.offsetWidth; // start the animation again
    row.classList.add('shake');
  }

  function submit() {
    if (!canType()) return;
    if (typed.length < LENGTH) { refuse('short'); return; }
    busy = true;
    notice = null;
    render();
    var mine = round;
    var day = view.day;
    request({ method: 'POST', body: JSON.stringify({ word: typed, day: day }) }).then(function (answer) {
      if (mine !== round) return;
      busy = false;
      if (answer.ok) {
        typed = '';
        take(answer.body, answer.body.rows.length - 1);
      } else if (answer.code === 'NOT_A_WORD') {
        refuse('notAWord');
      } else if (answer.code === 'ALREADY_TRIED' || answer.code === 'FINISHED' || answer.code === 'DAY_CHANGED') {
        // The server has something this page does not show yet (another phone, a lost reply, midnight): ask again.
        typed = '';
        load(answer.code === 'ALREADY_TRIED' ? 'tried' : answer.code === 'DAY_CHANGED' ? 'newDay' : null);
      } else {
        refuse('failed');
      }
    });
  }

  // urbanoAuth.js declares UrbanoAuth with `const`: a global name, NOT a property of window (window.UrbanoAuth is undefined).
  function accounts() { return typeof UrbanoAuth === 'undefined' ? null : UrbanoAuth; }

  // ---- the server ----------------------------------------------------------------------------------------------------------

  function request(options) {
    return Promise.resolve()
      .then(function () { return accounts().getAccessToken(); })
      .then(function (access) {
        if (!access) return { ok: false, status: 401, body: {} };
        var headers = { Authorization: 'Bearer ' + access };
        if (options.body) headers['Content-Type'] = 'application/json';
        return root.fetch(API, { method: options.method, body: options.body, headers: headers, cache: 'no-store' }).then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (body) {
            return { ok: response.ok, status: response.status, code: body.code, body: body };
          });
        });
      })
      .catch(function () { return { ok: false, status: 0, body: {} }; });
  }

  function load(then) {
    if (!who) return;
    var mine = ++round;
    busy = true;
    loadFailed = false;
    render();
    request({ method: 'GET' }).then(function (answer) {
      if (mine !== round) return;
      busy = false;
      if (answer.ok) {
        notice = then || null;
        take(answer.body, -1);
      } else {
        view = null;
        loadFailed = true;
        render();
      }
    });
  }

  function take(next, justAdded) {
    if (view && view.day !== next.day) typed = '';
    view = next;
    reveal = justAdded;
    render();
    reveal = -1;
    if (justAdded >= 0 && next.status === 'won' && celebrated !== next.day) {
      celebrated = next.day;
      if (root.ugConfetti) root.ugConfetti();
    }
  }

  // ---- who is playing ------------------------------------------------------------------------------------------------------

  function identity(state) {
    var id = state && state.status === 'authenticated' ? state.gamingMemberId : null;
    var half = !!state && state.status === 'profile_incomplete';
    if (id === who && half === unfinished) return;
    who = id;
    unfinished = half;
    // whatever was on screen belonged to somebody else
    round += 1;
    view = null;
    typed = '';
    busy = false;
    notice = null;
    loadFailed = false;
    render();
    if (who) load();
  }

  function watchAccount() {
    var auth = accounts();
    if (!auth || typeof auth.getState !== 'function') { identity(null); return; }
    root.setTimeout(function () { if (who === undefined) identity(null); }, ACCOUNT_WAIT_MS);
    auth.getState({ remembered: true }).then(identity, function () { identity(null); });
    if (auth.onIdentityChange) auth.onIdentityChange(identity).catch(function () {});
    // What was read from this tab's memory did not hold: read again, and ask to sign in if the account cannot be read.
    if (auth.onRememberedMemberWrong) auth.onRememberedMemberWrong(function () { auth.getState().then(identity, function () { identity(null); }); });
    if (auth.onIdentityReset) auth.onIdentityReset(function () { identity(null); }).catch(function () {});
  }

  // ---- drawing -------------------------------------------------------------------------------------------------------------

  function render() {
    var words = doc.querySelectorAll('[data-pal]');
    for (var i = 0; i < words.length; i++) words[i].textContent = t(words[i].getAttribute('data-pal'));
    $('board').setAttribute('aria-label', t('board'));
    $('keys').setAttribute('aria-label', t('keyboard'));
    keys.enter.textContent = t('send');
    keys.erase.textContent = '⌫';
    keys.erase.setAttribute('aria-label', t('erase'));

    $('gate').hidden = who !== null;
    // signed in with the profile unfinished: the card must not ask to sign in again
    if (unfinished) { $('gate-title').textContent = t('gateFinish'); $('btn-gate').textContent = t('gateFinish'); }
    $('gate-body').textContent = t(unfinished ? 'gateProfile' : 'gateBody');
    $('number').textContent = view ? t('number', { n: view.number }) : '';

    renderBoard();

    var say = '';
    if (who === undefined || (who && !view && !loadFailed)) say = t('loading');
    else if (loadFailed) say = t('loadFailed');
    else if (notice) say = t(notice);
    $('say').textContent = say;
    $('btn-retry').hidden = !loadFailed;

    renderKeys();
    renderResult();
  }

  function renderBoard() {
    var rows = view ? view.rows : [];
    tiles.forEach(function (line, r) {
      var done = rows[r];
      var current = view && view.status === 'playing' && r === rows.length ? typed : '';
      // Once the game is over the empty rows go, so the result is next to the word.
      line.row.hidden = !!view && view.status !== 'playing' && r >= rows.length;
      line.row.classList.toggle('reveal', r === reveal);
      if (r !== rows.length) line.row.classList.remove('shake');
      line.cells.forEach(function (tile, c) {
        var letter = done ? done.word.charAt(c) : current.charAt(c);
        tile.textContent = letter;
        tile.className = 'pl-tile' + (done ? ' ' + done.marks[c] : letter ? ' typed' : '');
        if (done) {
          var key = done.marks[c] === 'hit' ? 'tileHit' : done.marks[c] === 'near' ? 'tileNear' : 'tileMiss';
          tile.setAttribute('role', 'img');
          tile.setAttribute('aria-label', t(key, { letter: letter.toUpperCase() }));
        } else {
          tile.removeAttribute('role');
          tile.removeAttribute('aria-label');
        }
      });
    });
  }

  function renderKeys() {
    var playing = !!view && view.status === 'playing';
    $('keys').hidden = !playing;
    if (!playing) return;
    var best = {};
    view.rows.forEach(function (row) {
      row.marks.forEach(function (mark, i) {
        var letter = row.word.charAt(i);
        if (!best[letter] || RANK[mark] > RANK[best[letter]]) best[letter] = mark;
      });
    });
    Object.keys(keys).forEach(function (key) {
      var button = keys[key];
      button.disabled = busy;
      if (key.length === 1) button.className = 'key' + (best[key] ? ' ' + best[key] : '');
    });
  }

  function renderResult() {
    var over = !!view && view.status !== 'playing';
    var box = $('result');
    box.hidden = !over;
    box.classList.toggle('ug-win', over && view.status === 'won');
    if (!over) return;
    var tries = view.rows.length;
    $('result-title').textContent = view.status === 'won' ? (tries === 1 ? t('won1') : t('won', { n: tries })) : t('lost');
    $('answer').textContent = view.answer || '';
    var stats = view.stats;
    $('st-played').textContent = String(stats.played);
    $('st-rate').textContent = (stats.played ? Math.round((100 * stats.won) / stats.played) : 0) + '%';
    $('st-streak').textContent = String(stats.streak);
    $('st-best').textContent = String(stats.best);
    var list = $('dist');
    list.textContent = '';
    var most = Math.max.apply(null, stats.distribution.concat(1));
    stats.distribution.forEach(function (count, i) {
      var item = el('li', view.status === 'won' && i === tries - 1 ? 'mine' : '');
      item.appendChild(el('b', '', String(i + 1)));
      var bar = el('span', '', String(count));
      bar.style.width = Math.round((100 * count) / most) + '%';
      item.appendChild(bar);
      list.appendChild(item);
    });
    tick();
  }

  // ---- the countdown and sharing -------------------------------------------------------------------------------------------

  function tick() {
    if (!view) return;
    var left = Math.max(0, Math.floor((Date.parse(view.nextAt) - Date.now()) / 1000));
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    $('next').textContent = t('next', { time: two(Math.floor(left / 3600)) + ':' + two(Math.floor(left / 60) % 60) + ':' + two(left % 60) });
    // Once per day shown: a phone with its clock ahead must not keep asking.
    if (left === 0 && !busy && rolledFrom !== view.day) {
      rolledFrom = view.day;
      load();
    }
  }

  function shareText() {
    var grid = view.rows.map(function (row) { return row.marks.map(function (mark) { return SQUARE[mark]; }).join(''); });
    var score = (view.status === 'won' ? view.rows.length : 'X') + '/' + ROWS;
    return ['URBANO Palabra #' + view.number + ' ' + score].concat(grid, [LINK]).join('\n');
  }

  function share() {
    if (!view || view.status === 'playing') return;
    var text = shareText();
    var nav = root.navigator;
    var copy = function () {
      var done = nav.clipboard ? nav.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
      done.then(function () { notice = 'copied'; render(); }, function () { notice = 'copyFailed'; render(); });
    };
    if (nav.share) nav.share({ text: text }).catch(function (err) { if (!err || err.name !== 'AbortError') copy(); });
    else copy();
  }

  // ---- start ----------------------------------------------------------------------------------------------------------------

  build();
  $('btn-gate').addEventListener('click', function () {
    var header = $('btn-signin');
    if (header) header.click();
  });
  $('btn-retry').addEventListener('click', function () { load(); });
  $('btn-share').addEventListener('click', share);
  doc.addEventListener('keydown', function (event) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    var from = event.target;
    var inside = from && from.closest ? from.closest.bind(from) : function () { return null; };
    if (inside('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return; // the sign-in window types its own
    if (event.key === 'Enter') {
      if (inside('button, a')) return; // it presses what has the focus
      submit();
    } else if (event.key === 'Backspace') {
      erase();
    } else if (event.key && event.key.length === 1) {
      var letter = event.key.toLowerCase();
      if (letter !== 'ñ') letter = letter.normalize('NFD').charAt(0);
      if (/^[a-zñ]$/.test(letter)) type(letter);
    }
  });
  if (root.UrbanoI18n && root.UrbanoI18n.onChange) root.UrbanoI18n.onChange(render);
  root.setInterval(function () { if (view && view.status !== 'playing') tick(); else if (view && Date.now() >= Date.parse(view.nextAt)) tick(); }, 1000);

  if (accounts() && accounts().attachSignInButton) {
    accounts().attachSignInButton($('btn-signin'), $('signin-status'), { accountLink: $('account-link') });
  }
  render();
  watchAccount();
})(window);
