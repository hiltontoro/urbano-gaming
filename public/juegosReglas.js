// URBANO Gaming — the (i) button and the pop-up with how it is played, for URBANO Palabra, URBANO Race, URBANO Rutas,
// URBANO Towers, URBANO Sumazo, URBANO Sudoku, Votaciones and the two-player Quiz. (The Sala's minigames, Trivia, Score and Poker have files of their own.)
// The words follow what each engine does; a number that changes in an engine changes here too:
// __tests__/juegosReglas.test.ts reads them from the engines and looks for every button name the text quotes on its page.
//
// A page puts a <button data-juego-reglas="race|rutas|towers|sumazo-solo|sudoku|voting"> where the (i) goes, plus /juegosReglas.css and
// this script. A page that draws its cards from script (the Quiz) calls UrbanoJuegoReglas.corner(card, "duelo"): "duelo" is the Quiz's
// name inside the code.
// Votaciones has no rules written here: its pop-up repeats the page's own "Cómo funciona", so the two cannot disagree.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORAGE_KEY = "urbano.lang"; // the key UrbanoI18n keeps the choice under; Towers has no module to ask

  var WORDS = {
    es: { how: "Cómo se juega {game}", works: "Cómo funciona {game}", ok: "Entendido", close: "Cerrar", vote: "Para votar" },
    en: { how: "How to play {game}", works: "How {game} works", ok: "Got it", close: "Close", vote: "To vote" }
  };

  // Each section: a heading and its lines; `numbered` when the order matters.
  var RULES = {
    es: {
      palabra: {
        name: "URBANO Palabra",
        lead: "Una palabra de cinco letras por día, la misma para todos. Tenés seis intentos.",
        sections: [
          { title: "Cómo se juega", lines: [
            "Escribí una palabra de cinco letras y tocá «Enviar». Tiene que estar en la lista de palabras.",
            "Los acentos no cuentan: ÁRBOL se escribe ARBOL. La Ñ es otra letra.",
            "Dorado: la letra está en su lugar.",
            "Morado: la palabra tiene esa letra, en otro lugar.",
            "Oscuro: la palabra no la tiene, o no tantas veces."
          ] },
          { title: "Tu cuenta y tu racha", lines: [
            "Para jugar necesitás tu cuenta URBANO.",
            "La racha cuenta los días seguidos en que sacaste la palabra. Si un día no la sacás o no jugás, vuelve a empezar.",
            "La palabra nueva sale a medianoche, hora de Honduras.",
            "Con «Compartir» mandás tus cuadritos sin contar la palabra."
          ] }
        ]
      },
      race: {
        name: "URBANO Race",
        lead: "Dos personas, cada una en su pantalla, con el mismo tablero de Towers. Gana quien lo resuelva primero.",
        sections: [
          { title: "Antes de empezar", numbered: true, lines: [
            "Elegí un escenario, tocá «Crear carrera» y compartí el código que aparece.",
            "La otra persona pega el código y toca «Entrar». Quien creó la carrera puede ser uno de los dos: toca «Entrar como jugador».",
            "Con los dos adentro, cada quien toca «Estoy listo». Hay 5 minutos para hacerlo o la carrera se cancela.",
            "Empieza con una cuenta de 3 segundos, al mismo tiempo para los dos."
          ] },
          { title: "El tablero", lines: [
            "Tocá la torre de donde sale la pieza y después la torre donde va.",
            "Solo se mueve la pieza de arriba, y una grande nunca puede ir sobre una más chica.",
            "Pasá todas las piezas a la torre marcada «META», la más grande abajo.",
            "Con «Deshacer» volvés un movimiento atrás.",
            "No ves el tablero de la otra persona."
          ] },
          { title: "Cómo se gana", lines: [
            "Gana quien lo resuelva primero: no hay empate.",
            "Si en 10 minutos nadie lo resuelve, no gana nadie.",
            "Desde que empieza la cuenta regresiva, para cancelar tienen que pedirlo los dos."
          ] }
        ]
      },
      rutas: {
        name: "URBANO Rutas",
        lead: "Un rompecabezas para una persona: sacá las piezas del tablero por su salida.",
        sections: [
          { title: "Las jugadas", lines: [
            "Arrastrá una pieza en línea recta: arriba, abajo, izquierda o derecha. Podés dejarla en cualquier punto del camino.",
            "No atraviesa otras piezas ni las paredes.",
            "Cada salida tiene una figura y un color: una pieza solo sale por las que llevan los suyos.",
            "Una pieza de dos casillas necesita salida para las dos.",
            "Las piezas que no se pueden mover solo estorban."
          ] },
          { title: "Cómo se gana", lines: [
            "Se resuelve cuando salen todas las piezas que se mueven.",
            "No hay límite de tiempo ni de jugadas.",
            "Con «Deshacer» volvés una jugada atrás y con «Reiniciar» empezás de nuevo."
          ] },
          { title: "Los niveles", lines: [
            "Se abren uno por uno y se van poniendo más difíciles.",
            "Si resolvés uno en el mínimo de movimientos, lleva una estrella ★.",
            "Iniciá sesión y tu progreso queda en tu perfil para seguir otro día."
          ] }
        ]
      },
      towers: {
        name: "URBANO Towers",
        lead: "Un rompecabezas para una persona: pasá todas las piezas a la torre marcada «META».",
        sections: [
          { title: "Los movimientos", lines: [
            "Tocá la torre de donde sale la pieza y después la torre donde va.",
            "Solo se mueve la pieza de arriba.",
            "Una pieza grande nunca puede ir sobre una más chica."
          ] },
          { title: "Cómo se gana", lines: [
            "Se resuelve cuando todas las piezas están en la torre «META», la más grande abajo.",
            "Al final ves en cuántos movimientos lo lograste y cuántos eran los mínimos.",
            "No hay límite de tiempo. Con «Deshacer» volvés un movimiento atrás y con «Reiniciar» empezás de nuevo."
          ] },
          { title: "Los niveles", lines: [
            "Se abren uno por uno y se van poniendo más difíciles.",
            "Si resolvés uno en el mínimo de movimientos, lleva una estrella ★.",
            "Iniciá sesión y tu progreso queda en tu perfil para seguir otro día."
          ] }
        ]
      },
      "sumazo-solo": {
        name: "URBANO Sumazo",
        lead: "Un juego para una persona: juntá números iguales hasta llegar a la meta.",
        sections: [
          { title: "Los movimientos", lines: [
            "Tocá un número y después uno igual que esté justo al lado: arriba, abajo, a la izquierda o a la derecha.",
            "Los dos se juntan en la segunda casilla y el número se duplica.",
            "La primera casilla queda libre: lo de arriba cae y entra un número nuevo por esa columna."
          ] },
          { title: "Los niveles", lines: [
            "Cada nivel pide llegar a un número, la «Meta», sin pasarte de sus movimientos.",
            "Se pierde si se acaban los movimientos o no quedan parejas. Con «Deshacer» volvés un movimiento atrás y con «Reiniciar» empezás de nuevo.",
            "Arriba del tablero ves con cuántos movimientos ganás la estrella ★.",
            "Se abren uno por uno y se van poniendo más difíciles.",
            "Para jugar necesitás tu cuenta URBANO: ahí quedan tu progreso y tu mejor puntaje."
          ] },
          { title: "Modo sin fin", lines: [
            "Con «Jugar sin fin» seguís hasta que no queden parejas. Cada suma da tantos puntos como el número que formás.",
            "Tu mejor puntaje queda guardado."
          ] }
        ]
      },
      sudoku: {
        name: "URBANO Sudoku",
        lead: "Un juego para una persona: completá el tablero con los números del 1 al 9.",
        sections: [
          { title: "Cómo se juega", lines: [
            "Cada fila, cada columna y cada caja de 3×3 lleva los números del 1 al 9, sin repetir ninguno.",
            "Tocá una casilla vacía y después un número.",
            "Con «Notas» anotás en chiquito los números que podrían ir. Con «Borrar» quitás un número equivocado o las notas."
          ] },
          { title: "Cómo se gana", lines: [
            "Se gana al llenar todo el tablero.",
            "Cada nivel tiene su tiempo. Si terminás dentro de él, ganás una estrella ★; si además no te equivocaste, dos ★★.",
            "Un número equivocado queda en rojo y suma 30 segundos a tu tiempo.",
            "El reloj corre mientras tenés el tablero a la vista y se detiene si salís.",
            "Si no querés ver el reloj, tocalo para ocultarlo: el tiempo sigue contando para la estrella."
          ] },
          { title: "Los niveles", lines: [
            "Se abren uno por uno y se van poniendo más difíciles, desde «Fácil» hasta «Maestro».",
            "Todos se pueden resolver pensando, sin adivinar.",
            "Si dejás un nivel a medias, lo seguís después en este mismo teléfono, con el mismo tiempo. «Reiniciar» lo pone en cero.",
            "Para jugar necesitás tu cuenta URBANO: ahí quedan tus niveles resueltos."
          ] }
        ]
      },
      duelo: {
        name: "Quiz",
        lead: "Dos personas, cada una en su teléfono y con su cuenta URBANO.",
        sections: [
          { title: "Antes de empezar", numbered: true, lines: [
            "Quien crea el Quiz elige la categoría y cuántas preguntas: 5, 10, 15 o 20.",
            "Envía el enlace a su rival, que entra con su cuenta y toca «Aceptar el reto».",
            "Cuando los dos tocan «¡Vamos!», empieza."
          ] },
          { title: "Cada pregunta", lines: [
            "Hay 15 segundos.",
            "Se elige una opción; en Matemáticas se escribe el número.",
            "Sin respuesta a tiempo cuenta como error."
          ] },
          { title: "Cómo se gana", lines: [
            "Un punto por respuesta correcta: gana quien acierte más.",
            "Si empatan, muerte súbita: gana quien acierte cuando el otro falle.",
            "Si nadie responde dos preguntas seguidas, el Quiz se anula.",
            "Al terminar se puede pedir la revancha, con preguntas nuevas. Quien creó el Quiz puede cambiar de categoría."
          ] }
        ]
      }
    },
    en: {
      palabra: {
        name: "URBANO Palabra",
        lead: "One five-letter Spanish word a day, the same for everybody. You get six tries.",
        sections: [
          { title: "How to play", lines: [
            "Type a five-letter Spanish word and tap «Enter». It has to be in the word list.",
            "Accents do not count: ÁRBOL is typed ARBOL. Ñ is a letter of its own.",
            "Gold: the letter is in its place.",
            "Purple: the word has that letter, somewhere else.",
            "Dark: the word does not have it, or not that many times."
          ] },
          { title: "Your account and your streak", lines: [
            "You need your URBANO account to play.",
            "The streak counts the days in a row you got the word. Miss a day, or the word, and it starts over.",
            "The new word comes at midnight, Honduras time.",
            "«Share» sends your squares without giving the word away."
          ] }
        ]
      },
      race: {
        name: "URBANO Race",
        lead: "Two people, each on their own screen, with the same Towers board. Whoever solves it first wins.",
        sections: [
          { title: "Before you start", numbered: true, lines: [
            "Pick a scenario, tap “Create a Race” and share the code that appears.",
            "The other person pastes the code and taps “Join”. Whoever created the race can be one of the two: tap “Join as a competitor”.",
            "With both in, each taps “I'm ready”. You have 5 minutes to do it or the race is cancelled.",
            "It starts with a 3-second countdown, at the same moment for both."
          ] },
          { title: "The board", lines: [
            "Tap the tower the piece leaves and then the tower it goes to.",
            "Only the top piece moves, and a larger one never goes on a smaller one.",
            "Move every piece to the tower marked “TARGET”, the largest at the bottom.",
            "“Undo” takes back a move.",
            "You do not see the other person's board."
          ] },
          { title: "How to win", lines: [
            "Whoever solves it first wins: there are no ties.",
            "If nobody solves it in 10 minutes, nobody wins.",
            "Once the countdown starts, cancelling needs both of you."
          ] }
        ]
      },
      rutas: {
        name: "URBANO Rutas",
        lead: "A puzzle for one person: get the pieces off the board through their exit.",
        sections: [
          { title: "Your moves", lines: [
            "Drag a piece in a straight line: up, down, left or right. You can leave it anywhere along the way.",
            "It cannot go through other pieces or walls.",
            "Each exit has a shape and a color: a piece only leaves through the ones with its own.",
            "A two-square piece needs an exit for both squares.",
            "Pieces that cannot be moved are only in the way."
          ] },
          { title: "How to win", lines: [
            "It is solved when every piece that moves is out.",
            "There is no time limit and no move limit.",
            "“Undo” takes back a move and “Restart” begins again."
          ] },
          { title: "Levels", lines: [
            "They open one at a time and get harder.",
            "Solve one in the fewest moves and it gets a star ★.",
            "Sign in and your progress stays in your profile, to go on another day."
          ] }
        ]
      },
      towers: {
        name: "URBANO Towers",
        lead: "A puzzle for one person: move every piece to the tower marked “TARGET”.",
        sections: [
          { title: "Your moves", lines: [
            "Tap the tower the piece leaves and then the tower it goes to.",
            "Only the top piece moves.",
            "A larger piece can never rest on a smaller one."
          ] },
          { title: "How to win", lines: [
            "It is solved when every piece is on the “TARGET” tower, the largest at the bottom.",
            "At the end you see how many moves you took and how few were possible.",
            "There is no time limit. “Undo” takes back a move and “Restart” begins again."
          ] },
          { title: "Levels", lines: [
            "They open one at a time and get harder.",
            "Solve one in the fewest moves and it gets a star ★.",
            "Sign in and your progress stays in your profile, to go on another day."
          ] }
        ]
      },
      "sumazo-solo": {
        name: "URBANO Sumazo",
        lead: "A game for one person: join equal numbers until you reach the target.",
        sections: [
          { title: "Your moves", lines: [
            "Tap a number and then an equal one right beside it: up, down, left or right.",
            "The two join in the second square and the number doubles.",
            "The first square empties: what is above falls and a new number comes in at the top of that column."
          ] },
          { title: "Levels", lines: [
            "Each level asks you to reach a number, the “Target”, within its moves.",
            "You lose when the moves run out or no pairs are left. “Undo” takes back a move and “Restart” begins again.",
            "Above the board you see how few moves win the star ★.",
            "They open one at a time and get harder.",
            "You need your URBANO account to play: your progress and your best score are kept there."
          ] },
          { title: "Endless mode", lines: [
            "“Play endless” goes on until no pairs are left. Each join scores as many points as the number it makes.",
            "Your best score is kept."
          ] }
        ]
      },
      sudoku: {
        name: "URBANO Sudoku",
        lead: "A game for one person: fill the board with the numbers 1 to 9.",
        sections: [
          { title: "How to play", lines: [
            "Every row, every column and every 3×3 box holds the numbers 1 to 9, none of them twice.",
            "Tap an empty square and then a number.",
            "With “Notes” you jot down small the numbers that could go there. “Erase” removes a wrong number or the notes."
          ] },
          { title: "How to win", lines: [
            "You win when the whole board is filled.",
            "Each level has its time. Finish within it for one star ★; with no mistakes as well, two ★★.",
            "A wrong number stays in red and adds 30 seconds to your time.",
            "The clock runs while you can see the board and stops when you leave.",
            "If you would rather not see the clock, tap it to hide it: the time still counts for the star."
          ] },
          { title: "Levels", lines: [
            "They open one at a time and get harder, from “Easy” to “Master”.",
            "Every one can be solved by thinking, without guessing.",
            "Leave a level half done and you can go on later on this phone, with the same time. “Restart” sets it to zero.",
            "You need your URBANO account to play: your solved levels are kept there."
          ] }
        ]
      },
      duelo: {
        name: "Quiz",
        lead: "Two people, each on their own phone and with their URBANO account.",
        sections: [
          { title: "Before you start", numbered: true, lines: [
            "Whoever creates the Quiz picks the category and how many questions: 5, 10, 15 or 20.",
            "They send the link to their rival, who signs in and taps “Accept the challenge”.",
            "When both tap “Let's go!”, it starts."
          ] },
          { title: "Each question", lines: [
            "You have 15 seconds.",
            "You pick one option; in Math you type the number.",
            "No answer in time counts as a mistake."
          ] },
          { title: "How to win", lines: [
            "One point per right answer: whoever gets more right wins.",
            "On a tie, sudden death: whoever answers right when the other misses wins.",
            "If nobody answers two questions in a row, the Quiz is cancelled.",
            "At the end you can ask for a rematch, with new questions. Whoever created the Quiz can change the category."
          ] }
        ]
      }
    }
  };

  var overlay = null;
  var shown = null; // the game whose rules are on screen
  var opener = null;

  function known(game) {
    return game === "voting" || Object.prototype.hasOwnProperty.call(RULES.es, game);
  }

  function stored() {
    try {
      return root.localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      return null; // a private window may refuse storage: Spanish then
    }
  }

  function lang(game) {
    var module = root.UrbanoI18n;
    var chosen = module && typeof module.getLang === "function" ? module.getLang() : stored();
    if (!WORDS[chosen]) return "es";
    return game === "voting" || RULES[chosen][game] ? chosen : "es";
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function all(selector) {
    return Array.prototype.slice.call(doc.querySelectorAll(selector));
  }

  function textOf(node) {
    return node ? node.textContent.replace(/\s+/g, " ").trim() : "";
  }

  /** Votaciones: the page's own words, in whatever language it is showing. */
  function pageRules(language) {
    return {
      lead: textOf(doc.querySelector(".xp-desc")),
      sections: [
        { title: WORDS[language].vote, numbered: true, lines: all(".lp-step").map(function (step) {
          return textOf(step.querySelector("h3")) + ": " + textOf(step.querySelector("p"));
        }) },
        { title: textOf(doc.getElementById("lp-know")), lines: all(".lp-know li").map(textOf) }
      ]
    };
  }

  function how(game) {
    var language = lang(game);
    if (game === "voting") return WORDS[language].works.replace("{game}", "URBANO Voting");
    return WORDS[language].how.replace("{game}", RULES[language][game].name);
  }

  function name(button) {
    var label = how(button.getAttribute("data-juego-reglas"));
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
  }

  function buttons() {
    return all("[data-juego-reglas]");
  }

  /** Give a button its round "i", its name and its click. icon-btn keeps siteShell's pill size off it. */
  function dress(button) {
    var game = button.getAttribute("data-juego-reglas");
    if (!known(game) || button.getAttribute("data-juego-dressed")) return;
    button.setAttribute("data-juego-dressed", "");
    button.type = "button";
    button.classList.add("juego-info", "icon-btn");
    button.setAttribute("aria-haspopup", "dialog");
    var mark = el("span", "", "i");
    mark.setAttribute("aria-hidden", "true");
    button.textContent = "";
    button.appendChild(mark);
    name(button);
    button.hidden = false;
    button.addEventListener("click", function () {
      open(game, button);
    });
  }

  /**
   * The (i) in the top corner of a card drawn from script. Only on a card that opens with its title, so that it never
   * sits over a score, a clock or a result.
   */
  function corner(card, game) {
    var first = card.firstElementChild;
    if (!first || first.tagName !== "H2" || first.classList.contains("sr-only")) return;
    var button = doc.createElement("button");
    button.setAttribute("data-juego-reglas", game);
    button.setAttribute("data-focus", "reglas"); // the Duel redraws its card: this keeps the keyboard on the (i)
    card.classList.add("juego-corner");
    card.insertBefore(button, first);
    dress(button);
  }

  function render() {
    var language = lang(shown);
    var rules = shown === "voting" ? pageRules(language) : RULES[language][shown];
    doc.getElementById("jr-title").textContent = how(shown);
    var body = doc.getElementById("jr-body");
    body.textContent = "";
    body.appendChild(el("p", "jr-lead", rules.lead));
    rules.sections.forEach(function (section) {
      body.appendChild(el("h3", "", section.title));
      var list = el(section.numbered ? "ol" : "ul");
      section.lines.forEach(function (line) {
        list.appendChild(el("li", "", line));
      });
      body.appendChild(list);
    });
    doc.getElementById("jr-ok").textContent = WORDS[language].ok;
    doc.getElementById("jr-x").setAttribute("aria-label", WORDS[language].close);
  }

  function open(game, from) {
    if (!known(game)) return;
    if (!overlay) build();
    shown = game;
    opener = from || null;
    render();
    overlay.hidden = false;
    overlay.firstChild.scrollTop = 0;
    doc.getElementById("jr-ok").focus({ preventScroll: true });
  }

  function close() {
    if (!shown) return;
    var game = shown;
    shown = null;
    overlay.hidden = true;
    // A page may have redrawn its card, or gone to another one, while the rules were open.
    var back = [opener].concat(buttons()).filter(function (button) {
      return button && doc.contains(button) && !button.closest("[hidden]") && button.getAttribute("data-juego-reglas") === game;
    })[0];
    opener = null;
    if (back) back.focus({ preventScroll: true });
  }

  function build() {
    overlay = el("div", "jr-overlay");
    overlay.id = "juego-reglas";
    overlay.hidden = true;
    var dialog = el("div", "jr-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "jr-title");
    var x = el("button", "jr-x icon-btn", "×");
    x.type = "button";
    x.id = "jr-x";
    x.addEventListener("click", close);
    var title = el("h2");
    title.id = "jr-title";
    var body = el("div");
    body.id = "jr-body";
    var actions = el("div", "jr-actions");
    var ok = el("button", "jr-ok");
    ok.type = "button";
    ok.id = "jr-ok";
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
    buttons().forEach(name);
    if (shown) render();
  }

  function mount() {
    buttons().forEach(dress);
    var module = root.UrbanoI18n;
    // After the page's own words have changed: Votaciones reads them from the page.
    if (module && typeof module.onChange === "function") module.onChange(function () { root.setTimeout(follow, 0); });
  }

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", mount);
  else mount();

  root.UrbanoJuegoReglas = { rules: RULES, open: open, close: close, corner: corner };
})(typeof window !== "undefined" ? window : this);
