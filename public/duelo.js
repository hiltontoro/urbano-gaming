// URBANO Gaming — duel without a host. /duelo creates; /duelo/CODE joins or continues.
//
// What this phone keeps: localStorage "urbano.duel.v1:<CODE>" holds the seat token of that room, so reloading or opening the link
// again comes back to the same seat. The token travels only in the X-Duel-Token header, never in the address or the page. It is
// removed as soon as the server says it is no longer good.
//
// Names, questions and options are typed by people: they reach the page only as text (text nodes), never as markup.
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

  var MESSAGES = {
    INVALID_NAME: "Tu nombre de usuario no se puede usar en este juego. Cámbialo en tu perfil.",
    NAME_NOT_ALLOWED: "Tu nombre de usuario no se puede usar en los juegos. Cámbialo en tu perfil.",
    NAME_TAKEN: "Con esa cuenta ya estás en el duelo. Tu rival tiene que entrar con la suya.",
    SIGN_IN_REQUIRED: "Inicia sesión para jugar.",
    PROFILE_INCOMPLETE: "Termina de crear tu cuenta para jugar.",
    ROOM_FULL: "Esta sala ya está llena.",
    ROOM_NOT_FOUND: "No existe un duelo con ese código.",
    ROOM_CLOSED: "Esta sala ya se cerró.",
    INVALID_TOKEN: "Tu lugar en este duelo ya no es válido.",
    PLAYER_NOT_FOUND: "Tu lugar en este duelo ya no es válido.",
    CATEGORY_UNAVAILABLE: "Esa categoría ya no está disponible. Elige otra.",
    INVALID_CATEGORY: "Esa categoría ya no está disponible. Elige otra.",
    INVALID_QUESTION_COUNT: "Elige 5, 10, 15 o 20 preguntas.",
    INVALID_ANSWER: "Esa respuesta no es válida. Escribe un número entero.",
    CATEGORY_CHANGED: "La categoría cambió. Mira la nueva y decide.",
    ROUND_CLOSED: "Se acabó el tiempo para esa pregunta.",
    REPORT_FAILED: "No se pudo reportar la pregunta.",
    OFFLINE: "Sin conexión. Revisa tu internet e inténtalo de nuevo.",
    NO_STORAGE: "Este navegador no puede guardar tu lugar. No cierres esta pestaña.",
    UNEXPECTED: "Algo salió mal. Inténtalo de nuevo.",
  };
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
    banner.textContent = MESSAGES[code] || MESSAGES.UNEXPECTED;
    banner.hidden = false;
    root.clearTimeout(app.bannerTimer);
    app.bannerTimer = root.setTimeout(function () {
      banner.hidden = true;
    }, 5000);
  }

  /** A standing line while reads keep failing; they are retried by themselves. */
  function setRetrying(code) {
    var line = doc.getElementById("offline");
    line.textContent = !code ? "" : code === "OFFLINE" ? "Sin conexión. Reintentando…" : "El servidor no responde. Reintentando…";
    line.hidden = !code;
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
    return rival ? rival.displayName : "tu rival";
  }
  function roomArena(view, extra) {
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    var options = { home: home ? home.displayName : "", away: away ? away.displayName : "Esperando rival…", waiting: !away, you: view.you };
    for (var key in extra || {}) options[key] = extra[key];
    return arena(options);
  }

  function questionLabel(view, round) {
    return round.phase === "SUDDEN_DEATH" ? "Pregunta extra " + (round.number - view.questionCount) : "Pregunta " + round.number + " de " + view.questionCount;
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
      append(plate, small ? el("span", {}, "Sin imagen") : el("p", { role: "status" }, "No se pudo cargar la imagen."));
    }
    if (IMAGE_NAME.test(round.image)) {
      // The listener goes on before the address, so no failure can slip past it.
      append(plate, el("img", { on: { error: failed }, alt: "Imagen de la pregunta", src: IMAGE_PATH + round.image }));
    } else failed();
    return plate;
  }

  // ------------------------------------------------------------------ arithmetic rounds

  var SPOKEN_SYMBOLS = [
    [/ × /g, " por "],
    [/ ÷ /g, " entre "],
    [/ − /g, " menos "],
    [/ \+ /g, " más "],
    [/²/g, " al cuadrado"],
    [/³/g, " al cubo"],
  ];
  /** The operation as it should be read aloud: a screen reader does not say "×" or "÷" the same way everywhere. */
  function spokenOperation(prompt) {
    var text = String(prompt);
    SPOKEN_SYMBOLS.forEach(function (pair) {
      text = text.replace(pair[0], pair[1]);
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

  var NUMBER_PROBLEMS = {
    empty: "Escribe un número para responder.",
    decimal: "Solo se aceptan números enteros, sin decimales.",
    text: "Escribe solo cifras, por ejemplo 84.",
    big: "Ese número es demasiado grande. Escribe uno más cercano a cero.",
    small: "Ese número es demasiado pequeño. Escribe uno más cercano a cero.",
  };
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
      app.numberError = { roundId: round.id, text: NUMBER_PROBLEMS[read.problem] };
      errorLine.textContent = app.numberError.text;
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
    var problem = app.numberError && app.numberError.roundId === round.id ? app.numberError.text : "";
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
      el("label", { for: "duel-number" }, "Tu respuesta"),
      el(
        "div",
        { class: "number-entry" },
        input,
        el("button", { type: "submit", class: "btn-primary", disabled: over }, "Enviar", el("span", { class: "sr-only" }, " respuesta"))
      ),
      errorLine
    );
  }

  /** The number already sent: it stays on screen where the field was. */
  function sentNumber(value) {
    return el(
      "div",
      { class: "number-sent" },
      el("span", { class: "caps" }, "Tu respuesta"),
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
      return !given ? " (sin respuesta)" : given.correct ? " (correcta)" : " (incorrecta)";
    }
    return el(
      "ul",
      { class: "number-board", "aria-label": "Respuestas" },
      row("Respuesta correcta", String(round.correctAnswer), "is-correct", ""),
      row("Tú", wrote(mine, "no respondiste"), toneOf(mine), markOf(mine)),
      row(rivalName(view), wrote(theirs, "no respondió"), toneOf(theirs), markOf(theirs))
    );
  }

  /** `marks[i]` says what option i is: "selected", "correct" or "wrong". */
  function optionList(options, marks, onPick) {
    return el(
      "div",
      { class: "option-btn-list", role: "group", "aria-label": "Opciones" },
      options.map(function (text, index) {
        var mark = marks[index];
        var spoken = mark === "correct" ? " (respuesta correcta)" : mark === "wrong" ? " (tu respuesta, incorrecta)" : mark === "selected" ? " (tu respuesta)" : "";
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
        "aria-label": (state === "done" ? "Pregunta reportada: " : "Reportar la pregunta: ") + round.prompt,
        on: {
          click: function () {
            report(round.id);
          },
        },
      },
      state === "done" ? "Reportada ✓" : state ? "Enviando…" : label
    );
  }

  function show(section) {
    main.textContent = "";
    main.appendChild(section);
    // How the duel is played (juegosReglas.js): on the cards that open with their title.
    if (root.UrbanoJuegoReglas) root.UrbanoJuegoReglas.corner(section, "duelo");
  }

  // ------------------------------------------------------------------ before there is a seat

  function renderMessage(heading, lines, withCreate) {
    show(
      card(
        "",
        title(heading),
        lines.map(function (line) {
          return el("p", { class: "waiting" }, line);
        }),
        withCreate ? el("a", { class: "btn-primary wide", href: "/duelo" }, "Crear otro duelo") : null
      )
    );
    announce(heading + ". " + lines.join(" "));
  }

  /** The seat or the room is gone for good. */
  function leave(code) {
    app.gone = true;
    app.view = null;
    root.clearTimeout(app.pollTimer);
    if (app.code) forgetToken(app.code);
    app.token = null;
    setRetrying(null);
    renderMessage(code === "ROOM_NOT_FOUND" ? "Código inexistente" : "Duelo no disponible", [MESSAGES[code] || MESSAGES.UNEXPECTED], true);
  }

  function renderFull() {
    app.gone = true;
    renderMessage(
      "Sala llena",
      ["Este duelo ya tiene dos jugadores.", "Si eras tú, abre el enlace en el mismo teléfono y navegador donde entraste."],
      true
    );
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
      return { key: category.key, text: category.label };
    });
    return choiceGroup("category", "Categoría", "cats", options, chosen, onChoose);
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
      renderMessage("Duelo de preguntas", ["Todavía no hay preguntas disponibles. Vuelve más tarde."], false);
      return;
    }
    var submit = el("button", { type: "submit", class: "btn-primary wide" }, "Crear duelo");
    var foot = el("div", { class: "foot" }, submit);
    var form = el(
      "form",
      { novalidate: true, "data-form": "create" },
      root.PlayGate.block(foot),
      meta("Cuántas preguntas", "15 s cada una", true),
      choiceGroup(
        "count",
        "Cuántas preguntas",
        "counts",
        QUESTION_COUNTS.map(function (count) {
          return { key: String(count), text: String(count) };
        }),
        String(app.questionCount),
        function (key) {
          app.questionCount = Number(key);
        }
      ),
      meta("Elige categoría", null, true),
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
    show(card("", title("Duelo de preguntas"), root.OtroJuego ? root.OtroJuego.intro("quiz") : null, root.RoomShare.codeEntry(), form));
    app.screen = "before"; // so the next screen takes the focus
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
    var submit = el("button", { type: "submit", class: "btn-primary wide" }, "Aceptar el reto");
    var form = el("form", { novalidate: true, "data-form": "join" }, root.PlayGate.block(submit), submit);
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      join(submit);
    });
    show(
      card(
        "",
        title(preview.challenger + " te retó a un duelo"),
        arena({ home: preview.challenger, away: "Tú" }),
        el("div", { class: "prompt-text" }, preview.category.label),
        meta(preview.questionCount + " preguntas", "15 s cada una"),
        form
      )
    );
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
      title("Duelo creado · " + view.category.label),
      root.OtroJuego ? root.OtroJuego.waiting(app.code) : null,
      roomArena(view),
      meta(view.questionCount + " preguntas", "15 s cada una"),
      root.RoomShare.invite(app.code, link),
      el("div", { class: "link" }, link.replace(/^https?:\/\//, "")),
      el(
        "a",
        {
          class: "btn-primary wide",
          href: "https://wa.me/?text=" + encodeURIComponent("Te reto a un duelo de preguntas en URBANO Gaming: " + link),
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "whatsapp",
        },
        "Enviar por WhatsApp"
      ),
      button(
        "Copiar enlace",
        "btn-secondary",
        function () {
          copy(link, status);
        },
        { "data-focus": "copy" }
      ),
      status,
      hint("Empieza cuando tu amigo entre y los dos confirmen.")
    );
  }

  function inviteLink() {
    return root.location.origin + "/duelo/" + encodeURIComponent(app.code);
  }

  function copy(text, status) {
    function manual() {
      status.textContent = "No se pudo copiar. Mantén presionado el enlace para copiarlo.";
    }
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return manual();
    clipboard.writeText(text).then(function () {
      status.textContent = "Enlace copiado.";
    }, manual);
  }

  function renderConfirm(view) {
    var me = player(view, view.you);
    var rival = player(view, rivalSide(view));
    return card(
      "card-glow",
      title(view.category.label),
      roomArena(view),
      rival.confirmed ? el("div", { class: "submitted-note" }, rival.displayName + " ya confirmó ✓") : null,
      el(
        "ul",
        { class: "rules" },
        el("li", {}, "Gana quien más acierte de las " + view.questionCount + "."),
        el("li", {}, "Si empatan, muerte súbita."),
        el("li", {}, "Sin respuesta a tiempo cuenta como error."),
        el("li", {}, "La app corrige y marca los puntos.")
      ),
      button(
        me.confirmed ? "Esperando a " + rival.displayName + "…" : "¡Vamos!",
        "btn-primary",
        function () {
          command("confirm", "/api/duel/room/confirm");
        },
        { disabled: me.confirmed || app.busy === "confirm", "data-focus": "confirm" }
      )
    );
  }

  function renderCountdown(view) {
    return card(
      "card-glow",
      title(view.match.category.label),
      roomArena(view, { score: view.match.score }),
      el("p", { class: "countdown", "data-countdown": true, "aria-hidden": "true" }),
      hint("La primera pregunta está por empezar…")
    );
  }

  function suddenDeathBanner(view) {
    return [
      el("div", { class: "winner-banner tone-neutral top0" }, "Empate " + view.match.score.HOME + " – " + view.match.score.AWAY + " · Muerte súbita"),
      hint("Gana quien acierte cuando el otro falle."),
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
        ? "Respuesta enviada. Esperando a " + rivalName(view) + "…"
        : picked !== null && !over
          ? "Enviando tu respuesta…"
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
        el("span", { id: "duel-clock", role: "timer", "aria-label": "Tiempo restante" })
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
      over && round.yourAnswer === null ? hint("Se acabó el tiempo.") : null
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
    var verdict = !mine ? "No respondiste a tiempo" : mine.correct ? "¡Acertaste! +1" : "Fallaste";
    var tie = next.phase === "SUDDEN_DEATH" && round.phase === "STANDARD";
    return card(
      next.phase === "SUDDEN_DEATH" ? "card-gold" : "",
      hiddenTitle(questionLabel(view, round) + ": resultado"),
      roomArena(view, { score: view.match.score }),
      meta(questionLabel(view, round), null, true),
      el("div", { class: "correctness-banner " + (mine && mine.correct ? "correct" : "wrong") }, verdict),
      numeric ? operationBlock(round) : el("div", { class: "prompt-text" }, round.prompt),
      picture(round),
      el("div", { class: "gap" }),
      numeric ? numberBoard(view, round, mine, theirs) : optionList(round.options || [], marks, null),
      numeric ? null : meta(theirs ? rivalName(view) + " eligió «" + answerText(round, theirs.value) + "»" : rivalName(view) + " no respondió"),
      tie ? suddenDeathBanner(view) : null,
      hint("Siguiente pregunta en ", el("span", { "data-countdown": true }), "…"),
      // An arithmetic round has no question of the bank behind it: nothing to report.
      numeric ? null : el("div", { class: "report-row" }, reportButton(round, "Reportar pregunta"))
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
      return { tone: "tone-neutral", text: "Duelo anulado: sin resultado." + (silent ? " Nadie respondió dos preguntas seguidas." : "") };
    }
    var mine = match.score[view.you];
    var theirs = match.score[rivalSide(view)];
    if (match.winner === view.you) return { tone: "exp-celebrate", text: "¡Ganaste " + mine + " – " + theirs + "!" };
    return { tone: "tone-neutral", text: "Ganó " + rivalName(view) + " " + theirs + " – " + mine };
  }

  function reviewRow(view, round) {
    var numeric = round.answerType === "NUMBER";
    function mark(side) {
      var given = round.answers[side];
      var right = !!given && given.correct;
      return el(
        "div",
        {},
        player(view, side).displayName + " ",
        el("b", { class: right ? "ok" : "no", "aria-hidden": "true" }, right ? "✓" : "✗"),
        el("span", { class: "sr-only" }, right ? "acertó" : given ? "falló" : "no respondió")
      );
    }
    return el(
      "div",
      { class: "rev" },
      picture(round, true),
      el(
        "div",
        { class: "what" },
        el("span", { class: "asked" }, (round.phase === "SUDDEN_DEATH" ? "Extra: " : "") + round.prompt),
        el("strong", {}, (numeric ? "= " : "") + answerText(round, round.correctAnswer)),
        numeric ? null : reportButton(round, "Reportar")
      ),
      el("div", { class: "who" }, mark("HOME"), mark("AWAY"))
    );
  }

  function renderResult(view) {
    var verdict = verdictOf(view);
    var home = player(view, "HOME");
    var away = player(view, "AWAY");
    return card(
      "card-gold ug-win",
      hiddenTitle("Resultado"),
      roomArena(view, { score: view.match.score, winner: view.match.winner }),
      el("div", { class: "winner-banner top0 " + verdict.tone }, verdict.text),
      meta("Respuestas", "Serie: " + home.displayName + " " + home.seriesWins + " · " + away.displayName + " " + away.seriesWins, true),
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
      out.push(el("div", { class: "submitted-note", role: "status" }, rival.displayName + " quiere la revancha en «" + view.category.label + "»."));
    } else if (rival.rematchRequested && !me.rematchRequested) {
      out.push(el("div", { class: "submitted-note", role: "status" }, rival.displayName + " quiere la revancha."));
    } else if (me.rematchRequested) {
      out.push(
        el(
          "div",
          { class: "submitted-note", role: "status" },
          "Revancha pedida" + (changed ? " en «" + view.category.label + "»" : "") + ". Esperando a " + rival.displayName + "…"
        )
      );
    }

    if (!me.rematchRequested) {
      out.push(
        button(
          view.you === "AWAY" && changed ? "Aceptar revancha en «" + view.category.label + "»" : "Revancha con preguntas nuevas",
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
      out.push(button("Cambiar categoría", "btn-secondary", openPicker, { disabled: sending, "data-focus": "change-category" }));
      return out;
    }
    if (!app.picker.categories) {
      out.push(hint("Cargando categorías…"));
      return out;
    }
    out.push(meta("Elige categoría", null, true));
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
          "Pedir revancha en esa categoría",
          "btn-primary",
          function () {
            var chosen = app.picker.chosen;
            app.picker = null;
            rematch(chosen);
          },
          { disabled: sending, "data-focus": "rematch-category" }
        ),
        button(
          "Cancelar",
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
    if (screen === "waiting") return "Duelo creado. Comparte el enlace con tu amigo.";
    if (screen === "confirm") return "Los dos están en la sala. Confirma para empezar.";
    if (screen === "countdown") return "El duelo está por empezar.";
    if (screen === "question") {
      var open = view.match.round;
      return questionLabel(view, open) + ". " + (open.answerType === "NUMBER" ? "Calcula: " + spokenOperation(open.prompt) : open.prompt);
    }
    if (screen === "result") return verdictOf(view).text;
    var round = view.match.resolved[view.match.resolved.length - 1];
    var mine = round.answers[view.you];
    return (mine && mine.correct ? "Acertaste. " : "No acertaste. ") + "La respuesta era " + answerText(round, round.correctAnswer) + ".";
  }

  /** Rebuilds only when something on screen changed, so a poll does not take the focus or restart anything. */
  function render() {
    var view = app.view;
    if (app.gone || !view) return;
    var screen = screenOf(view);
    var shown = {};
    for (var field in view) if (field !== "serverNow") shown[field] = view[field];
    app.expiredShown = expired();
    var signature = JSON.stringify([shown, app.busy, app.picked, app.reported, app.picker, app.expiredShown]);
    if (signature !== app.signature) {
      var active = doc.activeElement;
      var focusKey = active && main.contains(active) ? active.getAttribute("data-focus") : null;
      show(SCREENS[screen](view));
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
    api("GET", "/api/duel/room").then(function (result) {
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
        if (stillOpen(pick.roundId)) announce("Respuesta enviada. Esperando a " + rivalName(app.view) + ".");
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

  var code = codeInAddress();
  if (code === null) startCreate();
  else if (!ROOM_CODE.test(code)) leave("ROOM_NOT_FOUND");
  else {
    app.code = code;
    if (savedToken(code)) resume();
    else startChallenge();
  }
})(window);
