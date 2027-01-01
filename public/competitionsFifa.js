// FIFA (1 v 1) tournaments inside Competitions: the "FIFA" competition type on the organizer's create form, and the lists of
// FIFA tournaments on both Competitions pages. A tournament itself opens in /fifa-torneo.html. Names are chosen by people, so
// text goes into the page as text nodes only.
(function (root) {
  "use strict";

  var API = "/api/gaming/fifa/tournaments";
  var doc = root.document;

  // The dictionary itself: it is loaded before this file, while the pages' own say() is declared after it.
  function say(text) { return root.CompetitionsI18n ? root.CompetitionsI18n.t(text) : text; }
  function el(tag, attributes, text) {
    var node = doc.createElement(tag);
    Object.keys(attributes || {}).forEach(function (name) { node.setAttribute(name, attributes[name]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function dateText(iso) {
    return new Date(iso).toLocaleString(doc.documentElement.lang === "en" ? "en-US" : "es-HN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  }
  async function call(method, body, path) {
    try {
      // The sign-in client is declared with const, so it is a global by name but not a property of window.
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return { status: 401, json: null };
      var options = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
      if (body) { options.headers["content-type"] = "application/json"; options.body = JSON.stringify(body); }
      var response = await root.fetch(API + (path || ""), options);
      return { status: response.status, json: await response.json().catch(function () { return null; }) };
    } catch (error) {
      return { status: 0, json: null };
    }
  }
  function link(tournament, note) {
    var item = el("li");
    item.appendChild(el("a", { href: "/fifa-torneo.html?codigo=" + encodeURIComponent(tournament.code) }, tournament.name));
    if (note) item.appendChild(el("span", {}, " · " + note));
    return item;
  }
  function fill(box, title, items) {
    box.replaceChildren();
    if (!items.length) return;
    box.appendChild(el("h2", {}, title));
    var list = el("ul");
    items.forEach(function (item) { list.appendChild(item); });
    box.appendChild(list);
  }

  // ---------- Organizer page: the type on the create form, and their tournaments ----------

  function organizerPage() {
    var type = doc.getElementById("c-type");
    var create = doc.getElementById("btn-create-competition");
    var section = doc.getElementById("create-section");
    if (!type || !create || !section) return;

    type.appendChild(el("option", { value: "FIFA" }, say("FIFA (1 v 1)")));
    var field = el("div", { class: "field" });
    var label = el("label", { for: "c-fifa-players" }, say("How many players?"));
    var players = el("input", { id: "c-fifa-players", type: "number", min: "2", max: "64", value: "8", inputmode: "numeric" });
    field.append(label, el("br"), players);
    create.parentNode.insertBefore(field, create);
    var entryField = el("div", { class: "field" });
    var entry = el("select", { id: "c-fifa-entry" });
    entry.appendChild(el("option", { value: "APPROVAL" }, say("I approve each player")));
    entry.appendChild(el("option", { value: "DIRECT" }, say("Direct entry")));
    entryField.append(el("label", { for: "c-fifa-entry" }, say("How do players get in?")), el("br"), entry);
    create.parentNode.insertBefore(entryField, create);
    var note = el("p", {}, say("Direct elimination. The bracket is drawn when registration closes."));
    create.parentNode.parentNode.insertBefore(note, create.parentNode.nextSibling);
    var mine = el("div", { id: "fifa-mine" });
    section.appendChild(mine);

    // The soccer-only controls step aside while FIFA is the chosen type.
    var soccer = ["c-activity", "c-kind", "c-count"].map(function (id) { return doc.getElementById(id); })
      .filter(Boolean).map(function (control) { return control.closest(".field"); });
    var preview = doc.getElementById("c-preview");
    function show() {
      var fifa = type.value === "FIFA";
      soccer.forEach(function (node) { node.hidden = fifa; });
      if (preview) preview.hidden = fifa;
      field.hidden = !fifa;
      entryField.hidden = !fifa;
      note.hidden = !fifa;
    }
    type.addEventListener("change", show);
    show();

    // Heard before the page's own soccer handler, which must not run for FIFA.
    doc.addEventListener("click", async function (event) {
      if (event.target !== create || type.value !== "FIFA") return;
      event.stopImmediatePropagation();
      var message = doc.getElementById("msg-competition");
      var name = doc.getElementById("c-name").value.trim();
      if (!name) { message.textContent = say("Name is required."); return; }
      var startsAt = root.OrganizerStart ? root.OrganizerStart.value() : undefined;
      if (startsAt === null) { message.textContent = say("Choose when it starts."); return; }
      create.disabled = true;
      var response = await call("POST", { name: name, playerLimit: Number(players.value), entryMode: entry.value, startsAt: startsAt });
      create.disabled = false;
      if (response.status === 201) return root.location.assign("/fifa-torneo.html?codigo=" + encodeURIComponent(response.json.code));
      var code = response.json && response.json.code;
      message.textContent = say(response.status === 403
        ? "FIFA tournaments are created by virtual organizers."
        : code === "EARLY_START_NOT_APPROVED" ? "A tournament starts at least 24 hours after it is created. Ask for immediate access to start sooner."
        : code === "START_OUT_OF_WINDOW" ? "Choose a start between now and two weeks from now."
        : "Could not create the tournament. Check the name and the number of players (2 to 64).");
    }, true);

    var listed = false;
    async function list() {
      if (section.hidden) { listed = false; mine.replaceChildren(); return; }
      if (listed) return;
      listed = true;
      var response = await call("GET");
      if (section.hidden || response.status !== 200) { listed = false; return; }
      fill(mine, say("Your FIFA tournaments"), response.json.organized.map(function (t) { return link(t); }));
    }
    new root.MutationObserver(list).observe(section, { attributes: true, attributeFilter: ["hidden"] });
    list();
  }

  // ---------- Players' page: inside «My competitions» and «Available tournaments» ----------

  function card(tournament, note, action) {
    var box = el("div", { class: "tournament-card", "data-type": "FIFA" });
    box.appendChild(el("span", { class: "competition-name" }, tournament.name));
    box.appendChild(el("span", { class: "tournament-kind" },
      say("FIFA · 1 v 1") + " · " + tournament.registeredCount + " / " + tournament.playerLimit + " " + say("spots taken")));
    if (tournament.organizerName) box.appendChild(el("span", { class: "tournament-kind" }, say("Organized by") + ": " + tournament.organizerName));
    if (tournament.cancelled) box.appendChild(el("span", { class: "tournament-kind" }, say("Cancelled")));
    else if (tournament.startsAt) box.appendChild(el("span", { class: "tournament-kind" }, say("Starts") + ": " + dateText(tournament.startsAt)));
    if (note) box.appendChild(el("span", { class: "tournament-kind" }, note));
    box.appendChild(el("a", { href: "/fifa-torneo.html?codigo=" + encodeURIComponent(tournament.code) }, action));
    return box;
  }

  // Leaving the tournament and cancelling a request are the same call; only the words differ.
  function leaveButton(tournament, box, text, question) {
    var button = el("button", { type: "button", class: "tournament-leave" }, say(text));
    button.addEventListener("click", async function () {
      if (!root.confirm(say(question) + " " + tournament.name)) return;
      button.disabled = true;
      var response = await call("DELETE", null, "/" + encodeURIComponent(tournament.code) + "/register");
      if (response.status === 200) return root.location.reload();
      button.disabled = false;
      box.appendChild(el("span", { class: "tournament-kind", role: "status" }, say("Could not leave. Open the tournament and try again.")));
    });
    return button;
  }

  function playerPage() {
    var content = doc.getElementById("content");
    if (!content) return;
    // A read that failed is said where FIFA's cards would be, with a way to ask again: a blank list would read as «there are none».
    function notRead(openBox, mineBox) {
      [openBox, mineBox].forEach(function (box) {
        var note = el("div", { class: "empty-state", "data-type": "FIFA", role: "status" });
        var again = el("button", { type: "button", class: "btn-secondary" }, say("Try again"));
        again.addEventListener("click", function () {
          again.disabled = true;
          openBox.removeAttribute("data-asked");
          mount();
        });
        note.append(el("p", {}, say("FIFA tournaments could not be loaded.")), again);
        box.replaceChildren(note);
      });
      var section = openBox.parentNode;
      var chosen = section.getAttribute("data-chosen");
      if (chosen && chosen !== "ALL" && chosen !== "FIFA") openBox.firstChild.hidden = true;
      // «There are no tournaments available yet» would speak for FIFA's too, so it waits until they are read.
      var none = section.querySelector("[data-none]");
      if (none) { openBox.setAside = none; none.remove(); }
      openBox.dispatchEvent(new root.Event("fifa-cards", { bubbles: true }));
    }
    async function mount() {
      var openBox = content.querySelector("[data-fifa-open]");
      var mineBox = content.querySelector("[data-fifa-mine]");
      if (!openBox || !mineBox || openBox.hasAttribute("data-asked")) return;
      openBox.setAttribute("data-asked", "");
      var response = await call("GET");
      if (!openBox.isConnected) return;
      if (response.status !== 200 || !response.json) return notRead(openBox, mineBox);
      var lists = response.json;
      var full = function (t) { return t.registeredCount >= t.playerLimit; };
      // Leaving is offered until the draw; after that the server refuses it.
      var joined = lists.joined.map(function (t) {
        var box = card(t, say("You are signed up"), say("See my tournament"));
        if (!t.drawn) box.appendChild(leaveButton(t, box, "Leave the tournament", "Leave this tournament?"));
        return box;
      });
      var requested = (lists.requested || []).map(function (t) {
        var waiting = t.requestStatus === "PENDING";
        var note = waiting ? (t.drawn ? say("Registration closed without you") : say("Waiting for the organizer to confirm you")) : say("Your request was not accepted");
        var box = card(t, note, say("View"));
        if (waiting && !t.drawn) box.appendChild(leaveButton(t, box, "Cancel request", "Cancel your request for this tournament?"));
        return box;
      });
      var organized = lists.organized.map(function (t) {
        var note = say("You organize it") + (t.pendingCount ? " · " + say("Requests to review") + ": " + t.pendingCount : "");
        return card(t, note, say("Manage"));
      });
      mineBox.replaceChildren.apply(mineBox, joined.concat(requested, organized));
      if (!joined.length && !requested.length && !organized.length) mineBox.appendChild(el("p", { class: "msg" }, say("You have no FIFA tournaments yet.")));
      openBox.replaceChildren.apply(openBox, lists.open.map(function (t) {
        return card(t, full(t) ? say("It is full") : say("Open for registration"), full(t) ? say("View") : t.entryMode === "APPROVAL" ? say("View and ask to join") : say("View and sign up"));
      }));
      var section = openBox.parentNode;
      var chosen = section.getAttribute("data-chosen");
      if (chosen && chosen !== "ALL" && chosen !== "FIFA") Array.prototype.forEach.call(openBox.children, function (c) { c.hidden = true; });
      var none = section.querySelector("[data-none]");
      if (none && lists.open.length) none.remove();
      if (openBox.setAside && !lists.open.length) section.insertBefore(openBox.setAside, openBox);
      // The page's filter can now answer for FIFA too.
      openBox.setAttribute("data-read", "");
      openBox.dispatchEvent(new root.Event("fifa-cards", { bubbles: true }));
    }
    new root.MutationObserver(mount).observe(content, { childList: true, subtree: true });
    mount();
  }

  organizerPage();
  playerPage();
})(window);
