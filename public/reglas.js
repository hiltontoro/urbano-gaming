// URBANO Gaming — Sala: the (i) button of each minigame and the pop-up with its rules.
// At the door, before any game is chosen, the button in the header lists all of them.
// The words follow each game's Product/<Game>_Minigame.md. A number that changes in a game's engine changes
// here too: salaReglas.test.ts reads them from the engines.
(function (root) {
  "use strict";

  var doc = root.document;

  // The cards with a button of their own: read before choosing a game, or while preparing it.
  // While a game is on, the button in the room's header covers every other screen.
  var CARDS = {
    PAPELITOS: ["pp-idle", "pp-config"],
    IMPOSTOR: ["im-idle", "im-config"],
    PIZARRAZO: ["pz-idle", "pz-config"],
    CONFESIONES: ["cf-idle", "cf-config"],
    PURA_PAJA: ["pj-idle", "pj-config"],
    SUMAZO: ["sz-idle", "sz-config"]
  };

  var ALL = "ALL"; // the button at the door: the list, not one game

  // Each game wears in that list the mark its header wears.
  var MARKS = {
    PAPELITOS: "/papelitos-mark.svg",
    IMPOSTOR: "/impostor-mark.svg",
    PIZARRAZO: "/pizarrazo-mark.svg",
    CONFESIONES: "/confesiones-mark.svg",
    PURA_PAJA: "/purapaja-mark.svg",
    SUMAZO: "/sumazo-mark.svg"
  };

  // Each section: a heading and its lines; `numbered` when the order matters.
  var RULES = {
    es: {
      words: { how: "Cómo se juega {game}", all: "Cómo se juega", pick: "Elegí un juego.", back: "‹ Todos los juegos", ok: "Entendido", close: "Cerrar" },
      PAPELITOS: {
        name: "Papelitos",
        lead: "De 4 a 20 personas, en persona y por equipos.",
        sections: [
          { title: "Antes de empezar", lines: [
            "Cada quien escribe sus papelitos en su teléfono: una palabra, una frase o una idea en cada uno. Nadie más los ve.",
            "Se arman al menos 2 equipos, de 2 personas o más."
          ] },
          { title: "Tu turno", lines: [
            "Tocá «Empezar mi turno»: corre el tiempo y solo vos ves el papelito.",
            "Tu equipo adivina en voz alta. Cuando adivinan, tocá «¡Adivinado!» y sale otro.",
            "No se puede pasar. Si rompés la regla de la ronda, el otro equipo canta falta: tocá «Falta», ese papelito vuelve a la bolsa y seguís con otro."
          ] },
          { title: "3 rondas con los mismos papelitos", numbered: true, lines: [
            "Describir: explicá sin decir ninguna parte de lo escrito y sin traducirlo.",
            "Mímica: solo gestos, sin sonidos.",
            "Una palabra: una sola palabra, sin actuar."
          ] },
          { title: "Cómo se gana", lines: [
            "Cada papelito adivinado es un punto. La ronda termina cuando se adivinan todos.",
            "Gana el equipo con más puntos en las 3 rondas. Puede haber empate."
          ] }
        ]
      },
      IMPOSTOR: {
        name: "Impostor",
        lead: "De 3 a 20 personas, en persona.",
        sections: [
          { title: "La carta", lines: [
            "Todos ven la misma palabra secreta, menos el impostor, que solo ve la categoría y tiene que disimular.",
            "Mantené presionada tu carta para verla, sin que nadie más la vea.",
            "En grupos grandes puede haber más de un impostor, y no saben quiénes son los otros."
          ] },
          { title: "Cada vuelta", numbered: true, lines: [
            "Por turnos, cada quien dice en voz alta una sola palabra sobre la palabra secreta.",
            "Discutan quién les suena raro.",
            "Cada quien vota en secreto por otra persona. Quien tenga más votos sale, y se ve si era impostor."
          ] },
          { title: "Las vidas del grupo", lines: [
            "Si sale una persona inocente, el grupo pierde una vida. Hay una vida por cada 5 personas, redondeando hacia arriba.",
            "Con empate se vota otra vez entre quienes empataron. Si vuelven a empatar, nadie sale y el grupo pierde una vida."
          ] },
          { title: "Cómo se gana", lines: [
            "Cuando atrapan al último impostor, tiene un intento para adivinar la palabra entre 8. Si acierta, ganan los impostores; si falla, gana el grupo.",
            "Si el grupo se queda sin vidas, ganan los impostores."
          ] }
        ]
      },
      PIZARRAZO: {
        name: "Pizarrazo",
        lead: "De 4 a 20 personas, en persona y por equipos (de 2 a 4).",
        sections: [
          { title: "El turno", lines: [
            "En cada turno dibuja una persona. Los equipos se alternan y el lápiz va rotando.",
            "Si dibujás vos, tocá «Empezar a dibujar»: corre el tiempo (45, 60 o 90 segundos) y solo vos ves la palabra.",
            "Tu equipo adivina en voz alta mirando el dibujo en sus teléfonos.",
            "Por cada palabra que adivinen, tocá «✓ Adivinada» y sale otra."
          ] },
          { title: "No se vale", lines: [
            "Escribir letras o números, hablar ni hacer señas.",
            "Pasar de palabra."
          ] },
          { title: "Cuando se acaba el tiempo", lines: [
            "Quien dibujó revisa: puede contar la última «justo a tiempo» o quitar la última si la marcó por error."
          ] },
          { title: "Cómo se gana", lines: [
            "Un punto por palabra adivinada. Cada equipo juega de 1 a 6 turnos (normalmente 3).",
            "Gana el equipo con más puntos. Puede haber empate."
          ] }
        ]
      },
      CONFESIONES: {
        name: "Confesiones",
        lead: "De 3 a 20 personas, en persona. Es un «Yo nunca he…» jugado por letras.",
        sections: [
          { title: "Cada frase", numbered: true, lines: [
            "En todos los teléfonos sale la misma frase: «Yo nunca he…».",
            "Respondé en secreto: «Yo sí lo he hecho» o «Yo nunca». La respuesta no se cambia.",
            "Hay 20 segundos. Si no respondés, cuenta como «sí»."
          ] },
          { title: "Las letras", lines: [
            "Cada «sí» te da una letra de PECADO: primero la P, después la E, y así.",
            "Con las 6 letras quedás fuera: seguís mirando, sin responder."
          ] },
          { title: "El picante", lines: [
            "Hay tres niveles: Suave, Picante y Muy picante (solo para mayores de edad). Se puede cambiar entre frases."
          ] },
          { title: "Cómo se gana", lines: [
            "Son 10 frases. La partida también termina si queda una persona o ninguna.",
            "Ganan quienes tengan menos letras. Si todos terminan igual, es empate."
          ] }
        ]
      },
      PURA_PAJA: {
        name: "Pura Paja",
        lead: "De 3 a 20 personas, en persona. Dos verdades y una mentira.",
        sections: [
          { title: "Antes de empezar", lines: [
            "Escribí en tu teléfono dos verdades y una mentira sobre vos. Nadie las ve hasta tu turno."
          ] },
          { title: "En cada turno", numbered: true, lines: [
            "Salen las tres frases de una persona, revueltas, y esa persona las lee en voz alta.",
            "La mesa le pregunta lo que quiera.",
            "Los demás votan en secreto cuál es la pura paja: la mentira. El voto se puede cambiar hasta que cierren la votación.",
            "Se revela cuál era, quién la descubrió y quién se la creyó."
          ] },
          { title: "Cómo se gana", lines: [
            "Si descubrís la mentira, ganás 1 punto.",
            "Quien la contó gana 1 punto por cada persona que engañó.",
            "Gana quien tenga más puntos cuando hayan pasado todos. Puede haber empate."
          ] }
        ]
      },
      SUMAZO: {
        name: "Sumazo",
        lead: "De 2 a 20 personas, todos con el mismo tablero al mismo tiempo.",
        sections: [
          { title: "Cómo se juega", lines: [
            "Tocá un número y después uno igual que esté al lado (arriba, abajo, izquierda o derecha): se juntan en su suma, en la segunda casilla.",
            "Los números de arriba caen y entran nuevos. A todos les salen los mismos."
          ] },
          { title: "Cada ronda", lines: [
            "Dura 30 jugadas o 2 minutos, lo que pase primero.",
            "Si te quedás sin parejas, tu ronda termina antes.",
            "Mientras jugás solo ves tus puntos. Al terminar la ronda sale la tabla."
          ] },
          { title: "Cómo se gana", lines: [
            "Cada número que formás vale lo que es: hacer un 8 vale 8 puntos.",
            "Son 3 rondas, cada una con un tablero nuevo.",
            "Gana quien sume más puntos. Puede haber empate."
          ] }
        ]
      }
    },
    en: {
      words: { how: "How to play {game}", all: "How to play", pick: "Pick a game.", back: "‹ All games", ok: "Got it", close: "Close" },
      PAPELITOS: {
        name: "Papelitos",
        lead: "4 to 20 people, in person and in teams.",
        sections: [
          { title: "Before you start", lines: [
            "Everyone writes their slips on their phone: a word, a phrase or an idea on each. Nobody else sees them.",
            "At least 2 teams are formed, with 2 people or more in each."
          ] },
          { title: "Your turn", lines: [
            "Tap “Start my turn”: the time runs and only you see the slip.",
            "Your team guesses out loud. When they get it, tap “Guessed!” and the next one comes up.",
            "You cannot pass. If you break the rule of the round, the other team calls a foul: tap “Foul”, that slip goes back to the jar and you carry on with another."
          ] },
          { title: "3 rounds with the same slips", numbered: true, lines: [
            "Describe: explain it without saying any part of what is written and without translating it.",
            "Mime: gestures only, no sounds.",
            "One word: a single word, no acting."
          ] },
          { title: "How to win", lines: [
            "Each slip guessed is one point. A round ends when all of them have been guessed.",
            "The team with most points over the 3 rounds wins. There can be a tie."
          ] }
        ]
      },
      IMPOSTOR: {
        name: "Impostor",
        lead: "3 to 20 people, in person.",
        sections: [
          { title: "Your card", lines: [
            "Everyone sees the same secret word except the impostor, who only sees the category and has to blend in.",
            "Press and hold your card to see it, without letting anyone else look.",
            "A large group can have more than one impostor, and they do not know who the others are."
          ] },
          { title: "Each round", numbered: true, lines: [
            "In turns, everyone says out loud a single word about the secret word.",
            "Argue about who sounds odd.",
            "Everyone votes in secret for somebody else. Whoever gets most votes leaves, and you see whether they were an impostor."
          ] },
          { title: "The group's lives", lines: [
            "If an innocent person leaves, the group loses a life. There is one life for every 5 people, rounded up.",
            "A tie is voted again among those who tied. A second tie: nobody leaves and the group loses a life."
          ] },
          { title: "How to win", lines: [
            "When the last impostor is caught, they get one try to pick the word out of 8. Right: the impostors win. Wrong: the group wins.",
            "If the group runs out of lives, the impostors win."
          ] }
        ]
      },
      PIZARRAZO: {
        name: "Pizarrazo",
        lead: "4 to 20 people, in person and in teams (2 to 4).",
        sections: [
          { title: "The turn", lines: [
            "One person draws each turn. The teams alternate and the pencil goes round.",
            "If it is your turn, tap “Start drawing”: the time runs (45, 60 or 90 seconds) and only you see the word.",
            "Your team guesses out loud, watching the drawing on their phones.",
            "For each word they guess, tap “✓ Got it” and the next one comes up."
          ] },
          { title: "Not allowed", lines: [
            "Writing letters or numbers, talking or making signs.",
            "Passing a word."
          ] },
          { title: "When the time is up", lines: [
            "Whoever drew checks: they can count the last one “just in time” or take the last one off if it was marked by mistake."
          ] },
          { title: "How to win", lines: [
            "One point for each word guessed. Each team plays 1 to 6 turns (usually 3).",
            "The team with most points wins. There can be a tie."
          ] }
        ]
      },
      CONFESIONES: {
        name: "Confesiones",
        lead: "3 to 20 people, in person. “Never have I ever”, played for letters.",
        sections: [
          { title: "Each phrase", numbered: true, lines: [
            "Every phone shows the same phrase: “Never have I ever…”.",
            "Answer in secret: “Yes, I have” or “Never have I”. An answer cannot be changed.",
            "You have 20 seconds. No answer counts as a “yes”."
          ] },
          { title: "The letters", lines: [
            "Each “yes” gives you a letter of PECADO (“sin” in Spanish): first the P, then the E, and so on.",
            "With all 6 letters you are out: you keep watching and no longer answer."
          ] },
          { title: "The spice", lines: [
            "There are three levels: Mild, Spicy and Very spicy (adults only). It can be changed between phrases."
          ] },
          { title: "How to win", lines: [
            "There are 10 phrases. The match also ends when one person or nobody is left.",
            "Whoever has the fewest letters wins. If everyone ends level, it is a tie."
          ] }
        ]
      },
      PURA_PAJA: {
        name: "Pura Paja",
        lead: "3 to 20 people, in person. Two truths and a lie.",
        sections: [
          { title: "Before you start", lines: [
            "On your phone, write two truths and one lie about yourself. Nobody sees them before your turn."
          ] },
          { title: "Each turn", numbered: true, lines: [
            "One person's three statements come up, shuffled, and that person reads them out loud.",
            "The table asks them whatever it likes.",
            "Everyone else votes in secret for the lie. A vote can be changed until voting is closed.",
            "The lie is revealed, with who spotted it and who fell for it."
          ] },
          { title: "How to win", lines: [
            "If you spot the lie, you get 1 point.",
            "Whoever told it gets 1 point for each person fooled.",
            "Most points after everyone has had a turn wins. There can be a tie."
          ] }
        ]
      },
      SUMAZO: {
        name: "Sumazo",
        lead: "2 to 20 people, all on the same board at the same time.",
        sections: [
          { title: "How to play", lines: [
            "Tap a number and then an equal one right beside it (up, down, left or right): they join into their sum, on the second square.",
            "The numbers above fall and new ones come in. Everyone gets the same ones."
          ] },
          { title: "Each round", lines: [
            "It lasts 30 moves or 2 minutes, whichever comes first.",
            "With no pair left, your round ends early.",
            "While you play you only see your own points. The table comes up when the round ends."
          ] },
          { title: "How to win", lines: [
            "Each number you make is worth itself: making an 8 is 8 points.",
            "There are 3 rounds, each on a new board.",
            "Most points wins. There can be a tie."
          ] }
        ]
      }
    }
  };

  var overlay = null;
  var headButton = null;
  var shown = null; // the game whose rules are on screen, or ALL for the list
  var fromList = false; // a game reached from the list offers the way back
  var opener = null;

  function lang() {
    var module = root.UrbanoI18n;
    var chosen = module && typeof module.getLang === "function" ? module.getLang() : "es";
    return RULES[chosen] ? chosen : "es";
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function how(game) {
    var words = RULES[lang()];
    return game === ALL ? words.words.all : words.words.how.replace("{game}", words[game].name);
  }

  function name(button) {
    var label = how(button.getAttribute("data-rules"));
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
  }

  // icon-btn: keeps siteShell's pill size off a round button.
  function infoButton() {
    var button = el("button", "sala-info icon-btn");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    var mark = el("span", "", "i");
    mark.setAttribute("aria-hidden", "true");
    button.appendChild(mark);
    button.addEventListener("click", function () {
      open(button.getAttribute("data-rules"), button);
    });
    return button;
  }

  function render() {
    var words = RULES[lang()];
    doc.getElementById("reglas-title").textContent = how(shown);
    var body = doc.getElementById("reglas-body");
    body.textContent = "";
    if (shown === ALL) listGames(body, words);
    else explain(body, words);
    doc.getElementById("reglas-ok").textContent = shown === ALL ? words.words.close : words.words.ok;
    doc.getElementById("reglas-x").setAttribute("aria-label", words.words.close);
  }

  /** At the door: the games, each one tap from its rules. */
  function listGames(body, words) {
    body.appendChild(el("p", "reglas-lead", words.words.pick));
    var list = el("div", "reglas-games");
    Object.keys(CARDS).forEach(function (game) {
      var row = el("button", "reglas-game tile"); // tile: keeps siteShell's pill size off it
      row.type = "button";
      row.setAttribute("data-game", game);
      var mark = el("img");
      mark.setAttribute("src", MARKS[game]);
      mark.setAttribute("alt", "");
      row.appendChild(mark);
      row.appendChild(el("span", "", words[game].name));
      row.addEventListener("click", function () {
        turn(game);
      });
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  function explain(body, words) {
    var rules = words[shown];
    if (fromList) {
      var back = el("button", "reglas-back tile", words.words.back);
      back.type = "button";
      back.addEventListener("click", function () {
        turn(ALL);
      });
      body.appendChild(back);
    }
    body.appendChild(el("p", "reglas-lead", rules.lead));
    rules.sections.forEach(function (section) {
      body.appendChild(el("h3", "", section.title));
      var list = el(section.numbered ? "ol" : "ul");
      section.lines.forEach(function (line) {
        list.appendChild(el("li", "", line));
      });
      body.appendChild(list);
    });
  }

  /** From the list to one game's rules and back, in the same pop-up. */
  function turn(which) {
    var left = shown;
    shown = which;
    fromList = which !== ALL;
    render();
    overlay.firstChild.scrollTop = 0;
    var next = overlay.querySelector(fromList ? ".reglas-back" : '.reglas-game[data-game="' + left + '"]');
    if (next) next.focus({ preventScroll: true });
  }

  function open(which, from) {
    if (which !== ALL && !RULES.es[which]) return;
    shown = which;
    fromList = false;
    opener = from || null;
    render();
    overlay.hidden = false;
    overlay.firstChild.scrollTop = 0;
    doc.getElementById("reglas-ok").focus({ preventScroll: true });
  }

  function close() {
    if (!shown) return;
    shown = null;
    overlay.hidden = true;
    if (opener && doc.contains(opener)) opener.focus({ preventScroll: true });
    opener = null;
  }

  function build() {
    overlay = el("div", "sala-overlay");
    overlay.id = "reglas";
    overlay.hidden = true;
    var dialog = el("div", "sala-dialog reglas-dialog");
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
    var actions = el("div", "sala-dialog-actions");
    var ok = el("button", "sala-secondary");
    ok.type = "button";
    ok.id = "reglas-ok";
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
    // Before the room's own questions, so that one of those shows on top.
    doc.body.insertBefore(overlay, doc.getElementById("dialog"));
  }

  function mount() {
    build();
    Object.keys(CARDS).forEach(function (game) {
      CARDS[game].forEach(function (id) {
        var card = doc.getElementById(id);
        if (!card) return;
        var button = infoButton();
        button.setAttribute("data-rules", game);
        name(button);
        card.classList.add("sala-card--info");
        card.insertBefore(button, card.firstChild);
      });
    });
    headButton = infoButton();
    headButton.id = "sala-info";
    headButton.hidden = true;
    doc.getElementById("sala-game").appendChild(headButton);

    var module = root.UrbanoI18n;
    if (module && typeof module.onChange === "function") {
      module.onChange(function () {
        var buttons = doc.querySelectorAll(".sala-info[data-rules]");
        for (var i = 0; i < buttons.length; i++) name(buttons[i]);
        if (shown) render();
      });
    }
  }

  /** The room's header follows the game; so does its button. At the door, before any game, it lists them all. */
  function header(game, atDoor) {
    var which = game ? (RULES.es[game] ? game : null) : atDoor ? ALL : null;
    headButton.hidden = !which;
    if (!which) return;
    headButton.setAttribute("data-rules", which);
    name(headButton);
  }

  mount();
  root.UrbanoReglas = { header: header, rules: RULES };
})(typeof window !== "undefined" ? window : this);
