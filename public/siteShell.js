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
