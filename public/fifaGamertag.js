// The account's console and gamertag for FIFA: shown and edited here, on the profile page and on a tournament's page.
(function (root) {
  "use strict";

  var API = "/api/gaming/fifa/gamertag";
  var CONSOLE = { PS5: "PlayStation 5", XBOX: "Xbox Series X|S" };
  var TEXT = {
    es: {
      title: "Tu gamertag para FIFA", console: "Consola", tag: "Gamertag (tu nombre en la consola)", save: "Guardar", change: "Cambiar",
      note: "Escribilo tal como aparece en tu consola: tu rival lo usa para buscarte. Lo ven tus rivales y quien organiza el torneo.",
      saved: "Guardado.", choose: "Elegí tu consola.", invalid: "Ese gamertag no es válido para esa consola.", failed: "No se pudo guardar. Intentá de nuevo.",
    },
    en: {
      title: "Your FIFA gamertag", console: "Console", tag: "Gamertag (your name on the console)", save: "Save", change: "Change",
      note: "Write it exactly as your console shows it: your opponent uses it to find you. Your opponents and the organizer see it.",
      saved: "Saved.", choose: "Choose your console.", invalid: "That gamertag is not valid for that console.", failed: "Could not save. Try again.",
    },
  };
  var SERVER = { "Choose your console.": "choose", "That gamertag is not valid for that console.": "invalid" };

  function mount(host, options) {
    var doc = root.document;
    var settings = options || {};
    var current = null;
    var editing = false;
    var visit = 0;

    function text() {
      var i18n = root.UrbanoI18n;
      return TEXT[i18n && i18n.getLang && i18n.getLang() === "en" ? "en" : "es"];
    }
    function el(tag, attributes, value) {
      var node = doc.createElement(tag);
      Object.keys(attributes || {}).forEach(function (name) { node.setAttribute(name, attributes[name]); });
      if (value !== undefined) node.textContent = String(value);
      return node;
    }
    async function call(method, body) {
      // The sign-in client is declared with const: a global by name, not a property of window.
      var token = await UrbanoAuth.getAccessToken();
      if (!token) return { status: 401, json: null };
      var request = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
      if (body) { request.headers["content-type"] = "application/json"; request.body = JSON.stringify(body); }
      try {
        var response = await root.fetch(API, request);
        return { status: response.status, json: await response.json().catch(function () { return null; }) };
      } catch (error) {
        return { status: 0, json: null };
      }
    }

    function draw(message) {
      var t = text();
      var box = el("section", { class: "pt-card" });
      box.appendChild(el("h2", {}, t.title));
      var status = el("p", { role: "status", class: "pt-note" }, message || "");
      if (current && !editing) {
        box.appendChild(el("p", {}, CONSOLE[current.platform] + " · " + current.gamertag));
        var change = el("button", { type: "button" }, t.change);
        change.addEventListener("click", function () { editing = true; draw(); });
        box.appendChild(change);
      } else {
        box.appendChild(el("label", { for: "ff-console" }, t.console));
        var platform = el("select", { id: "ff-console" });
        platform.appendChild(el("option", { value: "" }, "—"));
        Object.keys(CONSOLE).forEach(function (value) { platform.appendChild(el("option", { value: value }, CONSOLE[value])); });
        platform.value = current ? current.platform : "";
        box.appendChild(platform);
        box.appendChild(el("label", { for: "ff-gamertag-name" }, t.tag));
        var tag = el("input", { id: "ff-gamertag-name", maxlength: "24", autocomplete: "off", autocapitalize: "none", spellcheck: "false" });
        tag.value = current ? current.gamertag : "";
        box.appendChild(tag);
        box.appendChild(el("p", { class: "pt-note" }, t.note));
        var save = el("button", { type: "button" }, t.save);
        save.addEventListener("click", async function () {
          if (!platform.value) { status.textContent = text().choose; return; }
          save.disabled = true;
          var response = await call("PUT", { platform: platform.value, gamertag: tag.value });
          save.disabled = false;
          if (response.status !== 200) {
            var known = response.json && SERVER[response.json.error];
            status.textContent = text()[known || "failed"];
            return;
          }
          current = response.json.gamertag;
          editing = false;
          draw(text().saved);
          if (settings.onSaved) settings.onSaved(current);
        });
        box.appendChild(save);
      }
      box.appendChild(status);
      host.replaceChildren(box);
    }

    // Nothing is shown to somebody who is signed out or has not finished their account.
    async function load() {
      var mine = ++visit;
      host.replaceChildren();
      current = null;
      editing = false;
      var response = await call("GET");
      if (mine !== visit || response.status !== 200) return;
      current = response.json.gamertag;
      draw();
    }

    if (root.UrbanoI18n && root.UrbanoI18n.onChange) root.UrbanoI18n.onChange(function () { if (host.firstChild) draw(); });
    load();
    return { reload: load };
  }

  root.FifaGamertagCard = { mount: mount };
})(window);
