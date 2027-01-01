/*
 * URBANO Gaming — the shared header pieces (Founder, 2026-12-13), one file for every page with a .shell-header:
 *   - the header stays in place while the page scrolls;
 *   - one header at every width, phone and computer alike (Founder, 2026-12-14): a menu button on the left, the URBANO logo in
 *     the middle and the account on the right (the Home has its own header; the other pages get this one);
 *   - ES/EN is quiet, and lives inside the menu;
 *   - the account is an icon: signed out it opens the sign-in window, signed in it opens the account choices;
 *   - the owner sees an "Admin" button. Showing it grants nothing: the portal asks the server again.
 * Presentation only. If this file does not load, each page keeps the header it already has.
 */
(function () {
  "use strict";
  var header = document.querySelector(".shell-header");
  if (!header) return;

  // The same person the Home draws on its account button.
  var PERSON = 'url("data:image/svg+xml,' + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='#000' stroke-width='1.7' stroke-linecap='round'><circle cx='12' cy='8.5' r='3.6'/><path d='M5 19.6c1.3-3.1 3.9-4.7 7-4.7s5.7 1.6 7 4.7'/></svg>") + '")';

  var CSS = [
    ".shell-header{position:sticky;top:0;z-index:30;background:#0a0a0a}",
    ".shell-header .lang-switch{border-color:transparent}",
    ".shell-header .lang-switch button{font-weight:600;color:var(--muted,#98948b);background:transparent}",
    ".shell-header .lang-switch button[aria-pressed=true]{color:var(--ink,#f5f1e8);background:transparent;text-decoration:underline;text-underline-offset:6px;text-decoration-color:#7c3aed;text-decoration-thickness:2px}",
    ".shell-header .lang-trigger{border-color:transparent;background:transparent;color:var(--muted,#98948b)}",
    ".ug-admin-pill{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid rgba(124,58,237,.6);color:#f5f1e8;font-size:12.5px;font-weight:700;text-decoration:none;flex:none}",
    ".ug-admin-pill[hidden]{display:none}",
    ".ug-burger{display:inline-flex;flex:none;width:44px;height:44px;min-height:0;margin:0;padding:0;align-items:center;justify-content:center;border-radius:99px;border:1px solid rgba(245,241,232,.22);background:transparent;color:#f5f1e8;cursor:pointer}",
    // The menu is the Home's (public/index.html, .menu): the same order, sizes and colours, on every page.
    ".ug-drawer{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0 16px calc(24px + env(safe-area-inset-bottom));border:0;background:radial-gradient(560px 340px at 100% 0%,rgba(124,58,237,.22),rgba(124,58,237,0) 70%),#0a0a0a;color:#f5f1e8;font-family:inherit;overflow-y:auto;overscroll-behavior:contain}",
    ".ug-drawer[open]{display:flex;flex-direction:column}",
    ".ug-drawer::backdrop{background:#0a0a0a}",
    ".ug-drawer .ug-drawer-inner{flex:1 0 auto;display:flex;flex-direction:column}",
    // The close button sits where the menu button was, and stays on screen however far the menu is scrolled.
    ".ug-drawer .ug-top{position:sticky;top:0;z-index:1;flex:none;display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;column-gap:8px;margin:0 -16px;padding:14px 16px 6px;background:radial-gradient(560px 340px at 100% 0%,rgba(124,58,237,.22),rgba(124,58,237,0) 70%),#0a0a0a}",
    "@media (min-width:900px){.ug-drawer .ug-top{padding-inline:max(24px,calc(50% - 520px))}}",
    ".ug-drawer .ug-brand{justify-self:center;display:inline-flex;align-items:center;gap:9px;white-space:nowrap}",
    ".ug-drawer .ug-brand img{display:block;width:120px;height:auto}",
    ".ug-drawer .ug-tag{display:inline-block;padding:2px 7px 2px 8px;border:1px solid #7c3aed;border-radius:999px;color:#b57cff;font-size:10px;font-weight:800;letter-spacing:.12em;line-height:1.5;text-transform:uppercase}",
    ".ug-drawer .ug-nav{box-sizing:border-box;width:100%;max-width:560px;margin:16px auto 0;padding:0 14px}",
    ".ug-drawer a.ug-link{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:72px;font-size:28px;font-weight:800;letter-spacing:-.015em;line-height:1.2;color:#f5f1e8;text-decoration:none;border-bottom:1px solid #2a2a2a}",
    ".ug-drawer a.ug-link svg{flex:none;color:#9b9689}",
    ".ug-drawer a.ug-link[aria-current=page] span{position:relative}",
    ".ug-drawer a.ug-link[aria-current=page] span::before{content:\"\";position:absolute;top:50%;left:-12px;width:4px;height:26px;margin-top:-13px;border-radius:4px;background:#b57cff}",
    ".ug-drawer a.ug-link[hidden]{display:none}",
    // At the foot, as on the Home: the account in two columns, then the language.
    ".ug-drawer .ug-foot{box-sizing:border-box;width:100%;max-width:560px;margin:auto auto 0;padding:24px 14px 0}",
    ".ug-drawer .ug-account{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}",
    ".ug-drawer .ug-account[hidden]{display:none}",
    ".ug-drawer .ug-account .ug-link{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:100%;min-height:46px;margin:0;padding:10px;border:1px solid transparent;border-radius:999px;background:#f5f1e8;color:#0a0a0a;font-family:inherit;font-size:14px;font-weight:700;letter-spacing:0;line-height:1.2;text-align:center;cursor:pointer}",
    ".ug-drawer .ug-account .ug-quiet{background:rgba(10,10,10,.35);color:#f5f1e8;border-color:rgba(245,241,232,.46)}",
    ".ug-drawer .ug-account .ug-link[hidden]{display:none}",
    ".ug-drawer .ug-account .ug-wide,.ug-drawer .ug-account p,.ug-drawer .ug-account .ug-admin{grid-column:1 / -1}",
    ".ug-drawer .ug-account p{margin:0;font-size:16px;font-weight:700;overflow-wrap:anywhere}",
    ".ug-drawer .ug-account p[hidden]{display:none}",
    ".ug-drawer .ug-account .ug-note{color:#ffb4a9;font-size:14px;font-weight:600}",
    ".ug-drawer .ug-account a.ug-admin{justify-self:center;padding:8px 12px;color:#807b71;font-size:12px;text-decoration:none}",
    ".ug-drawer .ug-account a.ug-admin[hidden]{display:none}",
    ".ug-drawer .ug-langs{padding-top:18px}",
    ".ug-drawer .ug-langs p{margin:0 0 8px;color:#9b9689;font-size:14px;font-weight:600}",
    ".ug-drawer .ug-seg{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:4px;border:1px solid #2a2a2a;border-radius:999px;background:#161616}",
    ".ug-drawer .ug-seg button{min-height:48px;margin:0;padding:4px;border:1px solid transparent;border-radius:999px;background:transparent;color:#9b9689;font-family:inherit;font-size:14px;font-weight:700;line-height:1.25;cursor:pointer}",
    ".ug-drawer .ug-seg button[aria-pressed=true]{border-color:rgba(181,124,255,.6);background:rgba(124,58,237,.24);color:#f5f1e8}",
    ".ug-drawer .ug-close{display:flex}",
    "@media (max-height:640px){.ug-drawer .ug-nav{margin-top:6px}.ug-drawer .ug-nav a.ug-link{min-height:58px;font-size:24px}.ug-drawer .ug-foot{padding-top:16px}.ug-drawer .ug-langs{padding-top:12px}}",
    "@media (max-height:480px){.ug-drawer .ug-nav{margin-top:0}.ug-drawer .ug-nav a.ug-link{min-height:52px;font-size:22px}}",
    // Landscape phones: two columns, so account and language are on screen when the menu opens.
    "@media (max-height:520px) and (min-width:560px){.ug-drawer .ug-nav,.ug-drawer .ug-foot{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px;max-width:640px}.ug-drawer .ug-foot{align-items:end}.ug-drawer .ug-account .ug-link{min-height:58px}.ug-drawer .ug-langs{padding-top:0}}",
    "@media (max-width:899px){.shell-header{padding-bottom:8px}}",
    ".ug-has-drawer .header-tools .lang-switch{display:none}",
    ".ug-logo{display:block;width:120px;height:auto}",
    "@media (max-width:374px){.ug-logo{width:100px}}",
    ".ug-account-menu{position:fixed;top:64px;right:12px;bottom:auto;left:auto;margin:0;width:min(280px,calc(100vw - 24px));padding:0;border:1px solid rgba(124,58,237,.3);border-radius:18px;background:radial-gradient(130% 60% at 100% 0%,rgba(124,58,237,.17),transparent 64%) #0a0a0a;color:#f5f1e8;box-shadow:0 24px 60px rgba(0,0,0,.6),0 0 40px -8px rgba(124,58,237,.4);font-family:inherit}",
    ".ug-account-menu::backdrop{background:rgba(6,6,8,.68)}",
    ".ug-account-menu > div{padding:6px 18px 10px}",
    ".ug-account-menu .ug-hello{margin:0;padding:12px 0 10px;font-size:13px;font-weight:600;color:var(--muted,#98948b);overflow-wrap:anywhere}",
    ".ug-account-menu .ug-link{display:flex;align-items:center;width:100%;min-height:50px;margin:0;padding:0;border:0;border-top:1px solid #1f1f1f;background:transparent;color:#f5f1e8;font-family:inherit;font-size:16px;font-weight:700;text-align:left;text-decoration:none;cursor:pointer}",
    ".ug-account-menu .ug-link[hidden]{display:none}",
    // The list takes the focus on opening, so no choice looks pre-selected after a tap; a keyboard still sees where it is.
    ".ug-account-menu > div:focus{outline:none}",
    ".ug-account-menu .ug-link:focus-visible{outline:2px solid #b57cff;outline-offset:2px;border-radius:8px}",
    // The account icon. Every rule hangs from .ug-account-icons, which is set only where this header has an account control.
    ".shell-header.ug-account-icons{padding-bottom:8px;display:grid;grid-template-columns:44px minmax(0,1fr) minmax(44px,auto);align-items:center;column-gap:8px}",
    ".ug-account-icons > .ug-burger{grid-column:1;grid-row:1}",
    ".ug-account-icons > .brand{grid-column:2;grid-row:1;justify-self:center;min-width:0}",
    ".ug-account-icons > .header-tools,.ug-account-icons > #btn-signin{grid-column:3;grid-row:1;justify-self:end}",
    ".ug-account-icons > .header-tools{display:flex;margin:0}",
    // It may shrink: a worded button (access could not be checked) then stays on screen beside "Sign out".
    ".ug-account-icons .account-group{flex:0 1 auto}",
    // The owner still reaches the portal from the menu and from the account choices.
    ".ug-account-icons .ug-admin-pill{display:none}",
    // Never !important on display here: /urbanoAuth.js hides the control with an inline style and that has to keep winning.
    ".shell-header.ug-account-icons #btn-signin:not([data-urbano-state=unavailable]),.shell-header.ug-account-icons #account-link:not([hidden]){display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;min-width:44px;min-height:44px;margin:0;padding:0;border-radius:99px;border:1px solid rgba(245,241,232,.22);background:transparent;box-shadow:none;color:#f5f1e8;font-size:0;line-height:0;letter-spacing:0;overflow:hidden}",
    // A page may hide its button with the attribute. Same weight as the rule above, so the colour rules below still win.
    ".shell-header.ug-account-icons #btn-signin[hidden]{display:none}",
    ".shell-header.ug-account-icons #btn-signin:not([data-urbano-state=unavailable])::before,.shell-header.ug-account-icons #account-link:not([hidden])::before{content:\"\";width:22px;height:22px;background:currentColor;-webkit-mask:" + PERSON + " center/contain no-repeat;mask:" + PERSON + " center/contain no-repeat}",
    ".shell-header.ug-account-icons #btn-signin[data-urbano-state=authenticated],.shell-header.ug-account-icons #account-link:not([hidden]){border-color:#b57cff;color:#b57cff}",
    // An unfinished account: the ring turns amber and a dot appears, so it does not rest on colour alone.
    ".shell-header.ug-account-icons #btn-signin[data-urbano-state=profile_incomplete]{position:relative;border-color:var(--ember,#f59e0b);color:var(--ember,#f59e0b)}",
    ".shell-header.ug-account-icons #btn-signin[data-urbano-state=profile_incomplete]::after{content:\"\";position:absolute;top:6px;right:6px;width:8px;height:8px;border-radius:50%;background:currentColor}",
    // Signed in, "Sign out" lives in the account choices. Where those cannot be built, the header keeps its own link.
    ".ug-has-account-menu #account-link:not([hidden]) ~ [data-urbano-signout],.ug-has-account-menu #btn-signin[data-urbano-state=authenticated] ~ [data-urbano-signout]{display:none !important}",
    // A session that could not be verified keeps its worded buttons, on a row of their own.
    ".shell-header.ug-account-icons:has(#btn-signin[data-urbano-state=unavailable]) > .header-tools,.shell-header.ug-account-icons > #btn-signin[data-urbano-state=unavailable]{grid-column:1 / -1;grid-row:2;justify-self:end}",
    "@media (max-width:374px){.shell-header.ug-account-icons{padding-left:10px;padding-right:10px;column-gap:4px}.ug-account-icons .brand,.ug-account-icons .brand-link{gap:6px}}",
    // A contrast theme paints over backgrounds, which is what draws the figure and the dot: name a system colour (same selectors).
    "@media (forced-colors:active){.shell-header.ug-account-icons #btn-signin:not([data-urbano-state=unavailable])::before,.shell-header.ug-account-icons #account-link:not([hidden])::before,.shell-header.ug-account-icons #btn-signin[data-urbano-state=profile_incomplete]::after{background:ButtonText}}"
  ].join("\n");

  // The linked stylesheet also works on the presentation/station pages with strict CSP.
  if (!document.querySelector("link[data-urbano-menu-css]")) {
    var style = document.createElement("style");
    style.setAttribute("data-urbano-menu-style", "");
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  var i18n = window.UrbanoI18n || null;
  function make(tag, attrs, text) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (name) { el.setAttribute(name, attrs[name]); });
    if (text) el.textContent = text;
    return el;
  }
  function svg(path) {
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="' + path + '"/></svg>';
  }

  // ---- the URBANO logo, the one the Home shows, in place of the square mark and the word ------------------------------------------

  var mark = header.querySelector(".brand-mark");
  var brandLink = mark && mark.closest("a");
  if (brandLink) {
    brandLink.textContent = "";
    brandLink.appendChild(make("img", { "class": "ug-logo", src: "/assets/brand/urbano-horizontal.png", width: "120", height: "29", alt: "URBANO" }));
  }

  // ---- the menu, for the pages that do not bring their own ------------------------------------------------------------------------

  var drawerAdmin = document.querySelector(".ug-drawer [data-ug-admin-link]");
  if (!document.querySelector(".menu-btn") && window.HTMLDialogElement && HTMLDialogElement.prototype.showModal) {
    var burger = make("button", { type: "button", "class": "ug-burger", "aria-haspopup": "dialog", "aria-label": "Menú" });
    burger.innerHTML = svg("M4 7h16M4 12h16M4 17h16");
    if (i18n) burger.setAttribute("data-i18n-attr", "aria-label:home.menu.label");

    var drawer = make("dialog", { "class": "ug-drawer", "aria-label": "Menú" });
    var inner = make("div", { "class": "ug-drawer-inner" });
    var top = make("div", { "class": "ug-top" });
    var close = make("button", { type: "button", "class": "ug-burger ug-close", "aria-label": "Cerrar menú" });
    close.innerHTML = svg("M6 6l12 12M18 6L6 18");
    if (i18n) close.setAttribute("data-i18n-attr", "aria-label:home.menu.close");
    top.appendChild(close);
    var brand = make("span", { "class": "ug-brand", "aria-hidden": "true" });
    brand.appendChild(make("img", { src: "/assets/brand/urbano-horizontal.png", width: "120", height: "29", alt: "" }));
    brand.appendChild(make("span", { "class": "ug-tag" }, "Gaming"));
    top.appendChild(brand);
    inner.appendChild(top);

    var nav = make("nav", { "class": "ug-nav", "aria-label": "Navegación principal" });
    if (i18n) nav.setAttribute("data-i18n-attr", "aria-label:shell.nav.label");
    var profileItem = null;
    [["/", "shell.nav.home", "Inicio"], ["/#experiences", "shell.nav.experiences", "Experiencias"],
      ["/rewards.html", "shell.nav.rewards", "Premios"],
      ["/profile.html", "auth.profile.title", "Mi perfil"]].forEach(function (item) {
      var link = make("a", { "class": "ug-link", href: item[0] });
      var words = make("span", {}, item[2]);
      if (i18n && i18n.has(item[1])) words.setAttribute("data-i18n", item[1]);
      link.appendChild(words);
      // As on the Home: the page you are on is marked, the others point onwards.
      if (item[0] === location.pathname) link.setAttribute("aria-current", "page");
      else link.innerHTML += svg("M9.5 6l6 6-6 6"); // the big screen loads this file: markup only from fixed text
      link.addEventListener("click", function () { drawer.close(); });
      nav.appendChild(link);
      if (item[0] === "/profile.html") profileItem = link;
    });
    inner.appendChild(nav);

    var foot = make("div", { "class": "ug-foot" });
    var showAccount = menuAccount(foot, drawer, profileItem);

    // Only where the page already offers the two languages.
    if (i18n && header.querySelector(".lang-switch")) {
      var langs = make("div", { "class": "ug-langs", role: "group", "aria-label": "Idioma", "data-i18n-attr": "aria-label:shell.lang.label" });
      var named = make("p", {}, "Idioma");
      if (i18n.has("shell.lang.label")) named.setAttribute("data-i18n", "shell.lang.label");
      langs.appendChild(named);
      var seg = make("div", { "class": "ug-seg" });
      [["es", "Español"], ["en", "English"]].forEach(function (pair) {
        seg.appendChild(make("button", { type: "button", "data-lang": pair[0], lang: pair[0], "aria-pressed": "false" }, pair[1]));
      });
      langs.appendChild(seg);
      foot.appendChild(langs);
      document.documentElement.classList.add("ug-has-drawer");
    }
    inner.appendChild(foot);

    drawer.appendChild(inner);
    header.insertBefore(burger, header.firstChild);
    document.body.appendChild(drawer);
    burger.addEventListener("click", function () { drawer.showModal(); showAccount(); });
    close.addEventListener("click", function () { drawer.close(); });
    if (i18n) { i18n.apply(drawer); i18n.apply(header); }
  }

  // ---- the account at the foot of the menu, as on the Home: the two ways in, or the person with their profile and the way out --------

  // Returns the function that paints it each time the menu is opened: from what the header's control already shows, or, on a page
  // without one (a game), from the account module. Until that is known, and when it cannot be known, the plain profile link stays.
  function menuAccount(foot, drawer, profileItem) {
    var box = make("div", { "class": "ug-account", hidden: "" });
    function keyed(node, key) { if (i18n && i18n.has(key)) node.setAttribute("data-i18n", key); return node; }
    function greeting(name) { return i18n && i18n.has("auth.btn.hi") ? i18n.t("auth.btn.hi", { name: name }) : "Hola, " + name; }

    var hello = make("p", { hidden: "" });
    box.appendChild(hello);
    var entries = [["unauthenticated", "login", "auth.login", "Iniciar sesión", "ug-link"],
      ["unauthenticated", "register", "auth.register", "Crear cuenta", "ug-link ug-quiet"],
      ["profile_incomplete", "", "auth.btn.finish", "Terminá de crear tu cuenta", "ug-link ug-wide"]].map(function (item) {
      var button = keyed(make("button", { type: "button", "class": item[4], hidden: "" }, item[3]), item[2]);
      button.addEventListener("click", function () {
        drawer.close();
        // The window is urbanoAuth.js's. A page that never attached one sends the person to the profile, which has it.
        if (typeof UrbanoAuth !== "undefined" && UrbanoAuth.openSignIn && UrbanoAuth.openSignIn(item[1] ? { mode: item[1] } : undefined)) return;
        profileItem.click();
      });
      box.appendChild(button);
      return { state: item[0], mode: item[1], button: button };
    });

    var account = header.querySelector("#account-link");
    var mine = keyed(make("a", { "class": "ug-link", href: (account && account.getAttribute("href")) || "/profile.html", hidden: "" }, "Ver mi perfil"), "auth.profile.title");
    mine.addEventListener("click", function () { drawer.close(); });
    var out = keyed(make("button", { type: "button", "class": "ug-link ug-quiet", hidden: "" }, "Cerrar sesión"), "auth.signOut");
    var note = make("p", { "class": "ug-note", role: "alert", hidden: "" });
    out.addEventListener("click", function () {
      // the header's own way out where there is one, with its error handling; the portal's button also clears what it had on screen
      var exit = header.querySelector("#btn-signout") || header.querySelector("[data-urbano-signout]");
      if (exit) { drawer.close(); return exit.click(); }
      if (typeof UrbanoAuth === "undefined" || !UrbanoAuth.signOut) return;
      note.hidden = true;
      Promise.resolve(UrbanoAuth.signOut()).then(function (result) {
        // Still signed in: the menu stays and says why.
        if (result && result.status === "error") { note.textContent = result.message; note.hidden = false; return; }
        drawer.close();
      }, function () {});
    });
    drawerAdmin = keyed(make("a", { "class": "ug-admin", href: "/admin.html", hidden: "" }, "Acceso admin"), "auth.adminAccess");
    [mine, out, note, drawerAdmin].forEach(function (node) { box.appendChild(node); });
    foot.appendChild(box);

    var control = header.querySelector("#btn-signin");
    var reading = 0;
    function paint(state, hi) {
      // On a page that only logs in (urbanoAuth.js marks it) nothing offers to create or finish an account, and somebody whose account
      // is unfinished keeps the way to the profile. Read at each painting: the mark appears when the page attaches its panel.
      var loginOnly = document.documentElement.hasAttribute("data-urbano-login-only");
      var ways = state === "unauthenticated" || (state === "profile_incomplete" && !loginOnly);
      var inside = state === "authenticated";
      entries.forEach(function (entry) { entry.button.hidden = entry.state !== state || (loginOnly && entry.mode !== "login"); });
      entries[0].button.classList.toggle("ug-wide", loginOnly); // alone, it takes the whole row
      mine.hidden = out.hidden = !inside;
      hello.textContent = inside ? hi || "" : "";
      hello.hidden = !hello.textContent;
      note.hidden = true;
      box.hidden = !(ways || inside);
      // A page with no account at all (a big screen, the staff's station) offers no profile either.
      profileItem.hidden = ways || inside || !(control || typeof UrbanoAuth !== "undefined");
    }
    function refresh() {
      var turn = ++reading;
      var shown = control && control.getAttribute("data-urbano-state");
      var link = header.querySelector("#account-link");
      paint(shown || "", shown === "authenticated" ? (link && !link.hidden ? link : control).textContent : "");
      if (shown || typeof UrbanoAuth === "undefined" || !UrbanoAuth.getState) return;
      Promise.resolve()
        .then(function () { return UrbanoAuth.getState({ remembered: true }); })
        .then(function (state) {
          if (turn === reading && state) paint(state.status, state.displayName ? greeting(state.displayName) : "");
        })
        .catch(function () {});
    }
    if (control && window.MutationObserver) {
      new MutationObserver(function () { if (drawer.hasAttribute("open")) refresh(); }).observe(control, { attributes: true, attributeFilter: ["data-urbano-state"] });
    }
    // The greeting is composed here, so a change of language composes it again (a game has no header button to watch).
    if (i18n && i18n.onChange) i18n.onChange(function () { if (drawer.hasAttribute("open")) refresh(); });
    return refresh;
  }

  // ---- the account icon -----------------------------------------------------------------------------------------------------------

  // The page's own control keeps doing the work and is only drawn as an icon, so the sign-in window opens, closes and gives the
  // focus back as before. The Home draws its own icon (its control sits in .auth-anchor).
  var accountAdmin = null, choices = null;
  var control = header.querySelector("#btn-signin");
  // A browser without dialogs gets no menu button either, so its header stays exactly as it was.
  var dialogs = !!(window.HTMLDialogElement && HTMLDialogElement.prototype.showModal);
  if (dialogs && control && !control.closest(".auth-anchor")) {
    header.classList.add("ug-account-icons");
    var profileLink = header.querySelector("#account-link");
    choices = make("dialog", { "class": "ug-account-menu", "aria-labelledby": "ug-account-hello" });
    var list = make("div", { tabindex: "-1", autofocus: "" });
    var hello = make("p", { "class": "ug-hello", id: "ug-account-hello" });
    var profile = make("a", { "class": "ug-link", href: (profileLink && profileLink.getAttribute("href")) || "/profile.html" }, "Ver mi perfil");
    var out = make("button", { type: "button", "class": "ug-link" }, "Cerrar sesión");
    accountAdmin = make("a", { "class": "ug-link", href: "/admin.html", hidden: "" }, "Acceso admin");
    [[profile, "auth.profile.title"], [out, "auth.signOut"], [accountAdmin, "auth.adminAccess"]].forEach(function (pair) {
      if (i18n && i18n.has(pair[1])) pair[0].setAttribute("data-i18n", pair[1]);
    });
    [hello, profile, out, accountAdmin].forEach(function (node) { list.appendChild(node); });
    choices.appendChild(list);
    document.body.appendChild(choices);
    header.classList.add("ug-has-account-menu");
    if (i18n) i18n.apply(choices);

    // Only a signed-in person: signed out, the press is the sign-in window's.
    var openChoices = function (event) {
      if (control.getAttribute("data-urbano-state") !== "authenticated") return;
      event.preventDefault();
      hello.textContent = (profileLink && !profileLink.hidden ? profileLink : control).textContent;
      choices.showModal();
      // under the icon that was pressed, wherever the header's column puts it on a wide screen
      var at = event.currentTarget.getBoundingClientRect();
      if (at.bottom > 0) {
        choices.style.top = Math.round(at.bottom + 8) + "px";
        choices.style.right = Math.max(12, Math.round(document.documentElement.clientWidth - at.right)) + "px";
      }
    };
    control.addEventListener("click", openChoices);
    if (profileLink) {
      profileLink.addEventListener("click", openChoices);
      // The link opens a dialog rather than a page, so a screen reader has to be told.
      profileLink.setAttribute("aria-haspopup", "dialog");
    }
    profile.addEventListener("click", function () { choices.close(); });
    out.addEventListener("click", function () {
      choices.close();
      // the header's own way out, with its error handling; the portal's button also clears what it had on screen
      var exit = header.querySelector("#btn-signout") || header.querySelector("[data-urbano-signout]");
      if (exit) exit.click();
    });
    // A press on the dimmed page reports the dialog itself; anything inside reports the list or one of its parts.
    choices.addEventListener("click", function (event) { if (event.target === choices) choices.close(); });
  }

  // ---- the owner's Admin button -------------------------------------------------------------------------------------------------

  if (typeof UrbanoAuth === "undefined") return;

  var portal = location.pathname === "/admin.html"; // already there: nothing to ask and no button to it
  var pill = make("a", { "class": "ug-admin-pill", href: "/admin.html", hidden: "" }, "Admin");
  if (!portal) (header.querySelector(".header-tools") || header).appendChild(pill);

  var asked = 0;
  function show(visible) {
    pill.hidden = !visible;
    if (drawerAdmin) drawerAdmin.hidden = !visible;
    if (accountAdmin) accountAdmin.hidden = !visible;
  }
  async function check() {
    var mine = ++asked;
    try {
      var token = await UrbanoAuth.getAccessToken();
      if (mine !== asked) return;
      if (!token) return show(false);
      var response = await fetch("/api/gaming/admin-portal/access", { cache: "no-store", headers: { Authorization: "Bearer " + token } });
      if (mine === asked) show(response.status === 200);
    } catch (error) {
      if (mine === asked) show(false);
    }
  }
  Promise.resolve(UrbanoAuth.onIdentityReset(function () {
    asked += 1;
    show(false);
    if (choices && choices.open) choices.close(); // they greeted the previous person, and "Sign out" would now end another one's session
    if (drawer && drawer.hasAttribute("open")) drawer.close(); // the same for the menu
  })).catch(function () {});
  if (portal) return;
  Promise.resolve(UrbanoAuth.onAuthStateChange(function () { setTimeout(check, 0); })).catch(function () {});
  check();
})();
