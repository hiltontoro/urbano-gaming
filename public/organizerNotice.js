// Tells an organizer, on the Competitions page, that URBANO answered their request to start sooner than 24 hours.
(function (root) {
  "use strict";

  var doc = root.document;
  var content = doc.getElementById("content");
  if (!content) return;
  var box = doc.createElement("div");
  box.id = "organizer-notice";
  box.className = "content"; // the same column as the page below
  content.parentNode.insertBefore(box, content);

  function say(text) { return root.CompetitionsI18n ? root.CompetitionsI18n.t(text) : text; }
  function locale() { return doc.documentElement.lang === "en" ? "en-US" : "es-HN"; }
  var seq = 0;

  async function show() {
    var mine = (seq += 1);
    var requests = [];
    try {
      var token = await UrbanoAuth.getAccessToken();
      if (token) {
        var response = await root.fetch("/api/gaming/organizers/me", { headers: { authorization: "Bearer " + token }, cache: "no-store" });
        if (response.status === 200) requests = (await response.json()).requests || [];
      }
    } catch (error) {
      return; // the page works without the notice
    }
    if (mine !== seq) return;
    box.replaceChildren();
    requests
      .filter(function (r) { return (r.status === "APPROVED" || r.status === "REJECTED") && new Date(r.startsAt).getTime() > Date.now(); })
      .forEach(function (r) {
        var note = doc.createElement("p");
        note.className = "note";
        note.setAttribute("role", "status");
        var when = new Date(r.startsAt).toLocaleString(locale(), { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
        note.textContent = r.name + " · " + when + " · " +
          say(r.status === "APPROVED" ? "URBANO approved your immediate access. Create it before then." : "URBANO did not approve your immediate access.") + " ";
        if (r.status === "APPROVED") {
          var link = doc.createElement("a");
          link.href = "/competitions-admin.html";
          link.textContent = say("Create it now");
          note.appendChild(link);
        }
        box.appendChild(note);
      });
  }

  if (typeof UrbanoAuth !== "undefined" && UrbanoAuth.onIdentityChange) UrbanoAuth.onIdentityChange(function () { show(); });
  else show();
})(window);
