// «Schedule» in Competitions: the matches still ahead, FIFA and soccer together, soonest first. Names are chosen by people, so
// text goes into the page as text nodes only.
(function (root) {
  "use strict";

  var doc = root.document;
  var content = doc.getElementById("content");
  if (!content) return;

  function say(text) { return root.CompetitionsI18n ? root.CompetitionsI18n.t(text) : text; }
  function el(tag, attributes, text) {
    var node = doc.createElement(tag);
    Object.keys(attributes || {}).forEach(function (name) { node.setAttribute(name, attributes[name]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function locale() { return doc.documentElement.lang === "en" ? "en-US" : "es-HN"; }

  function momentText(time) {
    return time.toLocaleString(locale(), { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  }

  async function read(path) {
    try {
      // The sign-in client is declared with const, so it is a global by name but not a property of window.
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return null;
      var response = await root.fetch(path, { method: "GET", headers: { authorization: "Bearer " + token }, cache: "no-store" });
      if (response.status !== 200) return null;
      var json = await response.json();
      return json && Array.isArray(json.items) ? json.items : null;
    } catch (error) {
      return null;
    }
  }

  function card(name, lines, href, action) {
    var box = el("div", { class: "tournament-card" });
    box.appendChild(el("span", { class: "competition-name" }, name));
    lines.forEach(function (line) { if (line) box.appendChild(el("span", { class: "tournament-kind" }, line)); });
    box.appendChild(el("a", { href: href }, action));
    return box;
  }

  function fifaCard(item) {
    var lines;
    if (!item.drawn) lines = ["FIFA · 1 v 1", item.startsAt ? say("Starts") + ": " + momentText(new Date(item.startsAt)) : "", say("Waiting for the draw")];
    else {
      var p = item.dueOn ? item.dueOn.split("-").map(Number) : null;
      var day = p && new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
      lines = [
        "FIFA · 1 v 1 · " + say("Round") + " " + item.round + " / " + item.rounds,
        item.opponent ? say("Against") + ": " + item.opponent : say("Opponent not decided yet"),
        item.console ? (item.console.platform === "PS5" ? "PS5" : "Xbox") + ": " + item.console.gamertag : "",
        day ? say("Play before") + ": " + day : say("No date yet"),
      ];
    }
    return { when: item.dueOn ? item.dueOn + "T23:59" : "9999", box: card(item.name, lines, "/fifa-torneo.html?codigo=" + encodeURIComponent(item.code), say("See my tournament")) };
  }

  function soccerCard(item) {
    var time = item.scheduledAt ? new Date(item.scheduledAt) : null;
    var lines = [
      say("Soccer") + " · " + item.team,
      item.starts ? "" : item.opponent ? say("Against") + ": " + item.opponent : say("Opponent not decided yet"),
      item.starts ? say("Starts") + ": " + momentText(time) : time ? momentText(time) : say("The teams agree the date"),
    ];
    var box = card(item.name, lines, "/competitions.html?c=" + encodeURIComponent(item.code) + "#equipo", say("View"));
    // A local-time key, like FIFA's days, so the two sort together.
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    var when = time ? time.getFullYear() + "-" + pad(time.getMonth() + 1) + "-" + pad(time.getDate()) + "T" + pad(time.getHours()) + ":" + pad(time.getMinutes()) : "9999";
    return { when: when, box: box };
  }

  async function mount() {
    var box = content.querySelector("[data-agenda]");
    if (!box || box.hasAttribute("data-asked")) return;
    box.setAttribute("data-asked", "");
    var lists = await Promise.all([read("/api/gaming/fifa/agenda"), read("/api/gaming/competitions/agenda")]);
    if (!box.isConnected) return;
    var cards = (lists[0] || []).map(fifaCard).concat((lists[1] || []).map(soccerCard));
    cards.sort(function (x, y) { return x.when < y.when ? -1 : x.when > y.when ? 1 : 0; });
    box.replaceChildren.apply(box, cards.map(function (c) { return c.box; }));
    // A list that did not arrive is said, never shown as «nothing ahead».
    if (!lists[0] || !lists[1]) box.appendChild(el("p", { class: "msg", role: "status" }, say("Part of your schedule could not be loaded. Try again.")));
    else if (!cards.length) box.appendChild(el("div", { class: "empty-state" }, say("You have no matches ahead.")));
  }

  new root.MutationObserver(mount).observe(content, { childList: true, subtree: true });
  mount();
})(window);
