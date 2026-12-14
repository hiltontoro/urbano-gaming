// TRIVIA-PRESENTATION-INTEGRATION-001 — draws one public screen from what triviaScreenModel hands over, with the approved
// TRIVIA-PRESENTATION-002 design. createElement and textContent only: names, questions and options are never parsed.
(function (root) {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  var ASSETS = "/trivia-screen-assets/";
  var NIGHT = "Trivia"; // a room's big screen; a Trivia night names itself «Noche de Trivia»

  function letterOf(index) {
    return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  }
  /** Colour and shape per option; true/false uses the first and third so that neither looks «right» beforehand. */
  function lookOf(screen, index) {
    return screen.trueFalse ? [0, 2][index] : index % 6;
  }
  var plural = function (count, one, many) { return count + " " + (count === 1 ? one : many); };
  var points = function (count) { return plural(count, "punto", "puntos"); };
  var of = function (total) { return total ? " de " + total : ""; };
  var lengthOf = function (text) { return Array.from(text).length; };
  var longName = function (name) { return lengthOf(name) > 22 ? " name--long" : ""; };
  /** Only the long name's own text steps down a size; its row, the table and the score stay as they are. */
  var nameClass = function (name) { return longName(name) + (lengthOf(name) > 32 ? " name--xlong" : ""); };
  /* A long question or long options step down a size, so that neither is drawn over the other. */
  var promptSize = function (prompt) { return lengthOf(prompt) > 140 ? " prompt--xlong" : lengthOf(prompt) > 80 ? " prompt--long" : ""; };
  var optionsSize = function (texts) {
    var longest = Math.max.apply(null, texts.map(lengthOf));
    return longest > 44 ? " options--xlong" : longest > 22 ? " options--long" : "";
  };

  function builder(doc) {
    return function h(tag, attrs, children) {
      var node = doc.createElement(tag);
      Object.keys(attrs || {}).forEach(function (name) {
        var value = attrs[name];
        if (value === null || value === undefined || value === false) return;
        if (name === "text") node.textContent = String(value);
        else if (name === "class") node.className = value;
        else node.setAttribute(name, value === true ? "" : String(value));
      });
      (children || []).forEach(function (child) { if (child) node.appendChild(child); });
      return node;
    };
  }

  /** A drawn check or cross, so that it looks the same on any screen. Meaning is also written beside it. */
  function mark(doc, kind) {
    var svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "mark mark--" + kind);
    var path = doc.createElementNS(SVG, "path");
    path.setAttribute("d", kind === "check" ? "M8 26 L19 37 L41 12" : "M12 12 L36 36 M36 12 L12 36");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "7");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
  }

  /** The same badges the participant page draws from server facts (public/trivia-identity.css). Nothing for «unknown». */
  function badge(h, identity) {
    if (identity !== "URBANO_ACCOUNT" && identity !== "GUEST") return null;
    var guest = identity === "GUEST";
    var label = guest ? "Invitado" : "Cuenta URBANO";
    return h("span", { class: "identity-badge identity-badge--" + (guest ? "guest" : "urbano"), role: "img", "aria-label": label, title: label });
  }

  /** The legend only where some badge is shown: without badges it would explain nothing. */
  function legend(h, shown) {
    if (!shown) return null;
    return h("p", { class: "legend" }, [
      h("span", {}, [badge(h, "URBANO_ACCOUNT"), h("span", { text: "Cuenta URBANO" })]),
      h("span", {}, [badge(h, "GUEST"), h("span", { text: "Invitado" })]),
    ]);
  }

  function image(h, name, alt, width, height, cls) {
    return h("img", { class: cls || null, src: ASSETS + name, alt: alt, width: width, height: height });
  }

  function topBar(h, middle, right) {
    return h("header", { class: "bar" }, [
      h("div", { class: "bar-where" }, [image(h, "urbano-gaming-pixel-symbol.png", "URBANO Gaming", 56, 56), h("span", { text: NIGHT })]),
      middle ? h("span", { class: "bar-context", text: middle }) : null,
      h("span", { class: "bar-right", text: right || "" }),
    ]);
  }

  var heading = function (h, title, subtitle) {
    return h("div", { class: "heading" }, [h("h1", { text: title }), subtitle ? h("p", { text: subtitle }) : null]);
  };
  var shape = function (h, look) { return h("span", { class: "shape shape--" + look, "aria-hidden": "true" }); };

  // ---- the QR of the room ----------------------------------------------------------------------------------------------------

  function qr(doc, h, screen) {
    var box = h("div", { class: "qr", role: "img", "aria-label": "Código QR para entrar a la sala " + screen.code.split("").join(" ") });
    var matrix = root.TriviaScreenQr.matrix(screen.joinUrl);
    var quiet = 4;
    var size = matrix.length + quiet * 2;
    var svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("aria-hidden", "true");
    var back = doc.createElementNS(SVG, "rect");
    back.setAttribute("width", String(size));
    back.setAttribute("height", String(size));
    back.setAttribute("fill", "#ffffff");
    svg.appendChild(back);
    var d = "";
    for (var y = 0; y < matrix.length; y++) {
      for (var x = 0; x < matrix.length; x++) if (matrix[y][x]) d += "M" + (x + quiet) + " " + (y + quiet) + "h1v1h-1z";
    }
    var path = doc.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "#000000");
    svg.appendChild(path);
    box.appendChild(svg);
    box.setAttribute("data-join-url", screen.joinUrl);
    return box;
  }

  // ---- scenes ---------------------------------------------------------------------------------------------------------------

  function lobby(h, doc, screen) {
    var shown = screen.from === screen.to ? "Nombre " + screen.from + " de " + screen.playerCount : "Nombres " + screen.from + "–" + screen.to + " de " + screen.playerCount;
    return [
      h("header", { class: "lobby-head" }, [
        image(h, "urbano-gaming-lockup.png", "URBANO Gaming", 320, 149, "lockup"),
        h("div", { class: "lobby-title" }, [h("h1", { text: NIGHT }), h("p", { text: "Partida " + screen.matchNumber })]),
        h("div", { class: "lobby-where" }),
      ]),
      h("div", { class: "join" }, [
        h("div", { class: "join-card" }, [
          h("p", { class: "join-label", text: "Código de la sala" }),
          h("p", { class: "join-code", text: screen.code }),
          h("p", { class: "join-hint", text: "Escaneá el QR, o entrá a " + screen.joinUrl.replace(/^https?:\/\//, "").replace(/\?.*$/, "") + " y escribí el código." }),
        ]),
        qr(doc, h, screen),
        h("p", { class: "roster-count" }, [
          h("strong", { class: screen.playerCount > 999 ? "is-long" : null, text: screen.playerCount }),
          doc.createTextNode(" "),
          h("span", { text: (screen.playerCount === 1 ? "jugador" : "jugadores") + " en la sala" }),
        ]),
      ]),
      h("div", { class: "roster" }, [
        screen.playerCount === 0 ? h("p", { class: "roster-empty", text: "Esperando a los primeros jugadores." }) : null,
        h("ul", { class: "chips" }, screen.players.map(function (p) {
          return h("li", { class: "chip" }, [badge(h, p.badge), h("span", { class: "name" + nameClass(p.name), "data-fit": true, text: p.name })]);
        })),
        screen.pages > 1 ? h("p", { class: "roster-page", text: shown }) : null,
      ]),
      h("footer", { class: "lobby-foot" }, [legend(h, screen.legend), h("p", { class: "endorsement", text: "Powered by TecnoMovi" })]),
    ];
  }

  function centred(h, kicker, title, lines, titleClass) {
    return [
      kicker ? h("p", { class: "kicker", text: kicker }) : null,
      h("h1", { class: titleClass || null, text: title }),
    ].concat(lines.map(function (line) { return h("p", { class: "sub", text: line }); }), [
      image(h, "urbano-gaming-pixel-symbol.png", "", 150, 150, "opening-mark"),
    ]);
  }

  function optionCard(h, doc, screen, item, revealed) {
    var look = lookOf(screen, item.index);
    var correct = revealed && item.index === screen.correctOptionIndex;
    var state = revealed ? (correct ? " is-correct" : " is-wrong") : "";
    return h("li", { class: "option option--" + look + state }, [
      shape(h, look),
      h("span", { class: "letter", text: letterOf(item.index) }),
      h("span", { class: "option-text" }, [
        h("span", { class: "option-words", text: item.text }),
        item.part ? h("span", { class: "option-part", text: "Parte " + item.part }) : null,
        item.count === undefined ? null : h("span", { class: "option-count", text: plural(item.count, "respuesta", "respuestas") }),
      ]),
      revealed ? h("span", { class: "verdict" }, [mark(doc, correct ? "check" : "cross"), h("span", { class: correct ? "" : "visually-hidden", text: correct ? "Correcta" : "Incorrecta" })]) : null,
    ]);
  }

  function optionList(h, doc, screen, items, revealed) {
    var cls = "options" + (screen.trueFalse ? " options--tf" : "") + optionsSize(screen.options) + (items.length === 1 ? " options--one" : "");
    return h("ol", { class: cls }, items.map(function (item) { return optionCard(h, doc, screen, item, revealed); }));
  }

  function chart(h, doc, screen) {
    var most = Math.max.apply(null, [1].concat(screen.counts));
    return h("ol", { class: "chart" + (screen.counts.length > 4 ? " chart--many" : ""), "aria-label": "Distribución de respuestas" }, screen.counts.map(function (count, i) {
      var look = lookOf(screen, i);
      var right = i === screen.correctOptionIndex;
      var fill = h("span", { class: "fill option--" + look, "aria-hidden": "true" });
      fill.style.height = Math.max(6, Math.round((count / most) * 170)) + "px";
      return h("li", { class: "column " + (right ? "is-correct" : "is-wrong"), "aria-label": "Opción " + letterOf(i) + ": " + plural(count, "respuesta", "respuestas") + (right ? ", correcta" : "") }, [
        right ? mark(doc, "check") : null,
        h("span", { class: "count", text: count }),
        fill,
        h("span", { class: "key" }, [shape(h, look), h("span", { text: letterOf(i) })]),
      ]);
    }));
  }

  /** The line under a question or an answer. */
  function tally(screen) {
    if (screen.scene === "pregunta") {
      var answered = screen.answered + " de " + screen.playerCount + " respondieron";
      return screen.closed ? "Respuestas cerradas · " + answered : answered;
    }
    var correct = screen.counts[screen.correctOptionIndex];
    var silent = screen.noAnswer > 0 ? " · " + screen.noAnswer + " sin responder" : "";
    return correct + " de " + plural(screen.answered, "respuesta", "respuestas") + " " + (correct === 1 ? "acertó" : "acertaron") + silent;
  }

  /**
   * A question or its answer. `layout.page` is null for the approved one-screen layout; otherwise one page of a long text
   * (the statement first, then the options with their number of answers once revealed).
   */
  function question(h, doc, screen, layout) {
    var revealed = screen.scene === "reveal";
    var context = revealed ? "Respuesta de la pregunta " + screen.number : "Pregunta " + screen.number + of(screen.total);
    var right = screen.points ? "Vale " + points(screen.points) : "";
    var line = h("p", { class: "tally", text: tally(screen) });
    var page = layout.page;
    var items = function (texts) {
      return texts.map(function (text, index) { return { index: index, text: text, part: null }; });
    };
    if (!page) {
      if (revealed) {
        return [
          topBar(h, context, right),
          h("h1", { class: "prompt prompt--reveal" + promptSize(screen.prompt), text: screen.prompt }),
          h("div", { class: "reveal-body" }, [chart(h, doc, screen)]),
          optionList(h, doc, screen, items(screen.options), true),
          line,
        ];
      }
      return [
        topBar(h, context, right),
        h("div", { class: "question-body" }, [h("h1", { class: "prompt" + promptSize(screen.prompt), text: screen.prompt })]),
        optionList(h, doc, screen, items(screen.options), false),
        line,
      ];
    }
    var part = "Parte " + (layout.pageIndex + 1) + " de " + layout.pageCount;
    var head = topBar(h, context, right ? right + " · " + part : part);
    if (page.kind === "prompt") {
      return [head, h("div", { class: "question-body" }, [h("h1", { class: "prompt prompt--paged", text: page.text })]), line];
    }
    var shown = page.items.map(function (item) {
      return Object.assign({}, item, revealed ? { count: screen.counts[item.index] } : {});
    });
    return [head, h("div", { class: "options-body" }, [optionList(h, doc, screen, shown, revealed)]), line];
  }

  function movement(row) {
    if (row.previousRank === null) return null;
    var step = row.previousRank - row.rank;
    if (step > 0) return { class: "move move--up", text: "▲ " + step, label: "subió " + plural(step, "puesto", "puestos") };
    if (step < 0) return { class: "move move--down", text: "▼ " + -step, label: "bajó " + plural(-step, "puesto", "puestos") };
    return { class: "move", text: "=", label: "sin cambio de puesto" };
  }

  /** `change`: show what the last question added and how places moved. A «group» row counts the people who share a place. */
  function board(h, rows, change) {
    return h("ol", { class: "board" }, rows.map(function (row, i) {
      var group = row.kind === "group";
      var moved = change && !group ? movement(row) : null;
      return h("li", { class: "row" + (row.rank === 1 ? " row--first" : "") + (group ? " row--group" : ""), "data-to": i, "data-from": change && !group && row.previousIndex !== null ? row.previousIndex : null }, [
        h("span", { class: "place", text: row.rank + ".º" }),
        group ? h("span", { class: "group-mark", "aria-hidden": "true" }) : badge(h, row.badge) || h("span", { class: "badge-none", "aria-hidden": "true" }),
        h("span", { class: group ? "name" : "name" + nameClass(row.name), "data-fit": group ? null : true, text: group ? row.count + " jugadores empatados" : row.name }),
        change ? h("span", { class: moved ? moved.class : "move", "aria-label": moved ? moved.label : null, text: moved ? moved.text : "" }) : null,
        change ? h("span", { class: "gain", text: !group && row.gained > 0 ? "+" + row.gained : "" }) : null,
        h("span", { class: "score", text: points(row.score) }),
      ]);
    }));
  }

  /** How many play, always; and, when the table cannot name them all, that these are the first places. */
  function boardFoot(h, screen) {
    var named = screen.rows.some(function (row) { return row.kind === "player"; });
    var note = !screen.more ? plural(screen.playerCount, "jugador", "jugadores")
      : screen.playerCount + " jugadores · " + (named ? "en pantalla, los primeros puestos" : "los nombres, en la lista completa");
    return h("div", { class: "board-foot" }, [h("p", { class: "board-note", text: note }), legend(h, screen.legend)]);
  }

  /** The secondary view: everyone, a page at a time, in two columns read top to bottom. */
  function fullList(h, screen, of) {
    return [
      topBar(h, "Partida " + screen.matchNumber, "Página " + (screen.page + 1) + " de " + screen.pages),
      heading(h, "Lista completa", of + " · " + screen.playerCount + " jugadores"),
      h("ol", { class: "board board--list" }, screen.rows.map(function (row) {
        return h("li", { class: "row" + (row.rank === 1 ? " row--first" : "") }, [
          h("span", { class: "place", text: row.rank + ".º" }),
          badge(h, row.badge) || h("span", { class: "badge-none", "aria-hidden": "true" }),
          h("span", { class: "name" + nameClass(row.name), "data-fit": true, text: row.name }),
          h("span", { class: "score", text: points(row.score) }),
        ]);
      })),
      legend(h, screen.legend),
    ];
  }

  function standings(h, screen) {
    if (screen.list) return fullList(h, screen, "Posiciones después de la pregunta " + screen.number + of(screen.total));
    return [
      topBar(h, "Partida " + screen.matchNumber, ""),
      heading(h, "Posiciones", "Después de la pregunta " + screen.number + of(screen.total) + " · puntos de esta partida"),
      board(h, screen.rows, true),
      boardFoot(h, screen),
    ];
  }

  function summary(h, screen) {
    var stat = function (value, label) { return h("div", { class: "stat" }, [h("strong", { text: value }), h("span", { text: label })]); };
    return [
      h("p", { class: "kicker", text: "Final de partida" }),
      h("h1", { text: "¡Partida terminada!" }),
      h("p", { class: "sub", text: "Partida " + screen.matchNumber }),
      h("div", { class: "stats" }, [
        screen.questionCount ? stat(screen.questionCount, screen.questionCount === 1 ? "pregunta" : "preguntas") : null,
        stat(screen.playerCount, screen.playerCount === 1 ? "jugador" : "jugadores"),
        screen.correctAnswers === null ? null : stat(screen.correctAnswers, (screen.correctAnswers === 1 ? "acierto" : "aciertos") + " en " + plural(screen.sentAnswers, "respuesta", "respuestas")),
      ]),
      screen.podium ? h("p", { class: "sub", text: "El podio está listo." }) : null,
    ];
  }

  function podiumTitle(screen) {
    if (screen.scene === "celebracion") return screen.groups[0].count > 1 ? "¡Empate en el primer puesto!" : "¡Felicitaciones!";
    var group = screen.groups.filter(function (g) { return g.place === screen.current; })[0];
    return screen.current + ".º puesto" + (group.count > 1 ? " compartido" : "");
  }

  /** A column shared by more people than it can name says how many; nobody among them is singled out. */
  function crowdCount(h, doc, group) {
    return h("div", { class: "pod-many" }, [
      h("p", { class: "pod-many-count" }, [h("strong", { text: group.count }), doc.createTextNode(" "), h("span", { text: "jugadores" })]),
      h("p", { class: "pod-many-note", text: "Sus nombres, en la lista de la clasificación" }),
    ]);
  }

  function podium(h, doc, screen) {
    var columns = screen.groups.map(function (g) {
      var classes = ["pod", "pod--" + g.place];
      if (g.hidden) classes.push("is-hidden");
      if (screen.scene === "podio" && g.place === screen.current) classes.push("is-current");
      if (!g.hidden && (g.players.length > 3 || (g.players.length > 1 && g.players.some(function (p) { return longName(p.name); })))) classes.push("pod--crowd");
      return h("li", { class: classes.join(" ") }, [
        g.hidden ? null : g.many
          ? crowdCount(h, doc, g)
          : h("ul", { class: "names" }, g.players.map(function (p) {
            return h("li", { class: longName(p.name) ? "long" : null }, [badge(h, p.badge), h("span", { class: "name", "data-fit": true, text: p.name })]);
          })),
        g.hidden ? null : h("p", { class: "pod-score", text: points(g.score) }),
        h("div", { class: "block" }, [
          h("span", { class: "block-place", text: g.place + ".º" }),
          !g.hidden && g.count > 1 ? h("span", { class: "block-shared", text: "compartido" }) : null,
          g.hidden ? h("span", { class: "visually-hidden", text: "todavía sin presentar" }) : null,
        ]),
      ]);
    });
    return [
      topBar(h, "Partida " + screen.matchNumber, "Puntos de esta partida"),
      heading(h, podiumTitle(screen), null),
      h("ol", { class: "podium" }, columns),
    ];
  }

  function classification(h, screen) {
    if (screen.list) return fullList(h, screen, "Clasificación final");
    return [
      topBar(h, "Partida " + screen.matchNumber, ""),
      heading(h, "Clasificación final", "Puntos de esta partida"),
      board(h, screen.rows, false),
      boardFoot(h, screen),
    ];
  }

  function farewell(h) {
    return [
      image(h, "urbano-gaming-arcade-frame.png", "URBANO Gaming", 360, 459, "frame"),
      h("h1", { text: "¡Gracias por jugar!" }),
      h("p", { class: "sub", text: NIGHT }),
      h("p", { class: "endorsement", text: "Powered by TecnoMovi" }),
    ];
  }

  var CENTRED = { inicio: true, resumen: true, "podio-intro": true, entre: true, fin: true, mensaje: true };

  /**
   * The screen as one <section>. `layout` (questions and answers only): { size: "base" | "min", page, pageIndex, pageCount }.
   */
  function render(doc, screen, layout) {
    var h = builder(doc);
    var chosen = layout || { size: "base", page: null, pageIndex: 0, pageCount: 1 };
    var content;
    switch (screen.scene) {
      case "lobby": content = lobby(h, doc, screen); break;
      case "inicio":
        content = centred(h, NIGHT, "Partida " + screen.matchNumber, [screen.questionCount ? plural(screen.questionCount, "pregunta preparada", "preguntas preparadas") : "¡Atentos a la primera pregunta!"], "opening-title");
        break;
      case "pregunta":
      case "reveal": content = question(h, doc, screen, chosen); break;
      case "posiciones": content = standings(h, screen); break;
      case "resumen": content = summary(h, screen); break;
      case "podio-intro": content = centred(h, "Partida " + screen.matchNumber, "Podio", [], "opening-title"); break;
      case "podio":
      case "celebracion": content = podium(h, doc, screen); break;
      case "clasificacion": content = classification(h, screen); break;
      case "entre":
        content = screen.nextNumber
          ? centred(h, "Entre partidas", "Sigue la partida " + screen.nextNumber, ["En un momento volvemos al lobby."])
          : centred(h, "Entre partidas", "Pausa", ["Cuando se abra la próxima sala, aparecerá aquí."]);
        break;
      case "fin": content = farewell(h); break;
      default: content = centred(h, screen.kicker, screen.title, screen.lines || []);
    }
    var classes = "scene scene--" + screen.scene + (CENTRED[screen.scene] ? " scene--centered" : "") + (screen.list ? " scene--list" : "");
    if (screen.scene === "pregunta" || screen.scene === "reveal") {
      // long texts give up some room of the chart and of the options' padding
      if (promptSize(screen.prompt) || optionsSize(screen.options) || screen.options.length > 4) classes += " scene--dense";
      if (chosen.size === "min") classes += " scene--min";
      if (chosen.page) classes += " scene--paged";
    }
    return h("section", {
      class: classes,
      "data-screen": screen.id,
      "data-list": screen.list ? screen.page + 1 + "/" + screen.pages : null,
      "data-part": chosen.page ? chosen.pageIndex + 1 + "/" + chosen.pageCount : null,
    }, content);
  }

  root.TriviaScreenRender = { render: render, letterOf: letterOf };
})(typeof window !== "undefined" ? window : globalThis);
