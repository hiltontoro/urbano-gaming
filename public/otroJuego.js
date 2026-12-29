// «Cambiar de juego»: after a 1-vs-1 match, one player proposes another game; if the other accepts, they walk straight
// into the new room, with no code and no link (Founder, 2026-12-28).
//
// The proposer chooses the game, creates its room on that game's own screen (so quiz category, chess clock and the rest
// stay where they were) and this phone tells the finished room where to. Both ends ask /api/vs/next with the token of
// that finished room. Load it before the page's own script; its style is /otroJuego.css.
(function (root) {
  "use strict";

  var doc = root.document;
  var POLL_MS = 3000;
  var PREFIX = "urbano.vs.next.";
  // How long each note this tab keeps is good for.
  var INTENT_MS = 30 * 60 * 1000;
  var SENT_MS = 2 * 60 * 60 * 1000;
  var JOIN_MS = 5 * 60 * 1000;
  var CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

  // In the order of the Home's VS tab. `create` opens the game's own screen; `room` is where a code leads.
  var GAMES = [
    { key: "ajedrez", name: "Ajedrez", create: "/ajedrez.html?cambio=1", room: "/ajedrez/" },
    { key: "tictactoe", name: "Tic Tac Toe", create: "/linea.html?juego=tictactoe&cambio=1", room: "/tictactoe/" },
    { key: "quiz", name: "Quiz", create: "/duelo.html?cambio=1", room: "/duelo/" },
    { key: "radar", name: "Radar", create: "/radar.html?cambio=1", room: "/radar/" },
    { key: "cuatro", name: "4 en línea", create: "/linea.html?juego=cuatro&cambio=1", room: "/cuatro/" },
    { key: "cruza", name: "Cruza", create: "/cruza.html?cambio=1", room: "/cruza/" },
  ];

  // Read before the page's own script rewrites the address.
  var fromPicker = /[?&]cambio=1(&|$)/.test(root.location.search);

  function game(key) {
    for (var i = 0; i < GAMES.length; i++) if (GAMES[i].key === key) return GAMES[i];
    return null;
  }

  // ------------------------------------------------------------------ what this tab remembers

  var memory = {};
  function keep(name, value) {
    value.at = Date.now();
    memory[name] = value;
    try {
      root.sessionStorage.setItem(PREFIX + name, JSON.stringify(value));
    } catch (e) {
      // it lasts as long as this page does
    }
  }
  function recall(name, maxAge) {
    var value = memory[name];
    try {
      var raw = root.sessionStorage.getItem(PREFIX + name);
      if (raw) value = JSON.parse(raw);
    } catch (e) {
      // keep what is in memory
    }
    if (!value || typeof value !== "object" || !(Date.now() - value.at < maxAge)) return null;
    return value;
  }
  function drop(name) {
    delete memory[name];
    try {
      root.sessionStorage.removeItem(PREFIX + name);
    } catch (e) {
      // nothing was stored
    }
  }

  // ------------------------------------------------------------------ the server

  /** Resolves to {status, body}; status 0 means the server was not reached. */
  function call(method, path, seat, body) {
    var headers = { "x-vs-family": seat.family, "x-vs-token": seat.token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return Promise.resolve()
      .then(function () {
        return root.fetch(path, {
          method: method,
          headers: headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          cache: "no-store",
        });
      })
      .then(function (response) {
        return response.json().then(
          function (answer) {
            return { status: response.status, body: answer };
          },
          function () {
            return { status: response.status, body: {} };
          }
        );
      })
      .catch(function () {
        return { status: 0, body: {} };
      });
  }

  // ------------------------------------------------------------------ on screen

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(className, text, focus, press) {
    var node = el("button", className, text);
    node.type = "button";
    node.setAttribute("data-focus", focus);
    node.addEventListener("click", press);
    return node;
  }
  function note(text) {
    var node = el("div", "submitted-note", text);
    node.setAttribute("role", "status");
    return node;
  }

  var live = [];

  /**
   * An element that keeps asking how the proposal stands while it is on screen. `paint` draws it from what it last
   * heard; it is drawn again only when that changes, so a poll does not take the focus.
   */
  function watcher(seat, paint) {
    var one = { box: el("div", "oj"), seat: seat, view: null, timer: null, running: false, painted: null };
    one.draw = function (force) {
      var key = JSON.stringify([one.view, one.picking, one.gone, one.busy, recall("sent", SENT_MS)]);
      if (!force && key === one.painted) return;
      one.painted = key;
      one.box.textContent = "";
      paint(one);
      // A new question is brought into sight: under a finished board it would arrive off the screen.
      if (one.reveal && one.box.isConnected) {
        one.reveal = false;
        if (one.box.scrollIntoView) one.box.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
    one.ask = function () {
      root.clearTimeout(one.timer);
      if (!one.box.isConnected) {
        one.running = false;
        return;
      }
      if (doc.hidden) return later();
      call("GET", "/api/vs/next", one.seat).then(function (result) {
        if (result.status === 200) {
          one.view = result.body;
          one.draw();
        }
        later();
      });
    };
    function later() {
      root.clearTimeout(one.timer);
      one.timer = root.setTimeout(one.ask, POLL_MS);
    }
    one.start = function () {
      one.draw();
      if (one.running) return;
      one.running = true;
      root.setTimeout(one.ask, 0);
    };
    live.push(one);
    return one;
  }

  doc.addEventListener("visibilitychange", function () {
    if (doc.hidden) return;
    live.forEach(function (one) {
      if (one.running) one.ask();
    });
  });

  /** «Ana propone jugar Radar»: accept and walk in, or say not now. */
  function incoming(one, rival, offer) {
    var to = game(offer.game);
    function answer(accept) {
      if (one.busy) return;
      one.busy = true;
      one.draw(true);
      call("POST", "/api/vs/next/answer", one.seat, { toCode: offer.code, accept: accept }).then(function (result) {
        one.busy = false;
        if (result.status === 200) {
          one.view = result.body;
          one.gone = false;
          if (accept) {
            keep("join", { code: offer.code });
            return api.navigate(to.room + offer.code);
          }
        } else if (result.status === 409) one.gone = true;
        one.draw(true);
        one.ask();
      });
    }
    if (one.revealed !== offer.code) {
      one.revealed = offer.code;
      one.reveal = true;
    }
    one.box.appendChild(note(rival + " propone jugar " + to.name + "."));
    var row = el("div", "oj-row");
    var yes = button("btn-primary", "Aceptar", "oj-yes", function () {
      answer(true);
    });
    var no = button("btn-secondary", "Ahora no", "oj-no", function () {
      answer(false);
    });
    yes.disabled = no.disabled = !!one.busy;
    row.appendChild(yes);
    row.appendChild(no);
    one.box.appendChild(row);
  }

  /** A proposal this page can act on: a game it knows and a code of the right shape. */
  function offerOf(one) {
    var offer = one.view && one.view.offer;
    return offer && game(offer.game) && CODE.test(offer.code) ? offer : null;
  }

  // ------------------------------------------------------------------ after the match

  var results = {};

  function paintResult(current, rivalFallback, from) {
    return function (one) {
      var rival = (one.view && one.view.rivalName) || rivalFallback;
      var offer = offerOf(one);
      if (offer && !offer.mine && offer.status === "PENDING") return incoming(one, rival, offer);
      if (one.gone) one.box.appendChild(note("Esa invitación ya no está."));
      if (offer && offer.mine && offer.status === "PENDING") {
        one.box.appendChild(note("Invitaste a " + rival + " a " + game(offer.game).name + "."));
        one.box.appendChild(
          button("btn-secondary", "Volver a esa partida", "oj-back", function () {
            api.navigate(game(offer.game).room + offer.code);
          })
        );
      } else if (offer && offer.mine && offer.status === "DECLINED") {
        one.box.appendChild(note(rival + " dijo que ahora no."));
      }
      if (!one.picking) {
        one.box.appendChild(
          button("btn-secondary", "Cambiar de juego", "oj-open", function () {
            one.picking = true;
            one.reveal = true;
            one.draw(true);
          })
        );
        return;
      }
      var list = el("div", "oj-games");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", "Elige el juego");
      GAMES.forEach(function (to) {
        if (to.key === current) return;
        list.appendChild(
          button("btn-secondary", to.name, "oj-" + to.key, function () {
            keep("intent", { family: one.seat.family, token: one.seat.token, rival: rival, game: to.key, from: from });
            api.navigate(to.create);
          })
        );
      });
      one.box.appendChild(el("p", "hint", "¿A qué quieres jugar con " + rival + "?"));
      one.box.appendChild(list);
      one.box.appendChild(
        button("btn-ghost", "Cerrar", "oj-close", function () {
          one.picking = false;
          one.draw(true);
        })
      );
    };
  }

  /**
   * Under «Revancha». `seat` is {family, token}, `current` the game just played, `code` and `match` which match it was,
   * `rival` the other player's name. The same element comes back while the match on screen is the same.
   */
  function result(options) {
    if (!options.token) return null;
    var key = [options.family, options.code, options.match].join(":");
    var one = results[key];
    if (!one) {
      var from = { game: options.current, code: options.code };
      one = results[key] = watcher(
        { family: options.family, token: options.token },
        paintResult(options.current, options.rival, from)
      );
    }
    one.start();
    return one.box;
  }

  // ------------------------------------------------------------------ making the other game

  function intentFor(gameKey) {
    var intent = fromPicker ? recall("intent", INTENT_MS) : null;
    return intent && intent.game === gameKey ? intent : null;
  }

  /** On the create screen reached from the picker: what creating will do. */
  function intro(gameKey) {
    var intent = intentFor(gameKey);
    return intent ? note("Crea la partida y a " + intent.rival + " le llega la invitación.") : null;
  }

  /** The room now exists: tell the finished one where it is. */
  function created(gameKey, code) {
    var intent = intentFor(gameKey);
    if (!intent || !CODE.test(code)) return;
    drop("intent");
    announce({ family: intent.family, token: intent.token, rival: intent.rival, game: gameKey, code: code, from: intent.from });
  }

  var waits = {};

  function announce(sent) {
    function redraw(answer) {
      var one = waits[sent.code];
      if (!one) return;
      if (answer && answer.status === 200) one.view = answer.body;
      one.draw();
    }
    sent.state = "sending";
    keep("sent", sent);
    redraw();
    call("POST", "/api/vs/next", sent, { toGame: sent.game, toCode: sent.code }).then(function (answer) {
      sent.state = answer.status === 200 ? "sent" : "failed";
      keep("sent", sent);
      redraw(answer);
    });
  }

  function paintWaiting(one) {
    var sent = recall("sent", SENT_MS);
    if (!sent) return;
    var offer = offerOf(one);
    var rival = (one.view && one.view.rivalName) || sent.rival;
    // The other one proposed after this room did: that is the question now.
    if (offer && !offer.mine && offer.status === "PENDING") return incoming(one, rival, offer);
    var ours = !!offer && offer.mine && offer.code === sent.code;
    function again(text) {
      one.box.appendChild(
        button("btn-secondary", text, "oj-again", function () {
          announce(sent);
        })
      );
    }
    if (offer && !offer.mine && offer.status === "DECLINED") {
      one.box.appendChild(note("Le dijiste que ahora no a " + rival + "."));
      return again("Volver a invitar a " + rival);
    }
    if (ours && offer.status === "DECLINED") {
      one.box.appendChild(note(rival + " dijo que ahora no."));
      var back = sent.from && game(sent.from.game);
      if (back && CODE.test(sent.from.code)) {
        one.box.appendChild(
          button("btn-secondary", "Volver a la partida anterior", "oj-back", function () {
            api.navigate(back.room + sent.from.code);
          })
        );
      }
      return;
    }
    // A send cut short by a reload never reports back: after a while it counts as failed.
    var failed = !ours && (sent.state === "failed" || (sent.state === "sending" && Date.now() - sent.at > 15000));
    if (failed) {
      one.box.appendChild(note("No pudimos avisarle a " + rival + ". Compártele el código o el enlace."));
      return again("Avisarle otra vez");
    }
    if (!ours && sent.state === "sending") return one.box.appendChild(note("Avisando a " + rival + "…"));
    one.box.appendChild(note("Invitación enviada a " + rival + ". Esperando su respuesta…"));
  }

  /** On the waiting screen of a room made to go on playing with the same rival; null for any other room. */
  function waiting(code) {
    var sent = recall("sent", SENT_MS);
    if (!sent || sent.code !== code) return null;
    var one = waits[code] || (waits[code] = watcher({ family: sent.family, token: sent.token }, paintWaiting));
    one.start();
    return one.box;
  }

  // ------------------------------------------------------------------ walking in

  /** On the invite screen of the room this phone just accepted: take the seat as soon as the account is read. */
  function join(code, form) {
    var accepted = recall("join", JOIN_MS);
    if (!accepted || accepted.code !== code) return;
    drop("join");
    var tries = 0;
    (function press() {
      if (!form.isConnected) return;
      if (root.PlayGate && root.PlayGate.signedIn()) {
        var submit = form.querySelector('[type="submit"]');
        if (submit && !submit.disabled) submit.click();
        return;
      }
      if (++tries < 50) root.setTimeout(press, 200);
    })();
  }

  var api = {
    navigate: function (url) {
      root.location.assign(url);
    },
    result: result,
    intro: intro,
    created: created,
    waiting: waiting,
    join: join,
  };
  root.OtroJuego = api;
})(window);
