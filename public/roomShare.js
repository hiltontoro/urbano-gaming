// Sharing a room and getting into one. `invite` is the room's code in large letters with a QR of its link, for the person
// next to you; `codeEntry` is «Tengo un código», which takes the player to whatever game the code belongs to.
// The QR is drawn here (triviaScreenQr.js), so the address of a room never leaves the phone to become an image.
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish on a page that does not load it.
(function (root) {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  // The room codes' own alphabet: no I, L, O, 0 or 1.
  var CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
  // The games with a page of their own. Every other kind of room is joined on the shared entry page.
  var PAGES = {
    DUEL_ROOM: "/duelo/",
    RADAR_ROOM: "/radar/",
    LINEA_ROOM: "/linea/",
    CHESS_ROOM: "/ajedrez/",
    CRUZA_ROOM: "/cruza/",
  };
  var WORDS = {
    es: {
      qr: "Código QR para entrar a la partida",
      scan: "Que escanee este QR con la cámara de su teléfono.",
      code: "Código",
      have: "¿Tenés un código?",
      go: "Entrar",
      shape: "El código tiene 6 letras y números.",
      missing: "No encontramos una partida con ese código.",
      failed: "No se pudo entrar. Revisá tu conexión e intentá de nuevo.",
    },
    en: {
      qr: "QR code to join the game",
      scan: "Have them scan this QR with their phone camera.",
      code: "Code",
      have: "Have a code?",
      go: "Join",
      shape: "The code has 6 letters and numbers.",
      missing: "We couldn't find a game with that code.",
      failed: "Couldn't join. Check your connection and try again.",
    },
  };

  /** The site's language module, or null when the page has none that can tell the language. */
  function i18n() {
    return typeof UrbanoI18n !== "undefined" && UrbanoI18n && typeof UrbanoI18n.getLang === "function" ? UrbanoI18n : null;
  }

  function say(key) {
    var module = i18n();
    return ((module && WORDS[module.getLang()]) || WORDS.es)[key];
  }

  function el(tag, attributes, text) {
    var node = root.document.createElement(tag);
    Object.keys(attributes || {}).forEach(function (name) {
      node.setAttribute(name, attributes[name]);
    });
    if (text) node.textContent = text;
    return node;
  }

  /** Writes one of this file's words into a node, and notes which, so that a change of language can write it again. */
  function write(node, key) {
    follow();
    node.setAttribute("data-rs", key);
    node.textContent = say(key);
    return node;
  }

  // Asked for when something is first drawn, not when this file loads: host.html loads the language module further down.
  var following = false;
  function follow() {
    var module = i18n();
    if (following || !module || !module.onChange) return;
    following = true;
    module.onChange(relabel);
  }

  function relabel() {
    var each = function (selector, change) {
      Array.prototype.forEach.call(root.document.querySelectorAll(selector), change);
    };
    each("[data-rs]", function (node) {
      node.textContent = say(node.getAttribute("data-rs"));
    });
    each("[data-rs-aria]", function (node) {
      node.setAttribute("aria-label", say(node.getAttribute("data-rs-aria")));
    });
  }

  /** The link as a QR, or null when it cannot be drawn (the link and the code still work). `label` names it for a screen reader. */
  function qr(link, label) {
    var matrix;
    try {
      matrix = root.TriviaScreenQr.matrix(link);
    } catch (error) {
      return null;
    }
    var quiet = 4;
    var size = matrix.length + quiet * 2;
    var dark = "";
    for (var y = 0; y < matrix.length; y++)
      for (var x = 0; x < matrix.length; x++) if (matrix[y][x]) dark += "M" + (x + quiet) + " " + (y + quiet) + "h1v1h-1z";
    var svg = root.document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "rs-qr");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label || say("qr"));
    if (!label) {
      // A caller's own label is the caller's to translate; only this file's is written again.
      follow();
      svg.setAttribute("data-rs-aria", "qr");
    }
    var paper = root.document.createElementNS(SVG, "rect");
    paper.setAttribute("width", String(size));
    paper.setAttribute("height", String(size));
    paper.setAttribute("fill", "#fff");
    var ink = root.document.createElementNS(SVG, "path");
    ink.setAttribute("d", dark);
    ink.setAttribute("fill", "#000");
    svg.appendChild(paper);
    svg.appendChild(ink);
    return svg;
  }

  function invite(code, link) {
    var box = el("div", { class: "rs-invite" });
    var picture = qr(link);
    if (picture) {
      box.appendChild(picture);
      box.appendChild(write(el("p", { class: "rs-help" }), "scan"));
    }
    box.appendChild(write(el("p", { class: "rs-label" }), "code"));
    box.appendChild(el("p", { class: "rs-code" }, code));
    return box;
  }

  function codeEntry() {
    var form = el("form", { class: "rs-enter", novalidate: "", "data-form": "code" });
    var input = el("input", {
      id: "rs-code",
      class: "wide-input rs-input",
      type: "text",
      maxlength: "12",
      placeholder: "ABC123",
      autocomplete: "off",
      autocapitalize: "characters",
      autocorrect: "off",
      spellcheck: "false",
      "data-focus": "code",
    });
    var submit = write(el("button", { type: "submit", class: "btn-secondary rs-go" }), "go");
    var status = el("p", { class: "rs-status", role: "status" });
    var row = el("div", { class: "rs-row" });
    row.appendChild(input);
    row.appendChild(submit);
    form.appendChild(write(el("label", { for: "rs-code" }), "have"));
    form.appendChild(row);
    form.appendChild(status);

    function stop(key) {
      submit.disabled = false;
      write(status, key);
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      if (submit.disabled) return;
      var code = input.value.toUpperCase().replace(/[\s-]/g, "");
      if (!CODE.test(code)) return stop("shape");
      submit.disabled = true;
      status.removeAttribute("data-rs");
      status.textContent = "";
      root
        .fetch("/api/rooms/" + code, { cache: "no-store" })
        .then(function (response) {
          if (response.status === 404) return stop("missing");
          if (!response.ok) return stop("failed");
          return response.json().then(function (room) {
            var page = PAGES[room.runtimeType];
            root.location.assign(page ? page + code : "/participant.html?code=" + code);
          });
        })
        .catch(function () {
          stop("failed");
        });
    });
    return form;
  }

  root.RoomShare = { invite: invite, codeEntry: codeEntry, qr: qr };
})(typeof window !== "undefined" ? window : globalThis);
