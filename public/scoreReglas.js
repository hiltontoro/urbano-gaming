// URBANO Score — the "Cómo se juega" button and the pop-up with the rules.
// The words follow lib/gaming/predictions/prizeLadder.ts, nbaLadder.ts and the finalize functions in the database: a change there changes here.
(function (root) {
  "use strict";

  var doc = root.document;

  var RULES = {
    es: {
      open: "Cómo se juega",
      title: "Cómo se juega URBANO Score",
      ok: "Entendido",
      close: "Cerrar",
      lead: "Pronosticás un partido de fútbol desde una sede participante y, si acertás, ganás el premio de esa sede.",
      sections: [
        { title: "Para participar", lines: [
          "Iniciá sesión y elegí un partido abierto en la Cartelera.",
          "Tenés que estar en la sede: tu teléfono pide tu ubicación al enviar.",
          "Enviás una participación por partido. Podés cambiarla hasta que empiece, en la misma sede.",
          "Algunos eventos piden aceptar sus condiciones antes de participar."
        ] },
        { title: "Los niveles", numbered: true, lines: [
          "El marcador exacto.",
          "En los partidos de cuatro niveles: qué equipo anota primero.",
          "Un jugador que marque un gol.",
          "Un minuto en el que se marque un gol."
        ] },
        { title: "Cuántos niveles", lines: [
          "Cada partido ofrece tres o cuatro niveles: la pantalla muestra los que tiene, con sus premios.",
          "Podés enviar al completar un nivel o seguir al siguiente."
        ] },
        { title: "Qué cuenta", lines: [
          "Los 90 minutos y el tiempo agregado. La prórroga y los penales no cuentan.",
          "El goleador puede marcar en cualquier momento. Un autogol no le cuenta.",
          "El minuto tiene que ser exacto: 90 y 90+3 son distintos."
        ] },
        { title: "Cómo se gana", lines: [
          "Cada nivel exige acertar todos los anteriores.",
          "Recibís un solo premio: el del nivel más alto que acertaste en orden. Fallar uno mayor no te quita el que ya lograste.",
          "Cuando se publica el resultado, mirá «Mis participaciones y premios». El premio se reclama con un anfitrión de URBANO."
        ] }
      ]
    },
    en: {
      open: "How to play",
      title: "How to play URBANO Score",
      ok: "Got it",
      close: "Close",
      lead: "You predict a soccer match from a participating venue and, if you are right, you win that venue's prize.",
      sections: [
        { title: "To take part", lines: [
          "Sign in and choose an open match in the line-up.",
          "You have to be at the venue: your phone asks for your location when you send.",
          "You send one entry per match. You can change it until kickoff, at the same venue.",
          "Some events ask you to accept their conditions before taking part."
        ] },
        { title: "The levels", numbered: true, lines: [
          "The exact score.",
          "In four-level matches: which team scores first.",
          "A player who scores a goal.",
          "A minute in which a goal is scored."
        ] },
        { title: "How many levels", lines: [
          "Each match offers three or four levels: the screen shows the ones it has, with their prizes.",
          "You can send after completing a level or go on to the next."
        ] },
        { title: "What counts", lines: [
          "The 90 minutes and stoppage time. Extra time and penalties do not count.",
          "The scorer can score at any moment. An own goal does not count for them.",
          "The minute has to be exact: 90 and 90+3 are different."
        ] },
        { title: "How to win", lines: [
          "Each level requires getting all the ones before it right.",
          "You get one prize: that of the highest level you got right in order. Missing a higher one does not take it away.",
          "When the result is published, see “My participations and prizes”. You claim the prize with an URBANO host."
        ] }
      ]
    }
  };

  // Basketball has its own rules; the pop-up shows those of the sport chosen on the page.
  var NBA = {
    es: {
      lead: "Pronosticás un juego de la NBA desde una sede participante y, si acertás, ganás el premio de esa sede.",
      sections: [
        { title: "Para participar", lines: RULES.es.sections[0].lines },
        { title: "Los niveles", numbered: true, lines: [
          "Quién gana.",
          "Por cuántos puntos: 1–3, 4–6, 7–9, 10–12, 13–15 o 16 o más.",
          "Puntos entre los dos equipos: 209 o menos, 210–219, 220–229, 230–239 o 240 o más."
        ] },
        { title: "Qué cuenta", lines: ["El marcador final, con la prórroga."] },
        { title: "Cómo se gana", lines: RULES.es.sections[4].lines }
      ]
    },
    en: {
      lead: "You predict an NBA game from a participating venue and, if you are right, you win that venue's prize.",
      sections: [
        { title: "To take part", lines: RULES.en.sections[0].lines },
        { title: "The levels", numbered: true, lines: [
          "Who wins.",
          "By how many points: 1–3, 4–6, 7–9, 10–12, 13–15 or 16 or more.",
          "Points of both teams together: 209 or fewer, 210–219, 220–229, 230–239 or 240 or more."
        ] },
        { title: "What counts", lines: ["The final score, overtime included."] },
        { title: "How to win", lines: RULES.en.sections[4].lines }
      ]
    }
  };

  var overlay = null;
  var button = null;
  var opener = null;

  function words() {
    var module = root.UrbanoI18n;
    var chosen = module && typeof module.getLang === "function" ? module.getLang() : "es";
    var lang = RULES[chosen] ? chosen : "es";
    var base = RULES[lang];
    if (!doc.querySelector('[data-sport="basketball"][aria-pressed="true"]')) return base;
    return { open: base.open, title: base.title, ok: base.ok, close: base.close, lead: NBA[lang].lead, sections: NBA[lang].sections };
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function render() {
    var rules = words();
    button.lastChild.textContent = rules.open;
    doc.getElementById("reglas-title").textContent = rules.title;
    var body = doc.getElementById("reglas-body");
    body.textContent = "";
    body.appendChild(el("p", "reglas-lead", rules.lead));
    rules.sections.forEach(function (section) {
      body.appendChild(el("h3", "", section.title));
      var list = el(section.numbered ? "ol" : "ul");
      section.lines.forEach(function (line) { list.appendChild(el("li", "", line)); });
      body.appendChild(list);
    });
    doc.getElementById("reglas-ok").textContent = rules.ok;
    doc.getElementById("reglas-x").setAttribute("aria-label", rules.close);
  }

  function open() {
    opener = doc.activeElement;
    render();
    overlay.hidden = false;
    overlay.firstChild.scrollTop = 0;
    doc.getElementById("reglas-ok").focus({ preventScroll: true });
  }

  function close() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    if (opener && doc.contains(opener)) opener.focus({ preventScroll: true });
  }

  function build() {
    button = doc.getElementById("btn-score-rules");
    if (!button) return;
    overlay = el("div", "reglas-overlay");
    overlay.id = "reglas";
    overlay.hidden = true;
    var dialog = el("div", "reglas-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "reglas-title");
    var x = el("button", "reglas-x icon-btn", "×");
    x.type = "button";
    x.id = "reglas-x";
    x.addEventListener("click", close);
    var title = el("h2");
    title.id = "reglas-title";
    var body = el("div");
    body.id = "reglas-body";
    var ok = el("button", "reglas-ok");
    ok.type = "button";
    ok.id = "reglas-ok";
    ok.addEventListener("click", close);
    [x, title, body, ok].forEach(function (node) { dialog.appendChild(node); });
    overlay.appendChild(dialog);
    overlay.addEventListener("click", function (event) { if (event.target === overlay) close(); });
    doc.body.appendChild(overlay);
    doc.addEventListener("keydown", function (event) { if (event.key === "Escape") close(); });
    button.addEventListener("click", open);
    render();
    var module = root.UrbanoI18n;
    if (module && typeof module.onChange === "function") module.onChange(render);
  }

  build();
})(window);
