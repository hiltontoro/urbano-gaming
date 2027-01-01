// URBANO Gaming — Trivia: the (i) button and the pop-up with how it is played. It sits on Trivia's page, on the host's
// room card and on a player's phone while a question is on, so the same words are read from all three.
// The words say what Trivia does: one question at a time with options, the answer can be changed until it closes, 10 points a
// correct answer unless the host set another number, and the winner is whoever ends with most points.
// Language: the one chosen in the menu (urbano.lang), Spanish when nothing is chosen.
(function (root) {
  "use strict";

  var doc = root.document;

  var RULES = {
    es: {
      words: { how: "Cómo se juega Trivia", ok: "Entendido", close: "Cerrar", info: "Reglas de Trivia" },
      lead: "Una sesión en vivo: un anfitrión lleva las preguntas y todo el grupo juega desde su celular.",
      sections: [
        { title: "Para entrar", lines: [
          "Entrá a gaming.urbanohn.com con tu cuenta URBANO y escribí el código de la sala que comparte el anfitrión, o escaneá su QR.",
          "Si ya jugaron una ronda, el anfitrión puede abrir otra y quienes estaban dentro entran solos."
        ] },
        { title: "Cada pregunta", numbered: true, lines: [
          "La pregunta llega con varias opciones. Tocá la que creas correcta.",
          "Podés cambiar tu respuesta mientras la pregunta siga abierta: vale la última que tocaste.",
          "El anfitrión muestra la respuesta correcta y quiénes acertaron; si hay reloj o pantalla grande, aparece sola cuando todos contestaron o se acaba el tiempo.",
          "Enseguida llega la siguiente pregunta."
        ] },
        { title: "Los puntos", lines: [
          "Cada respuesta correcta suma 10 puntos, salvo que el anfitrión haya puesto otro valor a esa pregunta.",
          "Contestar rápido no da más puntos: lo que cuenta es acertar."
        ] },
        { title: "Cómo se gana", lines: [
          "Después de la última pregunta salen las posiciones. Gana quien termine con más puntos.",
          "Si hay una pantalla grande, el podio se ve ahí, lugar por lugar."
        ] }
      ]
    },
    en: {
      words: { how: "How to play Trivia", ok: "Got it", close: "Close", info: "Trivia rules" },
      lead: "A live session: a host runs the questions and the whole group plays from their phones.",
      sections: [
        { title: "Joining", lines: [
          "Go to gaming.urbanohn.com with your URBANO account and type the room code the host shares, or scan their QR.",
          "If you already played a round, the host can open another one and whoever was inside joins on their own."
        ] },
        { title: "Each question", numbered: true, lines: [
          "The question arrives with several options. Tap the one you think is right.",
          "You can change your answer while the question is still open: the last one you tapped counts.",
          "The host shows the right answer and who got it; with a clock or a big screen it comes up by itself once everybody has answered or the time runs out.",
          "The next question follows right away."
        ] },
        { title: "Points", lines: [
          "Each correct answer is worth 10 points, unless the host gave that question another value.",
          "Answering fast does not earn more: getting it right is what counts."
        ] },
        { title: "How to win", lines: [
          "After the last question the standings come up. Whoever ends with the most points wins.",
          "With a big screen, the podium plays there, place by place."
        ] }
      ]
    }
  };

  var overlay = null;
  var opener = null;
  var buttons = [];

  function lang() {
    var chosen = null;
    var module = root.UrbanoI18n;
    if (module && typeof module.getLang === "function") chosen = module.getLang();
    if (!chosen) {
      try { chosen = root.localStorage.getItem("urbano.lang"); } catch (error) { /* storage blocked: Spanish */ }
    }
    return chosen === "en" ? "en" : "es";
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function injectCss() {
    var css = doc.createElement("style");
    css.textContent =
      ".trivia-info{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:44px;height:44px;" +
      // Purple on every page: a page's own --accent can be gold, and gold is only for winners.
      "min-width:44px;min-height:44px;padding:0;margin:0;border-radius:50%;border:1px solid var(--exp-purple,#7c3aed);" +
      "background:transparent;color:var(--exp-purple-soft,#b57cff);font:700 17px/1 Georgia,'Times New Roman',serif;font-style:italic;cursor:pointer}" +
      ".trivia-info:focus-visible{outline:2px solid var(--exp-purple-soft,#b57cff);outline-offset:2px}" +
      ".trivia-info[hidden]{display:none}" +
      ".trivia-reglas{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;" +
      "background:rgba(0,0,0,.72)}" +
      ".trivia-reglas[hidden]{display:none}" +
      ".trivia-reglas-dialog{position:relative;box-sizing:border-box;width:100%;max-width:460px;max-height:calc(100vh - 32px);" +
      "overflow-y:auto;padding:22px 20px 18px;border-radius:16px;border:1px solid #2f2a3d;background:#15121d;color:#f5f1e8;" +
      "font-family:inherit;text-align:left}" +
      ".trivia-reglas-dialog h2{margin:0 40px 8px 0;font-size:20px;line-height:1.25;color:#f5f1e8}" +
      ".trivia-reglas-dialog h3{margin:16px 0 6px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#b9a6ff}" +
      ".trivia-reglas-dialog p{margin:0;font-size:14px;line-height:1.5;color:#b7b2a6}" +
      ".trivia-reglas-dialog ul,.trivia-reglas-dialog ol{margin:0;padding-left:20px}" +
      ".trivia-reglas-dialog li{margin:0 0 7px;font-size:14px;line-height:1.5;color:#f5f1e8}" +
      ".trivia-reglas-x{position:absolute;top:8px;right:8px;width:44px;height:44px;border:0;border-radius:50%;background:transparent;" +
      "color:#f5f1e8;font-size:26px;line-height:1;cursor:pointer}" +
      ".trivia-reglas-ok{display:block;width:100%;min-height:48px;margin:16px 0 0;border:1px solid #8b5cf6;border-radius:12px;" +
      "background:transparent;color:#f5f1e8;font:600 15px/1 inherit;font-family:inherit;cursor:pointer}";
    doc.head.appendChild(css);
  }

  function words() {
    return RULES[lang()];
  }

  function nameButton(button) {
    var label = words().words.info;
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
  }

  function render() {
    var rules = words();
    doc.getElementById("trivia-reglas-title").textContent = rules.words.how;
    var body = doc.getElementById("trivia-reglas-body");
    body.textContent = "";
    body.appendChild(el("p", "", rules.lead));
    rules.sections.forEach(function (section) {
      body.appendChild(el("h3", "", section.title));
      var list = el(section.numbered ? "ol" : "ul");
      section.lines.forEach(function (line) { list.appendChild(el("li", "", line)); });
      body.appendChild(list);
    });
    doc.getElementById("trivia-reglas-ok").textContent = rules.words.ok;
    doc.getElementById("trivia-reglas-x").setAttribute("aria-label", rules.words.close);
    for (var i = 0; i < buttons.length; i++) nameButton(buttons[i]);
  }

  function open(from) {
    opener = from || null;
    render();
    overlay.hidden = false;
    overlay.firstChild.scrollTop = 0;
    doc.getElementById("trivia-reglas-ok").focus({ preventScroll: true });
  }

  function close() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    if (opener && doc.contains(opener)) opener.focus({ preventScroll: true });
    opener = null;
  }

  function build() {
    injectCss();
    overlay = el("div", "trivia-reglas");
    overlay.id = "trivia-reglas";
    overlay.hidden = true;
    var dialog = el("div", "trivia-reglas-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "trivia-reglas-title");
    var x = el("button", "trivia-reglas-x", "×");
    x.type = "button";
    x.id = "trivia-reglas-x";
    x.addEventListener("click", close);
    var title = el("h2");
    title.id = "trivia-reglas-title";
    var body = el("div");
    body.id = "trivia-reglas-body";
    var ok = el("button", "trivia-reglas-ok");
    ok.type = "button";
    ok.id = "trivia-reglas-ok";
    ok.addEventListener("click", close);
    [x, title, body, ok].forEach(function (node) { dialog.appendChild(node); });
    overlay.appendChild(dialog);
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) close(); // a tap beside the sheet
    });
    doc.addEventListener("keydown", function (event) {
      if (!overlay.hidden && event.key === "Escape") close();
    });
    doc.body.appendChild(overlay);

    // The words follow the menu's language, which may change with the sheet open.
    var module = root.UrbanoI18n;
    if (module && typeof module.onChange === "function") module.onChange(render);
    if (typeof root.MutationObserver === "function") {
      new root.MutationObserver(render).observe(doc.documentElement, { attributes: true, attributeFilter: ["lang"] });
    }
  }

  /** A round (i) button inside `parent`, at its start or end; the caller shows or hides it with `.hidden`. */
  function button(parent, atStart) {
    if (!parent) return null;
    var made = el("button", "trivia-info");
    made.type = "button";
    made.setAttribute("aria-haspopup", "dialog");
    var mark = el("span", "", "i");
    mark.setAttribute("aria-hidden", "true");
    made.appendChild(mark);
    nameButton(made);
    made.addEventListener("click", function () { open(made); });
    if (atStart && parent.firstChild) parent.insertBefore(made, parent.firstChild);
    else parent.appendChild(made);
    buttons.push(made);
    return made;
  }

  build();
  root.TriviaReglas = { button: button, open: open, close: close, rules: RULES };
})(typeof window !== "undefined" ? window : this);
