/*
 * URBANO Gaming — the administration account runs things, it does not play (Founder, 2027-01-01). On the pages meant for players this
 * sends it back to the Admin Portal, or points the page's back link there. Only the server says who the operator is; anything else,
 * including a failed or unanswered question, leaves the page as it is.
 */
(function (root) {
  "use strict";
  var PORTAL = "/admin.html#tournaments";
  var known = {};

  root.UrbanoOperator = async function () {
    try {
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return false;
      if (!known[token]) {
        known[token] = root.fetch("/api/gaming/organizers/me", { cache: "no-store", headers: { authorization: "Bearer " + token } })
          .then(function (res) { return res.status === 200 ? res.json() : null; })
          .then(function (body) { return !!body && body.operator === true; });
      }
      return await known[token];
    } catch (error) {
      return false;
    }
  };

  function backToPortal(link) {
    link.setAttribute("href", PORTAL);
    link.removeAttribute("data-i18n");
    link.textContent = "← Portal admin";
  }

  async function apply() {
    if (!(await root.UrbanoOperator())) return;
    var path = root.location.pathname;
    // The player's own hub (my competitions, my team, the schedule) is not for this account. One addressed competition still opens.
    if (path === "/competitions.html" && !root.location.search) return root.location.replace(PORTAL);
    var link = root.document.querySelector("a.back-link");
    if (link) backToPortal(link);
  }

  apply();
  try {
    Promise.resolve(UrbanoAuth.onIdentityChange(function () { apply(); })).catch(function () {});
  } catch (error) { /* the first answer stands */ }
})(window);
