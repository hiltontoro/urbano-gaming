// URBANO Competitions — the back link returns to the screen the person came from, when that screen is one above this one.
// Each page lists its own parents, and a parent never lists its child, so two pages can never send each other back and forth.
// Without a known origin (typed address, a mail link, another site) the link stays as the page wrote it: the Home.
(function () {
  "use strict";
  var PARENTS = {
    "/become-a-host.html": ["/competitions-admin.html", "/competitions.html", "/admin.html"],
    "/competitions-admin.html": ["/competitions.html", "/admin.html"],
    "/host-applications-admin.html": ["/admin.html"],
    "/competitions-override.html": ["/admin.html"]
  };
  var LABELS = { "/admin.html": "← Back to Administration", "/competitions-admin.html": "← Back to tournament administration", "/competitions.html": "← Back to competitions" };
  var link = document.querySelector("a.back-link");
  if (!link || !document.referrer) return;
  var from;
  try { from = new URL(document.referrer); } catch (error) { return; }
  if (from.origin !== window.location.origin || (PARENTS[window.location.pathname] || []).indexOf(from.pathname) === -1) return;
  link.setAttribute("href", from.pathname + from.search);
  var label = LABELS[from.pathname];
  link.textContent = window.CompetitionsI18n ? window.CompetitionsI18n.t(label) : label;
})();
