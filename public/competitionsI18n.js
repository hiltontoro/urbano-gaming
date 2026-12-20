// URBANO Competitions — Spanish for the competition pages (Founder decision 2026-12-11: everything in Competitions can be read in Spanish).
//
// The English sentence is the key: a page writes say("Save official score"), with {0}, {1}… for its values, say("{0} of {1} matches completed", done, all). In English,
// or if /competitionsI18n.es.js, this file or /urbanoI18n.js does not load, the page shows the English it already has. Which language it is (Spanish by default, kept per viewer) belongs
// to /urbanoI18n.js. Only the page's own words are looked up: team, player, venue and competition names are values and are never translated. A message from the
// server is translated only when it is an exact, known one; anything else is shown as received.
(function (root) {
  "use strict";

  // The sentences come from /competitionsI18n.es.js (data only). Without it every lookup misses and the page stays in English.
  var DATA = root.CompetitionsI18nEs || {};
  var ES = DATA.text || {};
  var FIELDS = DATA.fields || {};
  // Server sentences that carry a value are listed by their shape, "… {0}.": the sentence is matched, and a value that is itself a known sentence or field name is translated too.
  var SHAPES = (DATA.server || []).map(function (source) {
    var literal = source.split(/\{\d+\}/).map(function (part) { return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); });
    return [new RegExp("^" + literal.join("(.+?)") + "$"), ES[source]];
  });

  var ATTRIBUTES = ["placeholder", "aria-label", "title", "alt"];
  var own = function (key) { return Object.prototype.hasOwnProperty.call(ES, key); };
  var normal = function (value) { return String(value).replace(/\s+/g, " ").trim(); };

  function spanish() {
    var i18n = root.UrbanoI18n;
    return !!i18n && typeof i18n.getLang === "function" && i18n.getLang() === "es";
  }

  function fill(template, values) {
    return String(template).replace(/\{(\d+)\}/g, function (whole, n) { return values && n < values.length ? String(values[n]) : whole; });
  }

  function t(source, values) {
    return fill(spanish() && own(source) ? ES[source] : source, values);
  }

  /** A server's error text: the exact sentence or a known shape of it; otherwise the text itself. */
  function serverMessage(message) {
    if (!spanish() || typeof message !== "string") return message;
    if (own(message)) return ES[message];
    for (var i = 0; i < SHAPES.length; i++) {
      var found = SHAPES[i][0].exec(message);
      if (found) return fill(SHAPES[i][1], found.slice(1).map(function (part) { return own(part) ? ES[part] : Object.prototype.hasOwnProperty.call(FIELDS, part) ? FIELDS[part] : part; }));
    }
    return message;
  }

  /** Translates markup the page wrote itself (its static HTML and its empty shells): whole text nodes and the attributes a person reads. */
  function translate(node) {
    if (!node || !spanish()) return node;
    var doc = node.ownerDocument || root.document;
    var walker = doc.createTreeWalker(node, 4);
    var texts = [];
    for (var text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text);
    texts.forEach(function (item) {
      var parent = item.parentNode && item.parentNode.nodeName;
      var key = normal(item.nodeValue);
      if (parent === "SCRIPT" || parent === "STYLE" || !key || !own(key)) return;
      item.nodeValue = (/^\s/.test(item.nodeValue) ? " " : "") + ES[key] + (/\s$/.test(item.nodeValue) ? " " : "");
    });
    var elements = node.querySelectorAll ? [node].concat(Array.prototype.slice.call(node.querySelectorAll("*"))) : [];
    elements.forEach(function (element) {
      ATTRIBUTES.forEach(function (name) {
        var value = element.getAttribute && element.getAttribute(name);
        if (value && own(normal(value))) element.setAttribute(name, ES[normal(value)]);
      });
    });
    return node;
  }

  root.CompetitionsI18n = {
    t: t,
    serverMessage: serverMessage,
    translate: translate,
    // Dates: Spanish dates in Spanish; in English the browser's own format, as before.
    locale: function () { return spanish() ? "es-HN" : undefined; },
    dictionary: function () { return Object.assign({}, ES); }
  };

  // The static page is translated once, before anything is drawn from data; changing the language reloads, so every part is drawn again.
  if (root.document && spanish()) {
    translate(root.document.body);
    if (own(root.document.title)) root.document.title = ES[root.document.title];
  }
  if (root.UrbanoI18n && typeof root.UrbanoI18n.onChange === "function") {
    root.UrbanoI18n.onChange(function () { root.location.reload(); });
  }
})(typeof window !== "undefined" ? window : globalThis);
