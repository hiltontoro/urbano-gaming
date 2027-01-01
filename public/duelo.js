// URBANO Gaming — duel without a host. /duelo creates; /duelo/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.duel.v1:<CODE>" holds the seat token of that room, so reloading or opening the link
// again comes back to the same seat. The token travels only in the X-Duel-Token header, never in the address or the page. It is
// removed as soon as the server says it is no longer good.
//
// Names, questions and options are typed by people: they reach the page only as text (text nodes), never as markup.
//
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish on a page that does not load it. The questions and their
// answers are Spanish whatever is chosen: they are shown as the bank has them.
//
// The clock on screen is the server's: each answer carries serverNow, measured against this device's monotonic timer, so the
// phone's own clock never matters. The server decides everything; this page only shows it.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_PREFIX = "urbano.duel.v1:";
  var TOKEN_HEADER = "x-duel-token";
  var ROOM_CODE = /^[A-Z0-9]{1,12}$/;
  // How many questions a match may have; the first is the default. The server refuses anything else.
  var QUESTION_COUNTS = [5, 10, 15, 20];
  // A question's picture is only a file name of this shape (lib/duel/images.ts): nothing else is ever put in an address.
  var IMAGE_NAME = /^(?=[a-z]*[0-9])[a-z0-9]{8,64}\.(?:svg|png|webp)$/;
  var IMAGE_PATH = "/duel/img/";
  var GRACE_MS = 1000;
  var PLAY_POLL_MS = 1200;
  var IDLE_POLL_MS = 2500;
  var RETRY_MS = 2000;
  var TICK_MS = 200;
  var TIMEOUT_MS = 8000;

  // ------------------------------------------------------------------ words

  // Every line a person reads or hears. A line under "error." answers a code of the server (or one of this page's own).
  var STRINGS = {
    es: {
      "error.INVALID_NAME": "Tu nombre de usuario no se puede usar en este juego. Cambialo en tu perfil.",
      "error.NAME_NOT_ALLOWED": "Tu nombre de usuario no se puede usar en los juegos. Cambialo en tu perfil.",
      "error.NAME_TAKEN": "Ya hay alguien con tu nombre en este Quiz. Si sos vos, seguí desde ese teléfono; si no, cambiá tu nombre de usuario en tu perfil.",
      "error.SIGN_IN_REQUIRED": "Iniciá sesión para jugar.",
      "error.PROFILE_INCOMPLETE": "Terminá de crear tu cuenta para jugar.",
      "error.ROOM_FULL": "Esta sala ya está llena.",
      "error.ROOM_NOT_FOUND": "No existe un Quiz con ese código.",
      "error.ROOM_CLOSED": "Esta sala ya se cerró.",
      "error.INVALID_TOKEN": "Tu lugar en este Quiz ya no es válido.",
      "error.PLAYER_NOT_FOUND": "Tu lugar en este Quiz ya no es válido.",
      "error.CATEGORY_UNAVAILABLE": "Esa categoría ya no está disponible. Elegí otra.",
      "error.INVALID_CATEGORY": "Esa categoría ya no está disponible. Elegí otra.",
      "error.INVALID_QUESTION_COUNT": "Elegí 5, 10, 15 o 20 preguntas.",
      "error.INVALID_ANSWER": "Esa respuesta no es válida. Escribí un número entero.",
      "error.CATEGORY_CHANGED": "La categoría cambió. Mirá la nueva y decidí.",
      "error.ROUND_CLOSED": "Se acabó el tiempo para esa pregunta.",
      "error.REPORT_FAILED": "No se pudo reportar la pregunta.",
      "error.OFFLINE": "Sin conexión. Revisá tu internet e intentalo de nuevo.",
      "error.NO_STORAGE": "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
      "error.UNEXPECTED": "Algo salió mal. Intentalo de nuevo.",
      offlineRetry: "Sin conexión. Reintentando…",
      serverRetry: "El servidor no responde. Reintentando…",
      loading: "Cargando…",
      backHome: "← Volver al inicio",
      quiz: "Quiz",
      // Said only in English: in Spanish there is nothing to warn about.
      questionsNote: "",
      noImage: "Sin imagen",
      imageFailed: "No se pudo cargar la imagen.",
      imageAlt: "Imagen de la pregunta",
      "say.times": " por ",
      "say.over": " entre ",
      "say.minus": " menos ",
      "say.plus": " más ",
      "say.squared": " al cuadrado",
      "say.cubed": " al cubo",
      "problem.empty": "Escribí un número para responder.",
      "problem.decimal": "Solo se aceptan números enteros, sin decimales.",
      "problem.text": "Escribí solo cifras, por ejemplo 84.",
      "problem.big": "Ese número es demasiado grande. Escribí uno más cercano a cero.",
      "problem.small": "Ese número es demasiado pequeño. Escribí uno más cercano a cero.",
      yourAnswer: "Tu respuesta",
      send: "Enviar",
      sendRest: " respuesta",
      answers: "Respuestas",
      correctAnswer: "Respuesta correcta",
      you: "Vos",
      youSilent: "no respondiste",
      silent: "no respondió",
      markSilent: " (sin respuesta)",
      markRight: " (correcta)",
      markWrong: " (incorrecta)",
      options: "Opciones",
      spokenCorrect: " (respuesta correcta)",
      spokenWrong: " (tu respuesta, incorrecta)",
      spokenSelected: " (tu respuesta)",
      reportLabel: "Reportar la pregunta: {prompt}",
      reportedLabel: "Pregunta reportada: {prompt}",
      reported: "Reportada ✓",
      sending: "Enviando…",
      report: "Reportar",
      reportQuestion: "Reportar pregunta",
      createAnother: "Crear otro Quiz",
      noSuchCode: "Código inexistente",
      unavailable: "Quiz no disponible",
      roomFull: "Sala llena",
      fullPlayers: "Este Quiz ya tiene dos jugadores.",
      fullYou: "Si eras vos, abrí el enlace en el mismo teléfono y navegador donde entraste.",
      category: "Categoría",
      chooseCategory: "Elegí categoría",
      noQuestions: "Todavía no hay preguntas disponibles. Volvé más tarde.",
      create: "Crear Quiz",
      howMany: "Cuántas preguntas",
      questionCount: "{count} preguntas",
      secondsEach: "15 s cada una",
      challenged: "{name} te retó a un Quiz",
      accept: "Aceptar el reto",
      waitingRival: "Esperando rival…",
      rivalFallback: "tu rival",
      created: "Quiz creado · {category}",
      shareText: "Te reto a un Quiz en URBANO Gaming: ",
      whatsapp: "Enviar por WhatsApp",
      copyLink: "Copiar enlace",
      copied: "Enlace copiado.",
      copyFailed: "No se pudo copiar. Mantené presionado el enlace para copiarlo.",
      startsWhen: "Empieza cuando tu amigo entre y los dos confirmen.",
      leaveNote: "Si tu rival no vuelve, podés salir: esta partida no cuenta.",
      leaveGame: "Salir de la partida",
      alreadyConfirmed: "{name} ya confirmó ✓",
      ruleMost: "Gana quien más acierte de las {count}.",
      ruleTie: "Si empatan, muerte súbita.",
      ruleSilent: "Sin respuesta a tiempo cuenta como error.",
      ruleApp: "La app corrige y marca los puntos.",
      waitingFor: "Esperando a {name}…",
      go: "¡Vamos!",
      starting: "La primera pregunta está por empezar…",
      tiedScore: "Empate {home} – {away} · Muerte súbita",
      tiedRule: "Gana quien acierte cuando el otro falle.",
      questionOf: "Pregunta {number} de {total}",
      extraQuestion: "Pregunta extra {number}",
      answerSentWaiting: "Respuesta enviada. Esperando a {name}…",
      sendingAnswer: "Enviando tu respuesta…",
      timeLeft: "Tiempo restante",
      timeUp: "Se acabó el tiempo.",
      tooLate: "No respondiste a tiempo",
      gotIt: "¡Acertaste! +1",
      missed: "Fallaste",
      resultOf: "{question}: resultado",
      picked: "{name} eligió «{answer}»",
      didNotAnswer: "{name} no respondió",
      nextIn: "Siguiente pregunta en ",
      voided: "Quiz anulado: sin resultado.",
      voidedSilent: " Nadie respondió dos preguntas seguidas.",
      youWon: "¡Ganaste {mine} – {theirs}!",
      theyWon: "Ganó {name} {theirs} – {mine}",
      gotRight: "acertó",
      gotWrong: "falló",
      extra: "Extra: ",
      result: "Resultado",
      series: "Serie: {home} {homeWins} · {away} {awayWins}",
      wantsRematch: "{name} quiere la revancha.",
      wantsRematchIn: "{name} quiere la revancha en «{category}».",
      rematchAsked: "Revancha pedida. Esperando a {name}…",
      rematchAskedIn: "Revancha pedida en «{category}». Esperando a {name}…",
      acceptRematchIn: "Aceptar revancha en «{category}»",
      rematchNew: "Revancha con preguntas nuevas",
      changeCategory: "Cambiar categoría",
      loadingCategories: "Cargando categorías…",
      askThatCategory: "Pedir revancha en esa categoría",
      cancel: "Cancelar",
      spokenCreated: "Quiz creado. Compartí el enlace con tu amigo.",
      spokenConfirm: "Los dos están en la sala. Confirmá para empezar.",
      spokenStarting: "El Quiz está por empezar.",
      spokenCalculate: "Calculá: ",
      spokenRight: "Acertaste. ",
      spokenMissed: "No acertaste. ",
      spokenAnswerWas: "La respuesta era {answer}.",
      spokenSent: "Respuesta enviada. Esperando a {name}.",
    },
    en: {
      "error.INVALID_NAME": "Your username can't be used in this game. Change it in your profile.",
      "error.NAME_NOT_ALLOWED": "Your username can't be used in games. Change it in your profile.",
      "error.NAME_TAKEN": "Someone with your name is already in this Quiz. If that's you, carry on from that phone; if not, change your username in your profile.",
      "error.SIGN_IN_REQUIRED": "Sign in to play.",
      "error.PROFILE_INCOMPLETE": "Finish creating your account to play.",
      "error.ROOM_FULL": "This room is already full.",
      "error.ROOM_NOT_FOUND": "There's no Quiz with that code.",
      "error.ROOM_CLOSED": "This room has already closed.",
      "error.INVALID_TOKEN": "Your seat in this Quiz is no longer valid.",
      "error.PLAYER_NOT_FOUND": "Your seat in this Quiz is no longer valid.",
      "error.CATEGORY_UNAVAILABLE": "That category isn't available anymore. Choose another one.",
      "error.INVALID_CATEGORY": "That category isn't available anymore. Choose another one.",
      "error.INVALID_QUESTION_COUNT": "Choose 5, 10, 15 or 20 questions.",
      "error.INVALID_ANSWER": "That answer isn't valid. Type a whole number.",
      "error.CATEGORY_CHANGED": "The category changed. Look at the new one and decide.",
      "error.ROUND_CLOSED": "Time ran out for that question.",
      "error.REPORT_FAILED": "The question couldn't be reported.",
      "error.OFFLINE": "No connection. Check your internet and try again.",
      "error.NO_STORAGE": "This browser can't save your seat. Don't close this tab.",
      "error.UNEXPECTED": "Something went wrong. Try again.",
      offlineRetry: "No connection. Retrying…",
      serverRetry: "The server isn't responding. Retrying…",
      loading: "Loading…",
      backHome: "← Back to home",
      quiz: "Quiz",
      questionsNote: "Questions are in Spanish for now.",
      noImage: "No picture",
      imageFailed: "The picture couldn't be loaded.",
      imageAlt: "Picture for the question",
      "say.times": " times ",
      "say.over": " divided by ",
      "say.minus": " minus ",
      "say.plus": " plus ",
      "say.squared": " squared",
      "say.cubed": " cubed",
      "problem.empty": "Type a number to answer.",
      "problem.decimal": "Only whole numbers, without decimals.",
      "problem.text": "Type digits only, for example 84.",
      "problem.big": "That number is too big. Type one closer to zero.",
      "problem.small": "That number is too small. Type one closer to zero.",
      yourAnswer: "Your answer",
      send: "Send",
      sendRest: " answer",
      answers: "Answers",
      correctAnswer: "Right answer",
      you: "You",
      youSilent: "you didn't answer",
      silent: "didn't answer",
      markSilent: " (no answer)",
      markRight: " (right)",
      markWrong: " (wrong)",
      options: "Options",
      spokenCorrect: " (right answer)",
      spokenWrong: " (your answer, wrong)",
      spokenSelected: " (your answer)",
      reportLabel: "Report the question: {prompt}",
      reportedLabel: "Question reported: {prompt}",
      reported: "Reported ✓",
      sending: "Sending…",
      report: "Report",
      reportQuestion: "Report question",
      createAnother: "Create another Quiz",
      noSuchCode: "No such code",
      unavailable: "Quiz not available",
      roomFull: "Room full",
      fullPlayers: "This Quiz already has two players.",
      fullYou: "If that was you, open the link on the same phone and browser you joined with.",
      category: "Category",
      chooseCategory: "Choose a category",
      noQuestions: "There are no questions available yet. Come back later.",
      create: "Create Quiz",
      howMany: "How many questions",
      questionCount: "{count} questions",
      secondsEach: "15 s each",
      challenged: "{name} challenged you to a Quiz",
      accept: "Accept the challenge",
      waitingRival: "Waiting for a rival…",
      rivalFallback: "your rival",
      created: "Quiz created · {category}",
      shareText: "I challenge you to a Quiz on URBANO Gaming: ",
      whatsapp: "Send by WhatsApp",
      copyLink: "Copy link",
      copied: "Link copied.",
      copyFailed: "Couldn't copy. Press and hold the link to copy it.",
      startsWhen: "It starts when your friend joins and you both confirm.",
      leaveNote: "If your rival doesn't come back, you can leave: this game doesn't count.",
      leaveGame: "Leave the game",
      alreadyConfirmed: "{name} has confirmed ✓",
      ruleMost: "Whoever gets more of the {count} right wins.",
      ruleTie: "On a tie, sudden death.",
      ruleSilent: "No answer in time counts as a mistake.",
      ruleApp: "The app checks the answers and keeps score.",
      waitingFor: "Waiting for {name}…",
      go: "Let's go!",
      starting: "The first question is about to start…",
      tiedScore: "Tied {home} – {away} · Sudden death",
      tiedRule: "Whoever answers right when the other misses wins.",
      questionOf: "Question {number} of {total}",
      extraQuestion: "Extra question {number}",
      answerSentWaiting: "Answer sent. Waiting for {name}…",
      sendingAnswer: "Sending your answer…",
      timeLeft: "Time left",
      timeUp: "Time's up.",
      tooLate: "You didn't answer in time",
      gotIt: "Right! +1",
      missed: "Wrong",
      resultOf: "{question}: result",
      picked: "{name} picked “{answer}”",
      didNotAnswer: "{name} didn't answer",
      nextIn: "Next question in ",
      voided: "Quiz cancelled: no result.",
      voidedSilent: " Nobody answered two questions in a row.",
      youWon: "You won {mine} – {theirs}!",
      theyWon: "{name} won {theirs} – {mine}",
      gotRight: "got it right",
      gotWrong: "got it wrong",
      extra: "Extra: ",
      result: "Result",
      series: "Series: {home} {homeWins} · {away} {awayWins}",
      wantsRematch: "{name} wants a rematch.",
      wantsRematchIn: "{name} wants a rematch in “{category}”.",
      rematchAsked: "Rematch requested. Waiting for {name}…",
      rematchAskedIn: "Rematch requested in “{category}”. Waiting for {name}…",
      acceptRematchIn: "Accept the rematch in “{category}”",
      rematchNew: "Rematch with new questions",
      changeCategory: "Change category",
      loadingCategories: "Loading categories…",
      askThatCategory: "Ask for a rematch in that category",
      cancel: "Cancel",
      spokenCreated: "Quiz created. Share the link with your friend.",
      spokenConfirm: "You're both in the room. Confirm to start.",
      spokenStarting: "The Quiz is about to start.",
      spokenCalculate: "Work out: ",
      spokenRight: "You got it right. ",
      spokenMissed: "You didn't get it. ",
      spokenAnswerWas: "The answer was {answer}.",
      spokenSent: "Answer sent. Waiting for {name}.",
    },
  };

  // The categories' names are part of the screen, so they are translated by their key. The server sends the Spanish name with it; a
  // key missing here keeps that one.
  var CATEGORY_NAMES_EN = {
    sorprendeme: "Surprise me",
    matematicas: "Math",
    refranes: "Finish the saying",
    cultura_general: "General knowledge",
    honduras: "Honduras",
    futbol: "Soccer",
    otros_deportes: "Other sports",
    historia: "History",
    geografia: "Geography",
    banderas: "Flags",
    ciencia: "Science",
    animales: "Animals",
    cine_tv: "Movies and TV",
    musica: "Music",
    videojuegos: "Video games",
    comida: "Food",
    tecnologia: "Technology",
  };

  function i18n() {
    return typeof UrbanoI18n === "undefined" ? null : UrbanoI18n;
  }
  function lang() {
    var module = i18n();
    return module && module.getLang() === "en" ? "en" : "es";
  }
  /** A line in the chosen language. What goes into it (a username, an answer) is put in as it is, never read as part of it. */
  function t(key, vars) {
    return STRINGS[lang()][key].replace(/\{(\w+)\}/g, function (whole, name) {
      return vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole;
    });
  }
  function errorKey(code) {
    return Object.prototype.hasOwnProperty.call(STRINGS.es, "error." + code) ? "error." + code : "error.UNEXPECTED";
  }
  function categoryName(category) {
    return lang() === "en" && Object.prototype.hasOwnProperty.call(CATEGORY_NAMES_EN, category.key) ? CATEGORY_NAMES_EN[category.key] : category.label;
  }
  /** Before a game starts, in English: the bank's questions stay in Spanish. Arithmetic has no words to say it of. */
  function questionsNote(categoryKey) {
    var note = t("questionsNote");
    return note && categoryKey !== "matematicas" ? el("p", { class: "hint questions-note" }, note) : null;
  }

  // The seat or the room is gone: say so and offer to start another duel.
  var TERMINAL = { INVALID_TOKEN: true, ROOM_CLOSED: true, ROOM_NOT_FOUND: true, PLAYER_NOT_FOUND: true };
  // The game moved on while the command travelled: reading the room again explains it better than a message.
  var QUIET = { STALE_MATCH: true, MATCH_IN_PROGRESS: true, NOT_READY: true, ALREADY_ANSWERED: true, ROUND_NOT_OPEN: true };

  var app = {
    code: null,
    token: null,
    view: null,
    offset: 0, // server time minus this device's monotonic timer
    gone: false,
    reading: false,
    readAgain: false,
    busy: null, // the command on its way, so it is not sent twice
    unsure: null, // when an answer to a command was lost: it may have been taken, so leaving is not offered until a later read
    picked: null, // {roundId, value}: the option tapped (or the number sent), until the server shows it
    draft: null, // {roundId, text}: what is typed for a number, kept when the screen is rebuilt
    numberError: null, // {roundId, text}: why the number typed was not sent
    reported: {}, // roundId -> "sending" | "done"
    picker: null, // choosing another category for a rematch
    categories: [],
    category: null,
    questionCount: QUESTION_COUNTS[0],
    signature: null,
    screen: null,
    expiredShown: false,
    waitRead: 0,
    pollTimer: null,
    bannerTimer: null,
    bannerCode: null, // what the banner is saying, to say it again in another language
    retrying: null,
    redraw: null, // writes the screen again while there is no room on it (create, invite, a message)
    codeForm: null, // the «I have a code» form of the create screen: kept, so what was typed stays
    focusCreate: false,
  };
  var memory = {}; // the token, for a browser that refuses to store it

  var main = doc.getElementById("screen");

  // ------------------------------------------------------------------ small tools

  /** Builds an element. Strings among the children become text nodes: nothing here is ever parsed as HTML. */
  function el(tag, props) {
    var node = doc.createElement(tag);
    for (var key in props || {}) {
      var value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "on") for (var event in value) node.addEventListener(event, value[event]);
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (one) {
        append(node, one);
      });
    } else if (typeof child === "object") node.appendChild(child);
    else node.appendChild(doc.createTextNode(String(child)));
  }

  function monotonic() {
    return root.performance && root.performance.now ? root.performance.now() : Date.now();
  }
  function serverTime() {
    return monotonic() + app.offset;
  }

  function savedToken(code) {
    try {
      return root.localStorage.getItem(STORE_PREFIX + code) || memory[code] || null;
    } catch (e) {
      return memory[code] || null;
    }
  }
  function saveToken(code, token) {
    memory[code] = token;
    try {
      root.localStorage.setItem(STORE_PREFIX + code, token);
      return true;
    } catch (e) {
      return false;
    }
  }
  function forgetToken(code) {
    delete memory[code];
    try {
      root.localStorage.removeItem(STORE_PREFIX + code);
    } catch (e) {
      // nothing was stored
    }
  }

  /** Resolves to {status, body}; status 0 means the server was not reached. */
  function api(method, path, body, account) {
    var headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (account) headers.Authorization = "Bearer " + account;
    if (app.token) headers[TOKEN_HEADER] = app.token;
    var abort = typeof root.AbortController === "function" ? new root.AbortController() : null;
    var timer = abort
      ? root.setTimeout(function () {
          abort.abort();
        }, TIMEOUT_MS)
      : null;
    return root
      .fetch(path, {
        method: method,
        headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        signal: abort ? abort.signal : undefined,
      })
      .then(function (response) {
        return response.json().then(
          function (json) {
            return { status: response.status, body: json || {} };
          },
          function () {
            return { status: response.status, body: {} };
          }
        );
      })
      .catch(function () {
        return { status: 0, body: {} };
      })
      .then(function (result) {
        if (timer) root.clearTimeout(timer);
        return result;
      });
  }

  function errorOf(result) {
    return result.status === 0 ? "OFFLINE" : result.body.error || "UNEXPECTED";
  }

  function notify(code) {
    var banner = doc.getElementById("status-banner");
    app.bannerCode = code;
    paintBanner();
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
    }, 5000);
  }
  function paintBanner() {
    if (app.bannerCode) doc.getElementById("status-banner").textContent = t(errorKey(app.bannerCode));
  }

  /** A standing line while reads keep failing; they are retried by themselves. */
  function setRetrying(code) {
    app.retrying = code;
    paintRetrying();
  }
  function paintRetrying() {
    var line = doc.getElementById("offline");
    line.textContent = !app.retrying ? "" : t(app.retrying === "OFFLINE" ? "offlineRetry" : "serverRetry");
    line.hidden = !app.retrying;
  }

  function announce(text) {
    doc.getElementById("announce").textContent = text;
  }

  // ------------------------------------------------------------------ shared pieces

  function title(text) {
    var mark = el("img", { class: "duel-mark", src: "/duel-mark.svg", alt: "" });
    return el("h2", { tabindex: "-1", "data-heading": true, "data-focus": "heading" }, mark, " ", text);
  }
  function hiddenTitle(text) {
    return el("h2", { class: "sr-only", tabindex: "-1", "data-heading": true, "data-focus": "heading" }, text);
  }
  function card(extra) {
    var section = el("section", { class: "card" + (extra ? " " + extra : "") });
    for (var i = 1; i < arguments.length; i++) append(section, arguments[i]);
    return section;
  }
  /** A small line of facts. `caps` is for a fixed label on the left: never for a person's name. */
  function meta(left, right, caps) {
    return el("div", { class: "meta" }, el("span", { class: caps ? "caps" : false }, left), right ? el("span", {}, right) : null);
  }
  function hint() {
    var p = el("p", { class: "hint" });
    for (var i = 0; i < arguments.length; i++) append(p, arguments[i]);
    return p;
  }
  function button(text, kind, onClick, extra) {
    var props = { type: "button", class: kind + " wide", on: { click: onClick } };
    for (var key in extra || {}) props[key] = extra[key];
    return el("button", props, text);
  }

  /** Home on the left in red, visitor on the right in blue. */
  function arena(options) {
    function side(which) {
      var name = which === "HOME" ? options.home : options.away;
      var ghost = which === "AWAY" && options.waiting;
      return el(
        "div",
        {
          class: "duel-side " + (which === "HOME" ? "duel-home" : "duel-away") + (ghost ? " ghost" : ""),
          "data-you": options.you === which,
          "data-won": options.winner === which,
        },
        el("span", { class: "name" }, name),
        options.score ? el("span", { class: "pts" }, options.score[which]) : null
      );
    }
    return el("div", { class: "duel-arena" }, side("HOME"), el("span", { class: "duel-vs" }, "vs"), side("AWAY"));
  }

  function player(view, side) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].side === side) return view.players[i];
    return null;
  }
  function rivalSide(view) {
    return view.you === "HOME" ? "AWAY" : "HOME";
  }
  function rivalName(view) {
    var rival = player(view, rivalSide(view));
    return rival ? rival.displayName : t("rivalFallback");
  }
  function roomArena(view, extra) {
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    var options = { home: home ? home.displayName : "", away: away ? away.displayName : t("waitingRival"), waiting: !away, you: view.you };
    for (var key in extra || {}) options[key] = extra[key];
    return arena(options);
  }

  function questionLabel(view, round) {
    return round.phase === "SUDDEN_DEATH" ? t("extraQuestion", { number: round.number - view.questionCount }) : t("questionOf", { number: round.number, total: view.questionCount });
  }
  function answerText(round, value) {
    return round.options ? String(round.options[value]) : String(value);
  }

  // ------------------------------------------------------------------ pictures

  /**
   * The picture of a question on a light plate, so that a dark flag is seen, or null for a question without one. What it says of
   * itself is the same for every picture: the words never hint at the answer. One that does not load leaves a notice in its
   * place and the question can still be answered; the next time the screen is built it is asked for again.
   */
  function picture(round, small) {
    if (!round.image) return null;
    var plate = el("div", { class: small ? "q-thumb" : "q-image" });
    function failed() {
      plate.textContent = "";
      plate.className += " is-missing";
      append(plate, small ? el("span", {}, t("noImage")) : el("p", { role: "status" }, t("imageFailed")));
    }
    if (IMAGE_NAME.test(round.image)) {
      // The listener goes on before the address, so no failure can slip past it.
      append(plate, el("img", { on: { error: failed }, alt: t("imageAlt"), src: IMAGE_PATH + round.image }));
    } else failed();
    return plate;
  }

  // ------------------------------------------------------------------ arithmetic rounds

  var SPOKEN_SYMBOLS = [
    [/ × /g, "say.times"],
    [/ ÷ /g, "say.over"],
    [/ − /g, "say.minus"],
    [/ \+ /g, "say.plus"],
    [/²/g, "say.squared"],
    [/³/g, "say.cubed"],
  ];
  /** The operation as it should be read aloud: a screen reader does not say "×" or "÷" the same way everywhere. */
  function spokenOperation(prompt) {
    var text = String(prompt);
    SPOKEN_SYMBOLS.forEach(function (pair) {
      text = text.replace(pair[0], t(pair[1]));
    });
    return text;
  }
  /** The operation on screen, large; screen readers get the spoken form instead. */
  function operationBlock(round) {
    return el(
      "div",
      { class: "prompt-text prompt-math", id: "duel-prompt" },
      el("span", { "data-prompt": true, "aria-hidden": "true" }, round.prompt),
      el("span", { class: "sr-only" }, spokenOperation(round.prompt))
    );
  }

  // The limits of a 32-bit whole number, as text: a number that long is judged by its digits, never rounded first.
  var LIMIT_POSITIVE = "2147483647";
  var LIMIT_NEGATIVE = "2147483648";

  /** What was typed as a whole number of 32 bits, or why it is not one. Nothing is sent until it is. */
  function readNumber(text) {
    var typed = String(text).replace(/\u2212/g, "-").trim();
    if (typed === "") return { problem: "empty" };
    if (/^-?(\d+[.,]\d*|[.,]\d+)$/.test(typed)) return { problem: "decimal" };
    var found = /^(-?)(\d+)$/.exec(typed);
    if (!found) return { problem: "text" };
    var negative = found[1] === "-";
    var digits = found[2].replace(/^0+(?=\d)/, "");
    var limit = negative ? LIMIT_NEGATIVE : LIMIT_POSITIVE;
    if (digits.length > limit.length || (digits.length === limit.length && digits > limit)) return { problem: negative ? "small" : "big" };
    var value = parseInt(found[1] + digits, 10);
    return { value: value === 0 ? 0 : value };
  }

  function submitNumber(round, input, errorLine) {
    var read = readNumber(input.value);
    if (read.problem) {
      app.numberError = { roundId: round.id, problem: read.problem };
      errorLine.textContent = t("problem." + read.problem);
      errorLine.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    app.numberError = null;
    answer(round.id, read.value);
  }

  /** The field a number is typed in. Its text survives the screen being rebuilt (the clock, a poll) because it lives in app.draft. */
  function numberForm(round, over) {
    var draft = app.draft && app.draft.roundId === round.id ? app.draft : null;
    var problem = app.numberError && app.numberError.roundId === round.id ? t("problem." + app.numberError.problem) : "";
    var input = el("input", {
      id: "duel-number",
      class: "number-input",
      type: "text",
      inputmode: "numeric",
      enterkeyhint: "send",
      autocomplete: "off",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false",
      maxlength: "30",
      "aria-describedby": "duel-prompt duel-number-error",
      "aria-invalid": problem ? "true" : false,
      "data-focus": "number",
      disabled: over,
      value: draft ? draft.text : "",
    });
    var errorLine = el("p", { id: "duel-number-error", class: "form-error", role: "alert", hidden: !problem }, problem);
    input.addEventListener("input", function () {
      app.draft = { roundId: round.id, text: input.value };
      if (app.numberError) {
        app.numberError = null;
        errorLine.textContent = "";
        errorLine.hidden = true;
        input.removeAttribute("aria-invalid");
      }
    });
    return el(
      "form",
      {
        class: "number-form",
        novalidate: true,
        on: {
          submit: function (event) {
            event.preventDefault();
            if (!over) submitNumber(round, input, errorLine);
          },
        },
      },
      el("label", { for: "duel-number" }, t("yourAnswer")),
      el(
        "div",
        { class: "number-entry" },
        input,
        el("button", { type: "submit", class: "btn-primary", disabled: over }, t("send"), el("span", { class: "sr-only" }, t("sendRest")))
      ),
      errorLine
    );
  }

  /** The number already sent: it stays on screen where the field was. */
  function sentNumber(value) {
    return el(
      "div",
      { class: "number-sent" },
      el("span", { class: "caps" }, t("yourAnswer")),
      " ",
      el("strong", { class: "number-value" }, String(value))
    );
  }

  /** The reveal of an arithmetic round: the right number and what each one wrote, with a mark that is not only color. */
  function numberBoard(view, round, mine, theirs) {
    function row(label, text, tone, spokenMark) {
      return el(
        "li",
        { class: "number-row " + tone },
        el("span", { class: "label" }, label),
        " ",
        el("strong", { class: "number-value" }, text, spokenMark ? el("span", { class: "sr-only" }, spokenMark) : null)
      );
    }
    function wrote(given, silent) {
      return given ? String(given.value) : silent;
    }
    function toneOf(given) {
      return !given ? "is-silent" : given.correct ? "is-correct" : "is-wrong-selected";
    }
    function markOf(given) {
      return t(!given ? "markSilent" : given.correct ? "markRight" : "markWrong");
    }
    return el(
      "ul",
      { class: "number-board", "aria-label": t("answers") },
      row(t("correctAnswer"), String(round.correctAnswer), "is-correct", ""),
      row(t("you"), wrote(mine, t("youSilent")), toneOf(mine), markOf(mine)),
      row(rivalName(view), wrote(theirs, t("silent")), toneOf(theirs), markOf(theirs))
    );
  }

  /** `marks[i]` says what option i is: "selected", "correct" or "wrong". */
  function optionList(options, marks, onPick) {
    return el(
      "div",
      { class: "option-btn-list", role: "group", "aria-label": t("options") },
      options.map(function (text, index) {
        var mark = marks[index];
        var spoken = mark === "correct" ? t("spokenCorrect") : mark === "wrong" ? t("spokenWrong") : mark === "selected" ? t("spokenSelected") : "";
        return el(
          "button",
          {
            type: "button",
            class: "option-btn tile" + (mark === "selected" ? " selected" : mark === "correct" ? " is-correct" : mark === "wrong" ? " is-wrong-selected" : ""),
            disabled: !onPick,
            "aria-pressed": mark === "selected" ? "true" : false,
            "data-focus": "option-" + index,
            on: onPick
              ? {
                  click: function () {
                    onPick(index);
                  },
                }
              : null,
          },
          el("span", { class: "option-index-badge", "aria-hidden": "true" }, index + 1),
          el("span", {}, text, spoken ? el("span", { class: "sr-only" }, spoken) : null)
        );
      })
    );
  }

  function reportButton(round, label) {
    var state = app.reported[round.id];
    return el(
      "button",
      {
        type: "button",
        class: "report-btn tile",
        disabled: !!state,
        "data-focus": "report-" + round.id,
        "data-report": round.id,
        "aria-label": t(state === "done" ? "reportedLabel" : "reportLabel", { prompt: round.prompt }),
        on: {
          click: function () {
            report(round.id);
          },
        },
      },
      state === "done" ? t("reported") : state ? t("sending") : label
    );
  }

  /** `bare` leaves out the way back to the Home: while a game is being played, and while it is not known yet what comes. */
  function show(section, bare) {
    main.textContent = "";
    if (!bare) main.appendChild(el("a", { class: "duel-back", href: "/", "data-focus": "home" }, t("backHome")));
    main.appendChild(section);
    // How the duel is played (juegosReglas.js): on the cards that open with their title.
    if (root.UrbanoJuegoReglas) root.UrbanoJuegoReglas.corner(section, "duelo");
  }

  // ------------------------------------------------------------------ before there is a seat

  /** A screen that only says something. It is kept as keys, so that a change of language writes it again. */
  function renderMessage(headingKey, lineKeys, withCreate) {
    app.redraw = function () {
      var heading = t(headingKey);
      var lines = lineKeys.map(function (key) {
        return t(key);
      });
      show(
        card(
          "",
          title(heading),
          lines.map(function (line) {
            return el("p", { class: "waiting" }, line);
          }),
          withCreate ? el("a", { class: "btn-primary wide", href: "/duelo" }, t("createAnother")) : null
        )
      );
      return heading + ". " + lines.join(" ");
    };
    announce(app.redraw());
  }

  /** The seat or the room is gone for good. */
  function leave(code) {
    app.gone = true;
    app.view = null;
    root.clearTimeout(app.pollTimer);
    if (app.code) forgetToken(app.code);
    app.token = null;
    setRetrying(null);
    renderMessage(code === "ROOM_NOT_FOUND" ? "noSuchCode" : "unavailable", [errorKey(code)], true);
  }

  function renderFull() {
    app.gone = true;
    renderMessage("roomFull", ["fullPlayers", "fullYou"], true);
  }

  function loadCategories(done) {
    api("GET", "/api/duel/categories").then(function (result) {
      if (result.status === 200 && Array.isArray(result.body.categories)) {
        setRetrying(null);
        done(result.body.categories);
        return;
      }
      setRetrying(errorOf(result));
      root.setTimeout(function () {
        loadCategories(done);
      }, RETRY_MS);
    });
  }

  /**
   * One choice out of several, as an ARIA radio group: a single stop for the Tab key, arrows (and Home, End) move and choose.
   * `options` are {key, text}; `name` starts each control's data-focus, so a rebuilt screen keeps the keyboard where it was.
   */
  function choiceGroup(name, label, kind, options, chosen, onChoose) {
    var current = 0;
    for (var i = 0; i < options.length; i++) if (options[i].key === chosen) current = i;
    var radios = options.map(function (option, index) {
      return el(
        "button",
        {
          type: "button",
          role: "radio",
          class: "btn-ghost tile",
          "aria-checked": option.key === chosen ? "true" : "false",
          tabindex: index === current ? "0" : "-1",
          "data-key": option.key,
          "data-focus": name + "-" + option.key,
          on: {
            click: function () {
              choose(index);
            },
          },
        },
        option.text
      );
    });
    function choose(index) {
      radios.forEach(function (radio, i) {
        radio.setAttribute("aria-checked", i === index ? "true" : "false");
        radio.setAttribute("tabindex", i === index ? "0" : "-1");
      });
      onChoose(options[index].key);
    }
    var group = el("div", { class: kind, role: "radiogroup", "aria-label": label }, radios);
    group.addEventListener("keydown", function (event) {
      var at = radios.indexOf(event.target);
      if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
      var steps = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      var next = steps[event.key] ? (at + steps[event.key] + radios.length) % radios.length : event.key === "Home" ? 0 : event.key === "End" ? radios.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      choose(next);
      radios[next].focus();
      // Clear of the button that stays at the foot of the screen (see .cats button in duelo.css).
      if (radios[next].scrollIntoView) radios[next].scrollIntoView({ block: "nearest" });
    });
    return group;
  }

  function categoryGrid(categories, chosen, onChoose) {
    var options = categories.map(function (category) {
      return { key: category.key, text: categoryName(category) };
    });
    return choiceGroup("category", t("category"), "cats", options, chosen, onChoose);
  }

  function startCreate() {
    loadCategories(function (categories) {
      app.categories = categories;
      var stillThere = categories.some(function (c) {
        return c.key === app.category;
      });
      if (!stillThere) app.category = categories.length ? categories[0].key : null;
      renderCreate();
    });
  }

  function renderCreate() {
    if (!app.categories.length) {
      renderMessage("quiz", ["noQuestions"], false);
      return;
    }
    app.redraw = renderCreate;
    var submit = el("button", { type: "submit", class: "btn-primary wide" }, t("create"));
    var foot = el("div", { class: "foot" }, submit);
    var form = el(
      "form",
      { novalidate: true, "data-form": "create" },
      root.PlayGate.block(foot),
      meta(t("howMany"), t("secondsEach"), true),
      choiceGroup(
        "count",
        t("howMany"),
        "counts",
        QUESTION_COUNTS.map(function (count) {
          return { key: String(count), text: String(count) };
        }),
        String(app.questionCount),
        function (key) {
          app.questionCount = Number(key);
        }
      ),
      meta(t("chooseCategory"), null, true),
      categoryGrid(app.categories, app.category, function (key) {
        app.category = key;
      }),
      // Stays in sight however long the list of categories is.
      foot
    );
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      create(submit);
    });
    app.codeForm = app.codeForm || root.RoomShare.codeEntry();
    show(card("", title(t("quiz")), questionsNote(null), root.OtroJuego ? root.OtroJuego.intro("quiz") : null, app.codeForm, form));
    app.screen = "before"; // so the next screen takes the focus
    if (app.focusCreate) {
      app.focusCreate = false;
      main.querySelector("[data-heading]").focus();
    }
  }

  /** Creating and joining carry the account: the server takes the player's name from it. */
  function asPlayer(path, body) {
    return root.PlayGate.token()
      .then(function (account) {
        return api("POST", path, body, account);
      })
      .then(function (result) {
        if (result.status === 401 || result.status === 403) root.PlayGate.refresh();
        return result;
      });
  }

  function create(submit) {
    if (app.busy) return;
    if (!root.PlayGate.signedIn()) return root.PlayGate.open();
    app.busy = "create";
    submit.disabled = true;
    var sentAt = monotonic();
    asPlayer("/api/duel/rooms", { category: app.category, questionCount: app.questionCount }).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) {
        if (root.OtroJuego) root.OtroJuego.created("quiz", result.body.state.code);
        return enter(result.body, sentAt);
      }
      var code = errorOf(result);
      notify(code);
      if (code === "CATEGORY_UNAVAILABLE") startCreate();
    });
  }

  /** A seat was just given: keep its token and put the room's own address in the bar. */
  function enter(body, sentAt) {
    app.code = body.state.code;
    app.token = body.token;
    if (!saveToken(app.code, app.token)) notify("NO_STORAGE");
    root.history.replaceState(null, "", "/duelo/" + encodeURIComponent(app.code));
    apply(body.state, sentAt);
    schedulePoll();
  }

  function startChallenge() {
    api("GET", "/api/duel/rooms/" + encodeURIComponent(app.code)).then(function (result) {
      if (result.status === 200) {
        setRetrying(null);
        if (result.body.open) renderChallenge(result.body);
        else renderFull();
        return;
      }
      var code = errorOf(result);
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      setRetrying(code);
      root.setTimeout(startChallenge, RETRY_MS);
    });
  }

  function renderChallenge(preview) {
    var submit = el("button", { type: "submit", class: "btn-primary wide" });
    var form = el("form", { novalidate: true, "data-form": "join" }, root.PlayGate.block(submit), submit);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      join(submit);
    });
    // The form is built once: its account line, and an accept that otroJuego.js may be about to press, outlive a change of language.
    app.redraw = function () {
      submit.textContent = t("accept");
      show(
        card(
          "",
          title(t("challenged", { name: preview.challenger })),
          arena({ home: preview.challenger, away: t("you") }),
          el("div", { class: "prompt-text" }, categoryName(preview.category)),
          questionsNote(preview.category.key),
          meta(t("questionCount", { count: preview.questionCount }), t("secondsEach")),
          form
        )
      );
    };
    app.redraw();
    app.screen = "before";
    if (root.OtroJuego) root.OtroJuego.join(app.code, form);
  }

  function join(submit) {
    if (app.busy) return;
    if (!root.PlayGate.signedIn()) return root.PlayGate.open();
    app.busy = "join";
    submit.disabled = true;
    var sentAt = monotonic();
    asPlayer("/api/duel/rooms/" + encodeURIComponent(app.code) + "/join", {}).then(function (result) {
      app.busy = null;
      submit.disabled = false;
      if (result.status === 201 && result.body.token) return enter(result.body, sentAt);
      var code = errorOf(result);
      if (code === "ROOM_FULL") {
        // Another tab of this browser may have taken the seat.
        if (savedToken(app.code)) return resume();
        return renderFull();
      }
      if (code === "ROOM_NOT_FOUND" || code === "ROOM_CLOSED") return leave(code);
      notify(code);
    });
  }

  // ------------------------------------------------------------------ the room

  function screenOf(view) {
    if (view.status === "WAITING_OPPONENT") return "waiting";
    if (view.status === "CONFIRMING") return "confirm";
    if (view.status === "FINISHED") return "result";
    var round = view.match.round;
    if (round.state === "OPEN") return "question";
    return view.match.resolved.length ? "reveal" : "countdown";
  }

  function screenKey(view) {
    var match = view.match;
    return [screenOf(view), match ? match.number : 0, match && match.round ? match.round.number : 0].join(":");
  }

  /** The open round's time is up on screen (the server still allows the network grace). */
  function expired() {
    var round = app.view && app.view.match && app.view.match.round;
    return !!round && app.view.status === "PLAYING" && round.state === "OPEN" && serverTime() >= round.closesAt;
  }

  function renderWaiting(view) {
    var link = inviteLink();
    var status = el("p", { class: "hint", role: "status" });
    return card(
      "card-glow",
      title(t("created", { category: categoryName(view.category) })),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      meta(t("questionCount", { count: view.questionCount }), t("secondsEach")),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent(t("shareText") + link),
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "whatsapp",
        },
        t("whatsapp")
      ),
      button(
        t("copyLink"),
        "btn-secondary",
        function () {
          copy(link, status);
        },
        { "data-focus": "copy" }
      ),
      status,
      hint(t("startsWhen")),
      leaveBlock()
    );
  }

  /** While leaving costs nothing: a way out for whoever is left waiting for a rival who does not come back. */
  function leaveBlock() {
    if (app.unsure !== null) return null;
    return el("div", { class: "leave" }, hint(t("leaveNote")), button(t("leaveGame"), "btn-ghost", quit, { disabled: !!app.busy, "data-focus": "leave-game" }));
  }

  /**
   * Walking out before the first clock: back to creating. Nothing is sent. A game that never started has no match, no answers
   * and no score; an idle room is removed by the server by itself. The seat stays saved: the same link brings the game back.
   */
  function quit() {
    if (app.busy || app.gone || !app.token) return;
    root.clearTimeout(app.pollTimer);
    app.code = null;
    app.token = null;
    app.view = null;
    app.signature = null;
    app.screen = null;
    app.reading = false; // a read still on its way is about the room just left: refresh() drops its answer
    app.readAgain = false;
    app.reported = {};
    app.codeForm = null;
    app.focusCreate = true;
    setRetrying(null);
    doc.getElementById("status-banner").hidden = true;
    root.history.replaceState(null, "", "/duelo");
    app.redraw = paintLoading;
    paintLoading();
    startCreate();
  }

  function inviteLink() {
    return root.location.origin + "/duelo/" + encodeURIComponent(app.code);
  }

  function copy(text, status) {
    function manual() {
      status.textContent = t("copyFailed");
    }
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return manual();
    clipboard.writeText(text).then(function () {
      status.textContent = t("copied");
    }, manual);
  }

  function renderConfirm(view) {
    var me = player(view, view.you);
    var rival = player(view, rivalSide(view));
    return card(
      "card-glow",
      title(categoryName(view.category)),
      roomArena(view),
      questionsNote(view.category.key),
      rival.confirmed ? el("div", { class: "submitted-note" }, t("alreadyConfirmed", { name: rival.displayName })) : null,
      el(
        "ul",
        { class: "rules" },
        el("li", {}, t("ruleMost", { count: view.questionCount })),
        el("li", {}, t("ruleTie")),
        el("li", {}, t("ruleSilent")),
        el("li", {}, t("ruleApp"))
      ),
      button(
        me.confirmed ? t("waitingFor", { name: rival.displayName }) : t("go"),
        "btn-primary",
        function () {
          command("confirm", "/api/duel/room/confirm");
        },
        { disabled: me.confirmed || app.busy === "confirm", "data-focus": "confirm" }
      ),
      // Not after «¡Vamos!»: the rival's would then start the match, and whoever is away would lose it.
      me.confirmed ? null : leaveBlock()
    );
  }

  function renderCountdown(view) {
    return card(
      "card-glow",
      title(categoryName(view.match.category)),
      roomArena(view, { score: view.match.score }),
      el("p", { class: "countdown", "data-countdown": true, "aria-hidden": "true" }),
      hint(t("starting"))
    );
  }

  function suddenDeathBanner(view) {
    return [
      el("div", { class: "winner-banner tone-neutral top0" }, t("tiedScore", { home: view.match.score.HOME, away: view.match.score.AWAY })),
      hint(t("tiedRule")),
    ];
  }

  function renderQuestion(view) {
    var round = view.match.round;
    var sudden = round.phase === "SUDDEN_DEATH";
    var picked = round.yourAnswer !== null ? round.yourAnswer : app.picked && app.picked.roundId === round.id ? app.picked.value : null;
    var over = expired();
    var numeric = round.answerType === "NUMBER";
    var marks = {};
    if (picked !== null && !numeric) marks[picked] = "selected";
    var note =
      round.yourAnswer !== null
        ? t("answerSentWaiting", { name: rivalName(view) })
        : picked !== null && !over
          ? t("sendingAnswer")
          : null;
    return card(
      sudden ? "card-gold" : "card-glow",
      hiddenTitle(questionLabel(view, round)),
      roomArena(view, { score: view.match.score }),
      sudden ? suddenDeathBanner(view) : null,
      el(
        "div",
        { class: "meta" },
        el("span", { class: "caps", "aria-hidden": "true" }, questionLabel(view, round)),
        el("span", { id: "duel-clock", role: "timer", "aria-label": t("timeLeft") })
      ),
      el("div", { class: "progress-bar", "aria-hidden": "true" }, el("div", { class: "progress-fill", id: "duel-fill" })),
      numeric ? operationBlock(round) : el("div", { class: "prompt-text" }, round.prompt),
      picture(round),
      el("div", { class: "gap" }),
      numeric
        ? picked !== null
          ? sentNumber(picked)
          : numberForm(round, over)
        : optionList(
            round.options || [],
            marks,
            picked === null && !over
              ? function (index) {
                  answer(round.id, index);
                }
              : null
          ),
      note ? [el("div", { class: "gap" }), el("div", { class: "submitted-note", role: "status" }, note)] : null,
      over && round.yourAnswer === null ? hint(t("timeUp")) : null
    );
  }

  function renderReveal(view) {
    var next = view.match.round;
    var round = view.match.resolved[view.match.resolved.length - 1];
    var mine = round.answers[view.you];
    var theirs = round.answers[rivalSide(view)];
    var numeric = round.answerType === "NUMBER";
    var marks = {};
    marks[round.correctAnswer] = "correct";
    if (mine && !mine.correct) marks[mine.value] = "wrong";
    var verdict = t(!mine ? "tooLate" : mine.correct ? "gotIt" : "missed");
    var tie = next.phase === "SUDDEN_DEATH" && round.phase === "STANDARD";
    return card(
      next.phase === "SUDDEN_DEATH" ? "card-gold" : "",
      hiddenTitle(t("resultOf", { question: questionLabel(view, round) })),
      roomArena(view, { score: view.match.score }),
      meta(questionLabel(view, round), null, true),
      el("div", { class: "correctness-banner " + (mine && mine.correct ? "correct" : "wrong") }, verdict),
      numeric ? operationBlock(round) : el("div", { class: "prompt-text" }, round.prompt),
      picture(round),
      el("div", { class: "gap" }),
      numeric ? numberBoard(view, round, mine, theirs) : optionList(round.options || [], marks, null),
      numeric ? null : meta(theirs ? t("picked", { name: rivalName(view), answer: answerText(round, theirs.value) }) : t("didNotAnswer", { name: rivalName(view) })),
      tie ? suddenDeathBanner(view) : null,
      hint(t("nextIn"), el("span", { "data-countdown": true }), "…"),
      // An arithmetic round has no question of the bank behind it: nothing to report.
      numeric ? null : el("div", { class: "report-row" }, reportButton(round, t("reportQuestion")))
    );
  }

  function verdictOf(view) {
    var match = view.match;
    if (match.status === "VOIDED") {
      var last = match.resolved.slice(-2);
      var silent =
        last.length === 2 &&
        last.every(function (round) {
          return !round.answers.HOME && !round.answers.AWAY;
        });
      return { tone: "tone-neutral", text: t("voided") + (silent ? t("voidedSilent") : "") };
    }
    var mine = match.score[view.you];
    var theirs = match.score[rivalSide(view)];
    if (match.winner === view.you) return { tone: "exp-celebrate", text: t("youWon", { mine: mine, theirs: theirs }) };
    return { tone: "tone-neutral", text: t("theyWon", { name: rivalName(view), mine: mine, theirs: theirs }) };
  }

  function reviewRow(view, round) {
    var numeric = round.answerType === "NUMBER";
    function mark(side) {
      var given = round.answers[side];
      var right = !!given && given.correct;
      return el(
        "div",
        {},
        // The name may be cut short on a narrow phone; its mark stays beside it, on the same line (.rev .who in duelo.css).
        el("span", { class: "whose" }, player(view, side).displayName),
        " ",
        el("b", { class: right ? "ok" : "no", "aria-hidden": "true" }, right ? "✓" : "✗"),
        el("span", { class: "sr-only" }, t(right ? "gotRight" : given ? "gotWrong" : "silent"))
      );
    }
    return el(
      "div",
      { class: "rev" },
      picture(round, true),
      el(
        "div",
        { class: "what" },
        el("span", { class: "asked" }, (round.phase === "SUDDEN_DEATH" ? t("extra") : "") + round.prompt),
        el("strong", {}, (numeric ? "= " : "") + answerText(round, round.correctAnswer)),
        numeric ? null : reportButton(round, t("report"))
      ),
      el("div", { class: "who" }, mark("HOME"), mark("AWAY"))
    );
  }

  function renderResult(view) {
    var verdict = verdictOf(view);
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return card(
      // Gold is for a winner: a match called off has none.
      view.match.winner ? "card-gold ug-win" : "card-glow",
      hiddenTitle(t("result")),
      roomArena(view, { score: view.match.score, winner: view.match.winner }),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      meta(t("answers"), t("series", { home: home.displayName, homeWins: home.seriesWins, away: away.displayName, awayWins: away.seriesWins }), true),
      view.match.resolved.map(function (round) {
        return reviewRow(view, round);
      }),
      rematchControls(view),
      root.OtroJuego
        ? root.OtroJuego.result({ family: "duel", token: app.token, current: "quiz", code: app.code, match: view.match.number, rival: player(view, rivalSide(view)).displayName })
        : null
    );
  }

  /**
   * Both must ask. Only the creator changes the category; the rival then sees it and agrees or not, and a request the rival had
   * made before no longer counts.
   */
  function rematchControls(view) {
    var me = player(view, view.you);
    var rival = player(view, rivalSide(view));
    var changed = view.category.key !== view.match.category.key;
    var sending = app.busy === "rematch";
    var out = [];

    if (view.you === "AWAY" && changed && !me.rematchRequested) {
      out.push(el("div", { class: "submitted-note", role: "status" }, t("wantsRematchIn", { name: rival.displayName, category: categoryName(view.category) })));
    } else if (rival.rematchRequested && !me.rematchRequested) {
      out.push(el("div", { class: "submitted-note", role: "status" }, t("wantsRematch", { name: rival.displayName })));
    } else if (me.rematchRequested) {
      out.push(
        el(
          "div",
          { class: "submitted-note", role: "status" },
          t(changed ? "rematchAskedIn" : "rematchAsked", { name: rival.displayName, category: categoryName(view.category) })
        )
      );
    }

    if (!me.rematchRequested) {
      out.push(
        button(
          view.you === "AWAY" && changed ? t("acceptRematchIn", { category: categoryName(view.category) }) : t("rematchNew"),
          "btn-primary",
          function () {
            // The rival agrees to the category on screen; if it changed meanwhile, the server says so.
            rematch(view.you === "AWAY" ? view.category.key : null);
          },
          { disabled: sending, "data-focus": "rematch" }
        )
      );
    }

    if (view.you !== "HOME") return out;
    if (!app.picker) {
      out.push(button(t("changeCategory"), "btn-secondary", openPicker, { disabled: sending, "data-focus": "change-category" }));
      return out;
    }
    if (!app.picker.categories) {
      out.push(hint(t("loadingCategories")));
      return out;
    }
    out.push(meta(t("chooseCategory"), null, true));
    out.push(
      categoryGrid(app.picker.categories, app.picker.chosen, function (key) {
        app.picker.chosen = key;
      })
    );
    out.push(
      el(
        "div",
        { class: "foot" },
        button(
          t("askThatCategory"),
          "btn-primary",
          function () {
            var chosen = app.picker.chosen;
            app.picker = null;
            rematch(chosen);
          },
          { disabled: sending, "data-focus": "rematch-category" }
        ),
        button(
          t("cancel"),
          "btn-ghost",
          function () {
            app.picker = null;
            render();
          },
          { "data-focus": "cancel-category" }
        )
      )
    );
    return out;
  }

  function openPicker() {
    var picker = { categories: null, chosen: app.view.category.key };
    app.picker = picker;
    render();
    loadCategories(function (categories) {
      if (app.picker !== picker) return;
      picker.categories = categories;
      var offered = categories.some(function (c) {
        return c.key === picker.chosen;
      });
      if (!offered && categories.length) picker.chosen = categories[0].key;
      render();
    });
  }

  var SCREENS = {
    waiting: renderWaiting,
    confirm: renderConfirm,
    countdown: renderCountdown,
    question: renderQuestion,
    reveal: renderReveal,
    result: renderResult,
  };

  function spoken(view, screen) {
    if (screen === "waiting") return t("spokenCreated");
    if (screen === "confirm") return t("spokenConfirm");
    if (screen === "countdown") return t("spokenStarting");
    if (screen === "question") {
      var open = view.match.round;
      return questionLabel(view, open) + ". " + (open.answerType === "NUMBER" ? t("spokenCalculate") + spokenOperation(open.prompt) : open.prompt);
    }
    if (screen === "result") return verdictOf(view).text;
    var round = view.match.resolved[view.match.resolved.length - 1];
    var mine = round.answers[view.you];
    return t(mine && mine.correct ? "spokenRight" : "spokenMissed") + t("spokenAnswerWas", { answer: answerText(round, round.correctAnswer) });
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    app.expiredShown = expired();
    var signature = JSON.stringify([shown, app.busy, app.unsure, app.picked, app.reported, app.picker, app.expiredShown, lang()]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      show(SCREENS[screen](view), screen === "countdown" || screen === "question" || screen === "reveal");
      app.signature = signature;
      var key = screenKey(view);
      var heading = main.querySelector("[data-heading]");
      if (key !== app.screen) {
        // A new question has 15 seconds: whoever is reading the rules, or looking at their account, gets the screen back.
        if (screen === "question") {
          if (root.UrbanoJuegoReglas) root.UrbanoJuegoReglas.close();
          var account = doc.getElementById("ug-account-popup"); // public/siteShell.js
          if (account) account.close();
        }
        // Not on the first screen of a visit: the page was just opened. An arithmetic round opens with the field ready to type in.
        var field = screen === "question" ? main.querySelector("#duel-number:not(:disabled)") : null;
        if (app.screen !== null && field) field.focus({ preventScroll: true });
        else if (app.screen !== null && heading) heading.focus();
        announce(spoken(view, screen));
        app.screen = key;
      } else if (focusKey) {
        var again = main.querySelector('[data-focus="' + focusKey.replace(/["\\]/g, "") + '"]');
        // The control that had the focus is gone or off now: keep the keyboard here, not at the top of the page.
        if (again && !again.disabled) again.focus({ preventScroll: true });
        else if (heading) heading.focus({ preventScroll: true });
      }
    }
    tick();
  }

  /** The moving parts: clock, bar and countdown. */
  function tick() {
    var view = app.view;
    if (app.gone || !view || view.status !== "PLAYING") return;
    if (expired() !== app.expiredShown) return render();
    var round = view.match.round;
    if (round.state === "OPEN") {
      var left = Math.max(0, round.closesAt - serverTime());
      var seconds = Math.ceil(left / 1000);
      var clock = doc.getElementById("duel-clock");
      var fill = doc.getElementById("duel-fill");
      if (clock) clock.textContent = "0:" + (seconds < 10 ? "0" : "") + seconds;
      if (fill) fill.style.width = Math.round((100 * left) / (round.closesAt - round.opensAt)) + "%";
      return;
    }
    var wait = Math.max(0, round.opensAt - serverTime());
    var count = main.querySelector("[data-countdown]");
    if (count) count.textContent = String(Math.max(1, Math.ceil(wait / 1000)));
    // Time for the question: ask now instead of at the next poll.
    if (wait === 0 && !app.reading && monotonic() - app.waitRead > 500) {
      app.waitRead = monotonic();
      refresh();
    }
  }

  function apply(view, sentAt) {
    // An older answer that arrives late does not undo a newer one.
    if (app.view && view.serverNow < app.view.serverNow) return;
    app.offset = view.serverNow - (sentAt + monotonic()) / 2;
    // Only a read asked for after the answer was lost says how things stand.
    if (app.unsure !== null && sentAt >= app.unsure) app.unsure = null;
    if (view.status !== "FINISHED") app.picker = null;
    app.view = view;
    render();
  }

  function pollDelay() {
    var view = app.view;
    if (!view) return RETRY_MS;
    if (view.status !== "PLAYING") return IDLE_POLL_MS;
    var round = view.match.round;
    var boundary = round.state === "OPEN" ? round.closesAt + GRACE_MS + 100 : round.opensAt + 100;
    return Math.max(300, Math.min(PLAY_POLL_MS, boundary - serverTime()));
  }

  function schedulePoll(delay) {
    root.clearTimeout(app.pollTimer);
    if (app.gone || !app.token || doc.hidden) return;
    app.pollTimer = root.setTimeout(refresh, delay === undefined ? pollDelay() : delay);
  }

  function refresh() {
    if (app.gone || !app.token) return;
    if (app.reading) {
      app.readAgain = true;
      return;
    }
    app.reading = true;
    root.clearTimeout(app.pollTimer);
    var sentAt = monotonic();
    var seat = app.token;
    api("GET", "/api/duel/room").then(function (result) {
      if (app.token !== seat) return; // the seat was given up while this was on its way
      app.reading = false;
      if (app.gone) return;
      var delay;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
      } else {
        var code = errorOf(result);
        if (TERMINAL[code]) return leave(code);
        setRetrying(code);
        delay = RETRY_MS;
      }
      if (app.readAgain) {
        app.readAgain = false;
        refresh();
      } else schedulePoll(delay);
    });
  }

  /** One command at a time; the answer to it is the room as it now is. */
  function command(name, path, body) {
    if (app.busy || app.gone) return;
    app.busy = name;
    render();
    var sentAt = monotonic();
    api("POST", path, body).then(function (result) {
      app.busy = null;
      if (app.gone) return;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
        render();
        schedulePoll();
        return;
      }
      var code = errorOf(result);
      if (TERMINAL[code]) return leave(code);
      // No answer, or one that says nothing: the command may have been taken all the same.
      if (result.status === 0 || result.status >= 500 || !result.body.error) app.unsure = monotonic();
      if (!QUIET[code]) notify(code);
      render();
      refresh();
    });
  }

  function rematch(category) {
    var body = { matchNumber: app.view.match.number };
    if (category) body.category = category;
    command("rematch", "/api/duel/room/rematch", body);
  }

  function stillOpen(roundId) {
    var round = app.view && app.view.match && app.view.match.round;
    return !!round && round.state === "OPEN" && round.id === roundId && serverTime() < round.closesAt + GRACE_MS;
  }

  function answer(roundId, value) {
    if (app.picked && app.picked.roundId === roundId) return;
    app.picked = { roundId: roundId, value: value };
    render();
    send(app.picked);
  }

  /** An answer that does not get through is sent again while its round is still open. */
  function send(pick) {
    var sentAt = monotonic();
    api("POST", "/api/duel/room/answer", { roundId: pick.roundId, answer: pick.value }).then(function (result) {
      if (app.gone || app.picked !== pick) return;
      if (result.status === 200 && result.body.state) {
        setRetrying(null);
        apply(result.body.state, sentAt);
        schedulePoll();
        if (stillOpen(pick.roundId)) announce(t("spokenSent", { name: rivalName(app.view) }));
        return;
      }
      var code = errorOf(result);
      if (TERMINAL[code]) return leave(code);
      if (code === "OFFLINE" && stillOpen(pick.roundId)) {
        setRetrying(code);
        root.setTimeout(function () {
          if (!app.gone && app.picked === pick && stillOpen(pick.roundId)) send(pick);
        }, 1000);
        return;
      }
      if (!QUIET[code]) notify(code);
      app.picked = null;
      render();
      refresh();
    });
  }

  function report(roundId) {
    if (app.reported[roundId] || app.gone) return;
    app.reported[roundId] = "sending";
    render();
    api("POST", "/api/duel/room/report", { roundId: roundId }).then(function (result) {
      if (app.gone) return;
      if (result.status === 200) app.reported[roundId] = "done";
      else {
        delete app.reported[roundId];
        var code = errorOf(result);
        if (TERMINAL[code]) return leave(code);
        notify(code === "OFFLINE" ? code : "REPORT_FAILED");
      }
      render();
    });
  }

  // ------------------------------------------------------------------ start

  function paintLoading() {
    show(card("", el("p", { class: "waiting" }, t("loading"))), true);
  }

  /** The language changed: the notices and whatever screen is up are written again. */
  function relang() {
    paintBanner();
    paintRetrying();
    if (app.view && !app.gone) render();
    else if (app.redraw) app.redraw();
  }

  function resume() {
    app.token = savedToken(app.code);
    refresh();
  }

  function codeInAddress() {
    var found = /^\/duelo\/([^/]+)\/?$/.exec(root.location.pathname);
    if (!found) return null;
    try {
      return decodeURIComponent(found[1]).trim().toUpperCase();
    } catch (e) {
      return found[1];
    }
  }

  doc.addEventListener("visibilitychange", function () {
    if (doc.hidden) root.clearTimeout(app.pollTimer);
    else refresh();
  });
  root.addEventListener("online", refresh);
  root.addEventListener("pageshow", function (event) {
    if (event.persisted) refresh();
  });
  root.setInterval(tick, TICK_MS);
  if (i18n() && i18n().onChange) i18n().onChange(relang);

  var code = codeInAddress();
  app.redraw = paintLoading;
  paintLoading();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
