// The start of a tournament on the organizer's create form: between 24 hours and two weeks ahead. Sooner needs URBANO's approval,
// asked for here. It also shows only the types this account has permission for. The server checks all of it again.
(function (root) {
  "use strict";

  var doc = root.document;
  var section = doc.getElementById("create-section");
  var create = doc.getElementById("btn-create-competition");
  var type = doc.getElementById("c-type");
  if (!section || !create || !type) return;

  var DAY = 24 * 60 * 60 * 1000;
  function say(text) { return root.CompetitionsI18n ? root.CompetitionsI18n.t(text) : text; }
  function el(tag, attributes, text) {
    var node = doc.createElement(tag);
    Object.keys(attributes || {}).forEach(function (name) { node.setAttribute(name, attributes[name]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  // What a datetime-local field holds: the phone's own time, without a zone.
  function local(time) {
    var d = new Date(time);
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  function dateText(iso) {
    return new Date(iso).toLocaleString(doc.documentElement.lang === "en" ? "en-US" : "es-HN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  }
  async function call(method, body) {
    try {
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return { status: 401, json: null };
      var options = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
      if (body) { options.headers["content-type"] = "application/json"; options.body = JSON.stringify(body); }
      var response = await root.fetch("/api/gaming/organizers/me", options);
      return { status: response.status, json: await response.json().catch(function () { return null; }) };
    } catch (error) {
      return { status: 0, json: null };
    }
  }

  var field = el("div", { class: "field" });
  var input = el("input", { id: "c-start", type: "datetime-local" });
  field.style.flexBasis = "100%";
  var help = el("p", { class: "msg" }, say("At least 24 hours from now and at most two weeks ahead."));
  field.append(el("label", { for: "c-start" }, say("When does it start?")), el("br"), input, help);
  var early = el("div", { id: "c-early" });
  early.hidden = true;
  var ask = el("button", { type: "button", id: "btn-early", class: "secondary" }, say("Request immediate access"));
  var asked = el("p", { class: "msg", role: "status" });
  early.append(el("p", { class: "note" }, say("Starting in less than 24 hours needs URBANO's approval, with an extra fee.")), ask, asked);
  var mine = el("div", { id: "c-early-mine" });
  create.parentNode.insertBefore(field, create);
  // Under the form's own summary and message, so both stay next to the button they speak about.
  section.append(early, mine);

  function kind() { return type.value === "FIFA" ? "VIRTUAL" : "IN_PERSON"; }
  function value() {
    var time = input.value ? new Date(input.value).getTime() : NaN;
    return Number.isNaN(time) ? null : new Date(time).toISOString();
  }
  var operator = false; // URBANO itself starts whenever it likes
  function update() {
    var now = Date.now();
    input.min = local(now);
    input.max = local(now + 14 * DAY);
    var time = input.value ? new Date(input.value).getTime() : NaN;
    early.hidden = operator || !(time > now && time < now + DAY);
  }
  input.addEventListener("input", function () { asked.textContent = ""; update(); });
  input.addEventListener("change", update);

  async function showRequests() {
    var response = await call("GET");
    mine.replaceChildren();
    if (response.status !== 200 || !response.json) return;
    operator = response.json.operator === true;
    update();
    if (operator) return;
    var words = { PENDING: "Waiting for URBANO", APPROVED: "Approved: create it now", REJECTED: "Not approved" };
    response.json.requests
      .filter(function (r) { return words[r.status] && new Date(r.startsAt).getTime() > Date.now(); })
      .forEach(function (r) { mine.appendChild(el("p", { class: "msg" }, r.name + " · " + dateText(r.startsAt) + " · " + say(words[r.status]))); });
  }

  ask.addEventListener("click", async function () {
    var name = doc.getElementById("c-name").value.trim();
    var startsAt = value();
    if (!name) { asked.textContent = say("Name is required."); return; }
    if (!startsAt) return;
    ask.disabled = true;
    var response = await call("POST", { kind: kind(), name: name, startsAt: startsAt });
    ask.disabled = false;
    asked.textContent = say(response.status === 201
      ? "Request sent. URBANO will answer it, and you will see it here."
      : (response.status === 400 && response.json && response.json.error) || "Could not send the request. Try again.");
    if (response.status === 201) showRequests();
  });

  // ---------- The types this account may create ----------
  var shown = false;
  function permissions() {
    if (section.hidden) { shown = false; mine.replaceChildren(); return; }
    var allowed = { SOCCER: section.getAttribute("data-soccer") !== "no", FIFA: section.getAttribute("data-virtual") !== "no" };
    Array.prototype.forEach.call(type.options, function (option) {
      var ok = allowed[option.value] !== false;
      option.hidden = !ok;
      option.disabled = !ok;
    });
    var chosen = type.options[type.selectedIndex];
    if (chosen && chosen.disabled) {
      var other = Array.prototype.find.call(type.options, function (option) { return !option.disabled; });
      if (other) { type.value = other.value; type.dispatchEvent(new root.Event("change", { bubbles: true })); }
    }
    if (!shown) { shown = true; update(); showRequests(); }
  }
  new root.MutationObserver(permissions).observe(section, { attributes: true, attributeFilter: ["hidden", "data-soccer", "data-virtual"] });
  // The FIFA option is added by competitionsFifa.js.
  new root.MutationObserver(permissions).observe(type, { childList: true });
  permissions();
  update();

  root.OrganizerStart = { value: value, dateText: dateText };
})(window);
