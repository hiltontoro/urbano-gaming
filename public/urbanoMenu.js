/*
 * URBANO Gaming — the shared header pieces (Founder, 2026-12-13), one file for every page with a .shell-header:
 *   - the header stays in place while the page scrolls;
 *   - below the computer layout there is a menu button (the Home has its own menu; the other pages get this one);
 *   - ES/EN is quiet, and on a phone it lives inside the menu;
 *   - the owner sees an "Admin" button. Showing it grants nothing: the portal asks the server again.
 * Presentation only. If this file does not load, each page keeps the header it already has.
 */
(function () {
  "use strict";
  var header = document.querySelector(".shell-header");
  if (!header) return;

  var CSS = [
    ".shell-header{position:sticky;top:0;z-index:30;background:#0a0a0a}",
    ".shell-header .lang-switch{border-color:transparent}",
    ".shell-header .lang-switch button{font-weight:600;color:var(--muted,#98948b);background:transparent}",
    ".shell-header .lang-switch button[aria-pressed=true]{color:var(--ink,#f5f1e8);background:transparent;text-decoration:underline;text-underline-offset:6px;text-decoration-color:#7c3aed;text-decoration-thickness:2px}",
    ".shell-header .lang-trigger{border-color:transparent;background:transparent;color:var(--muted,#98948b)}",
    ".ug-admin-pill{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border-radius:999px;border:1px solid rgba(124,58,237,.6);color:#f5f1e8;font-size:12.5px;font-weight:700;text-decoration:none;flex:none}",
    ".ug-admin-pill[hidden]{display:none}",
    ".ug-burger{display:none;flex:none;width:44px;height:44px;min-height:0;margin:0;padding:0;align-items:center;justify-content:center;border-radius:99px;border:1px solid rgba(245,241,232,.22);background:transparent;color:#f5f1e8;cursor:pointer}",
    ".ug-drawer{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:16px;border:0;background:#0a0a0a;color:#f5f1e8;font-family:inherit;overflow-y:auto}",
    ".ug-drawer[open]{display:block}",
    ".ug-drawer::backdrop{background:#0a0a0a}",
    ".ug-drawer .ug-drawer-inner{max-width:560px;margin:0 auto}",
    ".ug-drawer a.ug-link{display:flex;align-items:center;min-height:56px;font-size:22px;font-weight:700;color:#f5f1e8;text-decoration:none;border-bottom:1px solid #1f1f1f}",
    ".ug-drawer a.ug-link[aria-current=page]{color:#b57cff}",
    ".ug-drawer a.ug-link[hidden]{display:none}",
    ".ug-drawer .ug-langs{display:flex;gap:8px;margin-top:24px}",
    ".ug-drawer .ug-langs button{flex:1;min-height:44px;border-radius:12px;border:1px solid #2a2a2a;background:transparent;color:#98948b;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer}",
    ".ug-drawer .ug-langs button[aria-pressed=true]{color:#f5f1e8;border-color:#7c3aed}",
    ".ug-drawer .ug-close{display:flex;margin-bottom:8px}",
    "@media (max-width:899px){.ug-burger{display:inline-flex}.shell-header{padding-bottom:8px}.ug-has-drawer .header-tools .lang-switch{display:none}}"
  ].join("\n");

  var style = document.createElement("style");
  style.setAttribute("data-urbano-menu-style", "");
  style.textContent = CSS;
  document.head.appendChild(style);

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

  // ---- the menu, for the pages that do not bring their own ------------------------------------------------------------------------

  var drawerAdmin = null;
  if (!document.querySelector(".menu-btn") && window.HTMLDialogElement && HTMLDialogElement.prototype.showModal) {
    var burger = make("button", { type: "button", "class": "ug-burger", "aria-haspopup": "dialog", "aria-label": "Menú" });
    burger.innerHTML = svg("M4 7h16M4 12h16M4 17h16");
    if (i18n) burger.setAttribute("data-i18n-attr", "aria-label:home.menu.label");

    var drawer = make("dialog", { "class": "ug-drawer", "aria-label": "Menú" });
    var inner = make("div", { "class": "ug-drawer-inner" });
    var close = make("button", { type: "button", "class": "ug-burger ug-close", "aria-label": "Cerrar menú" });
    close.innerHTML = svg("M6 6l12 12M18 6L6 18");
    if (i18n) close.setAttribute("data-i18n-attr", "aria-label:home.menu.close");
    inner.appendChild(close);

    [["/", "shell.nav.home", "Inicio"], ["/#experiences", "shell.nav.experiences", "Experiencias"],
      ["/leaderboards.html", "shell.nav.leaderboards", "Clasificaciones"], ["/rewards.html", "shell.nav.rewards", "Premios"],
      ["/profile.html", "auth.profile.title", "Mi perfil"]].forEach(function (item) {
      var link = make("a", { "class": "ug-link", href: item[0] }, item[2]);
      if (i18n && i18n.has(item[1])) link.setAttribute("data-i18n", item[1]);
      if (item[0] === location.pathname) link.setAttribute("aria-current", "page");
      link.addEventListener("click", function () { drawer.close(); });
      inner.appendChild(link);
    });
    drawerAdmin = make("a", { "class": "ug-link", href: "/admin.html", hidden: "" }, "Admin");
    inner.appendChild(drawerAdmin);

    // Only where the page already offers the two languages.
    if (i18n && header.querySelector(".lang-switch")) {
      var langs = make("div", { "class": "ug-langs", role: "group", "aria-label": "Idioma", "data-i18n-attr": "aria-label:shell.lang.label" });
      [["es", "Español"], ["en", "English"]].forEach(function (pair) {
        langs.appendChild(make("button", { type: "button", "data-lang": pair[0], lang: pair[0], "aria-pressed": "false" }, pair[1]));
      });
      inner.appendChild(langs);
      document.documentElement.classList.add("ug-has-drawer");
    }

    drawer.appendChild(inner);
    header.insertBefore(burger, header.firstChild);
    document.body.appendChild(drawer);
    burger.addEventListener("click", function () { drawer.showModal(); });
    close.addEventListener("click", function () { drawer.close(); });
    if (i18n) { i18n.apply(drawer); i18n.apply(header); }
  }

  // ---- the owner's Admin button -------------------------------------------------------------------------------------------------

  if (location.pathname === "/admin.html" || typeof UrbanoAuth === "undefined") return;

  var pill = make("a", { "class": "ug-admin-pill", href: "/admin.html", hidden: "" }, "Admin");
  (header.querySelector(".header-tools") || header).appendChild(pill);

  var asked = 0;
  function show(visible) {
    pill.hidden = !visible;
    if (drawerAdmin) drawerAdmin.hidden = !visible;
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
  Promise.resolve(UrbanoAuth.onIdentityReset(function () { asked += 1; show(false); })).catch(function () {});
  Promise.resolve(UrbanoAuth.onAuthStateChange(function () { setTimeout(check, 0); })).catch(function () {});
  check();
})();
