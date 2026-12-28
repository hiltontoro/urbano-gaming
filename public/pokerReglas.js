// URBANO Gaming — URBANO Poker: the (i) button and the pop-up with how the game is played.
// The words follow what the Poker engine does (lib/gaming/poker). A number that changes there changes here too:
// __tests__/pokerReglas.test.ts reads them from the engine and from the host form.
//
// A page only needs a button with `data-poker-rules` in it (and this script, and /pokerReglas.css): the button gets its
// round "i", its name and its click from here. The pop-up has its own words in Spanish and English, so it follows the
// page's language by itself (UrbanoI18n on the landing page, sessionSpanish's choice on the session pages) and also when the
// language changes while it is open.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORAGE_KEY = "urbano.lang"; // the same key UrbanoI18n and sessionSpanish.js keep the choice under

  // Each section: a heading and its lines; `numbered` when the order matters.
  var RULES = {
    es: {
      words: { how: "Cómo se juega URBANO Poker", ok: "Entendido", close: "Cerrar" },
      lead: "No-Limit Hold'em, de 2 a 6 personas, cada una en su teléfono.",
      sections: [
        { title: "Antes de empezar", lines: [
          "El anfitrión abre la mesa, elige el stack inicial y las ciegas (por defecto 1000 fichas y ciegas de 5 y 10), y comparte el código.",
          "Cada persona entra con el código o escaneando el QR de la mesa, inicia sesión con su cuenta URBANO si todavía no lo hizo, y toca un asiento libre (hay 6). Las fichas valen solo en esa mesa.",
          "El anfitrión puede jugar también («Yo también juego») o dejar la mesa en una pantalla, sin cartas, para que todos la vean.",
          "El anfitrión reparte la primera mano con «Repartir mano»."
        ] },
        { title: "Cada mano", numbered: true, lines: [
          "Cada quien recibe 2 cartas que solo ve en su teléfono. Dos personas ponen las ciegas, dos apuestas obligatorias que rotan con el botón de dealer.",
          "Se apuesta por turnos, dando la vuelta a la mesa.",
          "Flop: salen 3 cartas en la mesa y se vuelve a apostar.",
          "Turn: sale una carta más y se apuesta otra vez.",
          "River: sale la última carta y se hace la última ronda de apuestas."
        ] },
        { title: "En tu turno", lines: [
          "Tenés 45 segundos (55 en la primera decisión de la mano).",
          "Fold: salís de la mano y perdés lo que pusiste.",
          "Check: seguís sin poner nada, si nadie apostó.",
          "Call: ponés lo necesario para igualar la apuesta y quedarte.",
          "Bet o Raise: la apuesta mínima es la ciega grande, y una subida tiene que ser al menos tan grande como la anterior.",
          "All-in: ponés todas tus fichas."
        ] },
        { title: "Si te tardás", lines: [
          "Cuando se acaba el tiempo, la mesa juega por vos: hace check si no te cuesta nada y, si no, te retira.",
          "Con 2 turnos seguidos sin jugar quedás ausente: no te reparten en las manos que siguen y, en la mano en curso, la mesa juega tus turnos al instante.",
          "Un solo turno perdido se perdona: una jugada tuya empieza la cuenta de nuevo. Para volver después de estar ausente, tocá «Volví»."
        ] },
        { title: "Cómo se gana", lines: [
          "Gana el bote quien arma la mejor mano de 5 cartas entre sus 2 y las 5 de la mesa. De mayor a menor: escalera de color, póker, full house, color, escalera, trío, doble par, par y carta alta.",
          "Si todos los demás se retiran, ganás el bote sin mostrar las cartas. Si llegan al final, se muestran las de quienes siguen.",
          "Un empate reparte el bote en partes iguales.",
          "Quien va all-in con menos fichas solo puede ganar la parte del bote que cubrió: lo demás se juega en un bote aparte."
        ] },
        { title: "La mesa sigue", lines: [
          "Al terminar una mano, solo el anfitrión puede repartir la siguiente durante 30 segundos. Después, cualquiera sentado.",
          "Hacen falta al menos 2 personas con fichas y presentes. Quien se queda sin fichas ya no recibe cartas.",
          "El anfitrión puede cerrar la mesa cuando quiera con «Cerrar mesa», también con una mano en juego (esa mano se cancela)."
        ] },
        { title: "Mesas con historial", lines: [
          "Si el anfitrión elige «Guardar el historial de cada jugador», todos se sientan con su cuenta URBANO y se guarda en qué lugar terminó cada quien.",
          "Cuando se reparte la primera mano ya no se sienta nadie nuevo.",
          "Tus mesas aparecen en tu perfil, en «Mis participaciones», sección Póker."
        ] },
        { title: "Mesas de torneo", lines: [
          "Si el anfitrión elige «Mesa de torneo», la mesa se juega como torneo y guarda el historial: todos se sientan con su cuenta URBANO y, cuando se reparte la primera mano, ya no entra nadie.",
          "Las ciegas (en pantalla, blinds) empiezan en 5 y 10 y suben solas con un reloj que arranca con la primera mano. El anfitrión elige cada cuánto suben, en «Los blinds suben cada»: 10, 15 o 20 minutos.",
          "Cada mano se juega con las ciegas con que se repartió: la subida vale desde la mano siguiente. En la pantalla ves el «Nivel», el «Siguiente nivel» y, si hay límite de tiempo, el «Tiempo restante».",
          "Acá nadie queda ausente: si dejás de jugar, igual te reparten, ponés las ciegas y la mesa juega tus turnos por vos (check si no te cuesta nada y, si no, te retira). La regla de ausente de «Si te tardás» no cuenta en un torneo.",
          "La mesa termina sola, al acabar una mano, cuando quedan con fichas tantas personas como las de «Jugadores que avanzan» (de 1 a 5) o menos, o cuando se acaba el «Límite de tiempo en minutos», si el anfitrión puso uno. Con 1 que avanza, gana la última persona con fichas.",
          "Al terminar se guarda el lugar de cada quien: quien se fue primero queda último y a quienes siguen en pie los ordenan sus fichas. En tu pantalla ves «¡Ganaste el torneo!» o, si no, el lugar en que terminaste."
        ] }
      ]
    },
    en: {
      words: { how: "How to play URBANO Poker", ok: "Got it", close: "Close" },
      lead: "No-Limit Hold'em, 2 to 6 people, each on their own phone.",
      sections: [
        { title: "Before you start", lines: [
          "The host opens the table, picks the starting stack and the blinds (1000 chips and blinds of 5 and 10 unless changed), and shares the code.",
          "Everyone joins with the code or by scanning the table's QR, signs in with their URBANO account if they have not yet, and taps a free seat (there are 6). Chips are only worth something at that table.",
          "The host can play too («I'm playing too») or leave the table on a screen, without cards, for everyone to see.",
          "The host deals the first hand with «Start Hand»."
        ] },
        { title: "Each hand", numbered: true, lines: [
          "Everyone gets 2 cards that only they see on their phone. Two people post the blinds, two forced bets that rotate with the dealer button.",
          "People bet in turn, going around the table.",
          "Flop: 3 cards come out on the table and there is another round of betting.",
          "Turn: one more card, and betting again.",
          "River: the last card, and the last round of betting."
        ] },
        { title: "On your turn", lines: [
          "You have 45 seconds (55 for the first decision of the hand).",
          "Fold: you leave the hand and lose what you put in.",
          "Check: you stay in without paying, if nobody has bet.",
          "Call: you put in what it takes to match the bet and stay.",
          "Bet or Raise: the smallest bet is the big blind, and a raise has to be at least as big as the one before it.",
          "All-in: you put in all your chips."
        ] },
        { title: "If you take too long", lines: [
          "When time runs out the table plays for you: it checks if that costs nothing and folds you if not.",
          "After 2 turns in a row without playing you are away: you are not dealt into the next hands and, in the hand under way, the table plays your turns at once.",
          "One missed turn is forgiven: a move of your own starts the count again. To return after being away, tap «I'm back»."
        ] },
        { title: "How you win", lines: [
          "The pot goes to the best 5-card hand made from your 2 cards and the 5 on the table. From highest to lowest: straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair and high card.",
          "If everyone else folds you win the pot without showing your cards. If it goes to the end, the cards of whoever is still in are shown.",
          "A tie splits the pot evenly.",
          "Whoever goes all-in with fewer chips can only win the part of the pot they covered: the rest is played for in a side pot."
        ] },
        { title: "The table goes on", lines: [
          "When a hand ends, only the host can deal the next one for 30 seconds. After that, anyone seated can.",
          "At least 2 people with chips who are present are needed. Whoever runs out of chips is no longer dealt in.",
          "The host can close the table whenever they want with «End Table», even with a hand in play (that hand is cancelled)."
        ] },
        { title: "Tables with history", lines: [
          "If the host picks «Keep each player's history», everyone sits down with their URBANO account and the place each person finished in is kept.",
          "Once the first hand is dealt, nobody new can sit.",
          "Your tables show up in your profile, under «My participations», in the Poker section."
        ] },
        { title: "Tournament tables", lines: [
          "If the host picks «Tournament table», the table is played as a tournament and keeps each player's history: everyone sits down with their URBANO account and, once the first hand is dealt, nobody else gets in.",
          "The blinds start at 5 and 10 and rise by themselves on a clock that starts with the first hand. The host picks how often in «Blinds rise every»: 10, 15 or 20 minutes.",
          "Each hand is played at the blinds it was dealt with: a rise counts from the next hand. On the screen you see the «Level», the «Next level» and, if there is a time limit, the «Time left».",
          "Nobody sits out here: if you stop playing you are still dealt in, you post the blinds and the table plays your turns for you (check if it costs nothing, otherwise fold). The away rule in «If you take too long» does not apply in a tournament.",
          "The table ends by itself, at the end of a hand, when as many people as «Players who advance» says (1 to 5), or fewer, still have chips, or when the «Time limit in minutes» runs out, if the host set one. With 1 advancing, the last person with chips wins.",
          "When it ends, everyone's place is saved: whoever went out first finishes last and the ones still standing are ranked by their chips. On your screen you see «You won the tournament!» or, if not, the place you finished in."
        ] }
      ]
    }
  };

  var overlay = null;
  var shown = false;
  var opener = null;

  // The page's language: the stored choice first (it is what both language systems keep), else UrbanoI18n, else Spanish.
  function lang() {
    var stored = null;
    try { stored = root.localStorage.getItem(STORAGE_KEY); } catch (error) { /* storage blocked */ }
    if (stored === "en" || stored === "es") return stored;
    var module = root.UrbanoI18n;
    var chosen = module && typeof module.getLang === "function" ? module.getLang() : "es";
    return chosen === "en" ? "en" : "es";
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function name(button) {
    var label = RULES[lang()].words.how;
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
  }

  // icon-btn: keeps siteShell's pill size off a round button.
  function dress(button) {
    if (button.getAttribute("data-poker-rules-ready")) return;
    button.setAttribute("data-poker-rules-ready", "1");
    button.type = "button";
    button.classList.add("pkr-info", "icon-btn");
    button.setAttribute("aria-haspopup", "dialog");
    if (!button.querySelector("span")) {
      var mark = el("span", "", "i");
      mark.setAttribute("aria-hidden", "true");
      button.appendChild(mark);
    }
    button.addEventListener("click", function () { open(button); });
    name(button);
  }

  function render() {
    var words = RULES[lang()];
    doc.getElementById("pkr-title").textContent = words.words.how;
    var body = doc.getElementById("pkr-body");
    body.textContent = "";
    body.appendChild(el("p", "pkr-lead", words.lead));
    words.sections.forEach(function (section) {
      body.appendChild(el("h3", "", section.title));
      var list = el(section.numbered ? "ol" : "ul");
      section.lines.forEach(function (line) { list.appendChild(el("li", "", line)); });
      body.appendChild(list);
    });
    doc.getElementById("pkr-ok").textContent = words.words.ok;
    doc.getElementById("pkr-x").setAttribute("aria-label", words.words.close);
  }

  function open(from) {
    if (!overlay) build();
    shown = true;
    opener = from || null;
    render();
    overlay.hidden = false;
    overlay.firstChild.scrollTop = 0;
    doc.getElementById("pkr-ok").focus({ preventScroll: true });
  }

  function close() {
    if (!shown) return;
    shown = false;
    overlay.hidden = true;
    if (opener && doc.contains(opener)) opener.focus({ preventScroll: true });
    opener = null;
  }

  function build() {
    overlay = el("div", "pkr-overlay");
    overlay.id = "pkr-reglas";
    overlay.hidden = true;
    var dialog = el("div", "pkr-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "pkr-title");
    var x = el("button", "pkr-x icon-btn", "×");
    x.type = "button";
    x.id = "pkr-x";
    x.addEventListener("click", close);
    var title = el("h2");
    title.id = "pkr-title";
    var body = el("div");
    body.id = "pkr-body";
    var actions = el("div", "pkr-actions");
    var ok = el("button", "pkr-ok");
    ok.type = "button";
    ok.id = "pkr-ok";
    ok.addEventListener("click", close);
    actions.appendChild(ok);
    [x, title, body, actions].forEach(function (node) { dialog.appendChild(node); });
    overlay.appendChild(dialog);
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) close(); // a tap beside the sheet
    });
    doc.addEventListener("keydown", function (event) {
      if (shown && event.key === "Escape") close();
    });
    doc.body.appendChild(overlay);
  }

  // The words follow the page when its language changes: re-name every button, and redraw the pop-up if it is open.
  function follow() {
    var buttons = doc.querySelectorAll("[data-poker-rules]");
    for (var i = 0; i < buttons.length; i++) name(buttons[i]);
    if (shown) render();
  }

  function mount() {
    var buttons = doc.querySelectorAll("[data-poker-rules]");
    for (var i = 0; i < buttons.length; i++) dress(buttons[i]);
    var module = root.UrbanoI18n;
    if (module && typeof module.onChange === "function") module.onChange(follow);
    // sessionSpanish.js changes its language on a click of its menu and keeps it in storage: look once its own handler has run.
    doc.addEventListener("click", function (event) {
      var target = event.target && event.target.closest ? event.target.closest("[data-session-lang], [data-lang]") : null;
      if (target) root.setTimeout(follow, 0);
    });
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", mount);
  else mount();

  root.UrbanoPokerReglas = { rules: RULES, open: open, close: close };
})(typeof window !== "undefined" ? window : this);
