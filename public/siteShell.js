/* Presentation only: keep application controls, identity bindings and game nodes intact. */
(function () {
  'use strict';
  var body = document.body;
  if (!body || body.dataset.ugShellReady) return;
  body.dataset.ugShellReady = 'true';
  var header = document.querySelector('.shell-header');
  var isHome = !!document.querySelector('.shell-header .header-row .menu-btn');
  var sessionMenu = document.querySelector('dialog.session-menu');
  var sessionButton = document.querySelector('.brand .session-menu-btn');
  var originalChildren = Array.from(body.children);
  if (!header) {
    header = document.createElement('header');
    header.className = 'shell-header';
    body.insertBefore(header, body.firstChild);
  }
  header.classList.add('ug-site-header');
  var brandMarkup = '<a class="brand-link" href="https://urbanohn.com/" aria-label="URBANO — ir a urbanohn.com"><img class="ug-logo" src="/assets/brand/urbano-horizontal.png" alt="URBANO" width="120" height="29"></a><a class="brand-badge" href="/" aria-label="URBANO Gaming — inicio">Gaming</a>';
  if (isHome) header.querySelector('.brand').innerHTML = brandMarkup;
  if (!isHome) {
    var brand = header.querySelector('.brand');
    // Game-specific headings/badges belong to the content, not to the shared logo.
    if (brand && !brand.querySelector('a')) {
      var intro = document.createElement('div');
      intro.className = 'ug-page-intro ug-frame';
      intro.appendChild(brand);
      header.insertAdjacentElement('afterend', intro);
      brand = null;
    }
    if (!brand) {
      brand = document.createElement('div');
      brand.className = 'brand';
      header.insertBefore(brand, header.firstChild);
    }
    brand.innerHTML = brandMarkup;
    if (!header.querySelector('#btn-signin, #account-link')) {
      var profile = document.createElement('a');
      profile.className = 'ug-profile-shortcut';
      profile.href = '/profile.html';
      profile.setAttribute('aria-label', 'Ver mi perfil');
      profile.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 19.6c1.3-3.1 3.9-4.7 7-4.7s5.7 1.6 7 4.7"/></svg>';
      header.appendChild(profile);
      // The pages of a past event stay exactly as they were.
      if (!/halloween/.test(location.pathname)) keepPlace(profile);
    } else if (/\/(sala|level33)(\.html)?$/.test(location.pathname)) {
      // The party-game rooms have the popup of urbanoMenu.js already, but its profile link replaced the room (Founder, 2026-12-27).
      profileApart('#account-link, .ug-account-menu a[href="/profile.html"], .ug-drawer a[href="/profile.html"]');
    }
  }
  // Session pages already own a language-aware dialog. Reuse its controls and listeners.
  if (sessionMenu && sessionButton) {
    sessionButton.classList.add('menu-btn', 'ug-burger');
    header.insertBefore(sessionButton, header.firstChild);
    sessionMenu.classList.add('ug-drawer');
    var sessionInner = sessionMenu.querySelector('.session-menu-inner');
    var sessionLangs = sessionMenu.querySelector('.session-langs');
    var addedLinks = [];
    [['/rewards.html', 'Premios', 'Rewards'], ['/profile.html', 'Ver mi perfil', 'My profile']].forEach(function (item) {
      var link = document.createElement('a');
      link.className = 'ug-link'; link.href = item[0];
      link.addEventListener('click', function () { sessionMenu.close(); });
      sessionInner.insertBefore(link, sessionLangs);
      addedLinks.push([link, item]);
    });
    var admin = document.createElement('a');
    admin.className = 'ug-link'; admin.href = '/admin.html'; admin.textContent = 'Admin'; admin.hidden = true;
    admin.setAttribute('data-ug-admin-link', '');
    sessionInner.insertBefore(admin, sessionLangs);
    function labelSessionLinks() {
      addedLinks.forEach(function (pair) { pair[0].textContent = pair[1][document.documentElement.lang === 'en' ? 2 : 1]; });
    }
    labelSessionLinks();
    sessionLangs.addEventListener('click', labelSessionLinks);
  }
  var skip = /^(SCRIPT|STYLE|LINK|DIALOG|NOSCRIPT|TEMPLATE)$/;
  originalChildren.forEach(function (node) {
    if (node === header || skip.test(node.tagName)) return;
    // Never constrain overlays, sheets, live canvases or screen-reader announcements.
    if (node.matches('.overlay,.modal,.menu,.sheet,.sheet-scrim,.sala-overlay,.pz-board,.sr-only,.visually-hidden,#modalRoot,#stage,#viewport,#controls,#connection,#notice,#announce,#dock,#closer,#syncDebugPanel')) return;
    if (getComputedStyle(node).position === 'fixed' || getComputedStyle(node).position === 'absolute') return;
    node.classList.add('ug-frame');
  });
  // The password page already has a logo-only header. Keep just the common one.
  var oldPasswordHeader = body.querySelector(':scope > header:not(.shell-header)');
  if (oldPasswordHeader && location.pathname === '/password.html') oldPasswordHeader.hidden = true;
  // Keep a 1920x1080 presentation canvas fitted BELOW the header, without changing its game model.
  if (body.classList.contains('ug-presentation')) {
    function fitScreen() {
      var height = document.fullscreenElement ? 0 : 72;
      body.style.setProperty('--ug-screen-scale', String(Math.min(innerWidth / 1920, Math.max(0, innerHeight - height) / 1080)));
    }
    fitScreen();
    window.addEventListener('resize', fitScreen);
    document.addEventListener('fullscreenchange', fitScreen);
  }

  // A game is not left to see the profile: these links open it in another tab. urbanoMenu.js builds its drawer and its popup after
  // this script, so the press is caught on the way down.
  function apart(link) { link.target = '_blank'; link.rel = 'noopener'; }
  function profileApart(links) {
    document.addEventListener('click', function (event) {
      var link = event.target && event.target.closest && event.target.closest(links);
      if (link) apart(link);
    }, true);
  }

  // The account button of a page with no sign-in control (a room, a table, the host screen, a VS game) used to go straight to the
  // profile, and the game was left behind (Founder, 2026-12-27). It now opens a small popup where the person is: their username and
  // their profile, in another tab. There is no "sign out" in it: a stray tap in the middle of a game would end the session.
  function keepPlace(trigger) {
    var pop, who, name, go, label, note, asked = 0;
    function el(tag, className) { var made = document.createElement(tag); if (className) made.className = className; return made; }
    apart(trigger); // also where no popup opens (an old browser, a press with Ctrl or Cmd), the game is not left
    profileApart('.ug-drawer a[href="/profile.html"]'); // the menu drawer's profile link too
    if (!window.HTMLDialogElement || !HTMLDialogElement.prototype.showModal) return;

    function build() {
      pop = el('dialog', 'ug-account-menu'); // drawn by urbanoMenu.css, like the popup of the other pages
      pop.id = 'ug-account-popup'; // the games that hand the screen back to a new question close it by this name
      var list = el('div');
      list.setAttribute('tabindex', '-1');
      list.setAttribute('autofocus', '');
      who = el('p', 'ug-hello');
      name = el('span', 'pk-choice-name'); // the class sessionSpanish.js never translates: a username is not a word
      who.appendChild(name);
      go = el('a', 'ug-link');
      go.href = '/profile.html';
      apart(go);
      label = el('span');
      var arrow = el('span');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      arrow.style.marginLeft = 'auto';
      go.appendChild(label);
      go.appendChild(arrow);
      note = el('p', 'ug-hello');
      note.style.paddingTop = '0'; // it belongs to the link above it
      [who, go, note].forEach(function (part) { list.appendChild(part); });
      pop.appendChild(list);
      document.body.appendChild(pop);
      go.addEventListener('click', function () { pop.close(); });
      // A press on the dimmed page reports the dialog itself; anything inside reports one of its parts.
      pop.addEventListener('click', function (event) { if (event.target === pop) pop.close(); });
      if (typeof UrbanoAuth !== 'undefined' && UrbanoAuth.onIdentityReset) {
        // Whoever was named here is not signed in any more: their name does not stay on screen.
        Promise.resolve(UrbanoAuth.onIdentityReset(function () { asked += 1; pop.close(); })).catch(function () {});
      }
    }

    trigger.setAttribute('aria-label', 'Mi cuenta');
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.addEventListener('click', function (event) {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return; // a tab or a window was asked for: the link does that
      event.preventDefault();
      if (!pop) build();
      var mine = ++asked;
      var en = document.documentElement.lang === 'en';
      pop.setAttribute('aria-label', en ? 'My account' : 'Mi cuenta');
      who.hidden = true;
      name.textContent = '';
      label.textContent = en ? 'View my profile' : 'Ver mi perfil';
      note.textContent = en ? 'Opens in another tab' : 'Se abre en otra pestaña';
      var at = trigger.getBoundingClientRect();
      if (at.bottom > 0) { // under the icon that was pressed, wherever a wide screen puts it
        pop.style.top = Math.round(at.bottom + 8) + 'px';
        pop.style.right = Math.max(12, Math.round(document.documentElement.clientWidth - at.right)) + 'px';
      }
      pop.showModal();
      if (typeof UrbanoAuth === 'undefined' || !UrbanoAuth.getState) return; // a page without accounts: the link alone
      UrbanoAuth.getState().then(function (state) {
        if (mine !== asked) return; // another press, or another person, since this was asked
        if (state.status === 'authenticated' && state.displayName) {
          name.textContent = state.displayName;
          who.hidden = false;
        } else if (state.status === 'unauthenticated') {
          label.textContent = en ? 'Sign in' : 'Iniciar sesión';
        }
      }).catch(function () {}); // the link to the profile is already there
    });
  }
/* A visual hint from the EXISTING server-confirmed portal check; never a permission grant. */
(function () {
  var header = document.querySelector('.ug-site-header');
  if (!header) return;
  var hint = document.createElement('span'); hint.className = 'ug-admin-indicator'; hint.setAttribute('role', 'img'); hint.setAttribute('aria-label', 'Admin Portal'); hint.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/></svg>'; hint.hidden = true; header.appendChild(hint);
  function paint() {
    var confirmed = !!header.querySelector('.ug-admin-pill:not([hidden])');
    if (location.pathname === '/admin.html') { var gate = document.getElementById('gate'); confirmed = !!(gate && gate.hidden && document.getElementById('portal').children.length); }
    if (hint.hidden === confirmed) hint.hidden = !confirmed;
  }
  new MutationObserver(paint).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  if (typeof UrbanoAuth !== 'undefined' && UrbanoAuth.onIdentityReset) Promise.resolve(UrbanoAuth.onIdentityReset(function () { hint.hidden = true; })).catch(function () {});
  paint();
})();

})();
