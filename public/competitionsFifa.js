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
  async function call(method, body) {
    try {
      // The sign-in client is declared with const, so it is a global by name but not a property of window.
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return { status: 401, json: null };
      var options = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
      if (body) { options.headers["content-type"] = "application/json"; options.body = JSON.stringify(body); }
      var response = await root.fetch(API, options);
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
      create.disabled = true;
      var response = await call("POST", { name: name, playerLimit: Number(players.value) });
      create.disabled = false;
      if (response.status === 201) return root.location.assign("/fifa-torneo.html?codigo=" + encodeURIComponent(response.json.code));
      message.textContent = say(response.status === 403
        ? "FIFA tournaments are created by competition organizers."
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

  // ---------- Players' page: under the tournament list ----------

  function playerPage() {
    var content = doc.getElementById("content");
    if (!content) return;
    async function mount() {
      var how = content.querySelector("#como-funciona");
      if (!how || how.parentNode.querySelector("[data-fifa]")) return;
      var box = el("div", { "data-fifa": "1" });
      how.parentNode.appendChild(box);
      var response = await call("GET");
      if (response.status !== 200 || !box.isConnected) return;
      fill(box, say("FIFA tournaments"), response.json.joined.map(function (t) { return link(t, say("You are signed up")); })
        .concat(response.json.open.map(function (t) { return link(t, say("Open for registration")); })));
    }
    new root.MutationObserver(mount).observe(content, { childList: true, subtree: true });
    mount();
  }

  organizerPage();
  playerPage();
})(window);
