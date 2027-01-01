// A multi-table Poker tournament: the organizer creates it and draws the tables; players sign up with their account and are
// told which table is theirs. Every name here is chosen by whoever signed up, so text goes into the page as text nodes only.
(function (root) {
  "use strict";

  var API = "/api/gaming/poker/tournaments";
  var POLL_MS = 5000;
  var SERVER = {
    "No tournament has that code.": "No hay un torneo con ese código.",
    "This tournament is full.": "El torneo ya está lleno.",
    "Registration for this tournament is closed.": "La inscripción de este torneo ya está cerrada.",
    "Only the organizer of this tournament may do that.": "Eso solo lo puede hacer quien organiza el torneo.",
    "At least 2 registered players are needed to draw the tables.": "Hacen falta al menos 2 inscritos para armar las mesas.",
    "Tournament tables are for competition organizers.": "Los torneos los crea quien organiza una competencia.",
    "Tournament tables are not available right now.": "Los torneos no están disponibles en este momento.",
    "Finish creating your account to sign up.": "Terminá de crear tu cuenta para inscribirte.",
  };

  var doc = root.document;
  var rootBox = doc.getElementById("pt-root");
  var statusBox = doc.getElementById("pt-status");
  var code = (new root.URLSearchParams(root.location.search).get("codigo") || "").trim().toUpperCase();
  var timer = null;
  var visit = 0;
  var drawn = "";
  var busy = false;

  function el(tag, attributes, text) {
    var node = doc.createElement(tag);
    Object.keys(attributes || {}).forEach(function (name) { node.setAttribute(name, attributes[name]); });
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function card(title) {
    var box = el("section", { class: "pt-card" });
    if (title) box.appendChild(el("h2", {}, title));
    rootBox.appendChild(box);
    return box;
  }
  function button(box, text, action) {
    var node = el("button", { type: "button" }, text);
    node.addEventListener("click", action);
    box.appendChild(node);
    return node;
  }
  function say(message) { statusBox.textContent = message || ""; }
  function failure(response) {
    var message = response.json && response.json.error;
    if (!message) return "No se pudo. Revisá tu conexión e intentá de nuevo.";
    if (SERVER[message]) return SERVER[message];
    // The create form's own checks answer in English; the fields are limited, so this is rarely seen.
    return response.status === 400 ? "Revisá los datos del torneo." : "No se pudo. Intentá de nuevo.";
  }
  function signupLink(value) { return root.location.origin + "/poker-torneo.html?codigo=" + value; }
  function tableLink(value) { return root.location.origin + "/participant.html?code=" + value; }

  async function call(method, path, body, bearer) {
    var token = bearer || (await UrbanoAuth.getAccessToken());
    if (!token) return { status: 401, json: null };
    var options = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
    if (body) { options.headers["content-type"] = "application/json"; options.body = JSON.stringify(body); }
    try {
      var response = await root.fetch(path, options);
      return { status: response.status, json: await response.json().catch(function () { return null; }) };
    } catch (error) {
      return { status: 0, json: null };
    }
  }

  // One action at a time: a second tap while the first is on its way does nothing.
  async function act(work) {
    if (busy) return;
    busy = true;
    say("Un momento…");
    try {
      var message = await work();
      say(message || "");
    } finally {
      busy = false;
    }
  }

  // The window is urbanoAuth.js's; this only opens it. The click stays here, so it is not read as one outside the window.
  function openSignIn(event) {
    event.stopPropagation();
    if (typeof UrbanoAuth.openSignIn === "function" && UrbanoAuth.openSignIn()) return;
    var header = doc.getElementById("btn-signin");
    if (header) header.click();
  }

  function signedOut() {
    rootBox.replaceChildren();
    var box = card(code ? "Torneo " + code : "Entrá con tu cuenta");
    box.appendChild(el("p", {}, "Iniciá sesión o creá tu cuenta para ver el torneo e inscribirte."));
    button(box, "Iniciar sesión / Crear cuenta", openSignIn);
  }

  // ---------- No code: create a tournament, or go to one ----------

  function field(form, label, control) {
    form.appendChild(el("label", { for: control.id }, label));
    form.appendChild(control);
    return control;
  }
  function select(id, choices, chosen) {
    var node = el("select", { id: id });
    choices.forEach(function (choice) {
      var option = el("option", { value: String(choice[0]) }, choice[1]);
      if (choice[0] === chosen) option.setAttribute("selected", "");
      node.appendChild(option);
    });
    return node;
  }

  async function home(mine) {
    rootBox.replaceChildren();

    var go = card("Tengo un código de torneo");
    var codeInput = el("input", { id: "pt-code", maxlength: "6", autocomplete: "off", autocapitalize: "characters", placeholder: "ABC123" });
    field(go, "Código", codeInput);
    button(go, "Ver torneo", function () {
      var value = codeInput.value.trim().toUpperCase();
      if (value.length !== 6) return say("El código tiene 6 letras y números.");
      root.location.assign("/poker-torneo.html?codigo=" + encodeURIComponent(value));
    });

    var access = await call("GET", "/api/gaming/competitions/organizer-access");
    if (mine !== visit) return;
    if (!(access.status === 200 && access.json && access.json.organizerAccess === true)) return;

    var list = await call("GET", API);
    if (mine !== visit) return;
    if (list.status === 200 && list.json.tournaments.length) {
      var box = card("Mis torneos");
      var ul = el("ul");
      list.json.tournaments.forEach(function (t) {
        var li = el("li");
        li.appendChild(el("a", { href: "/poker-torneo.html?codigo=" + t.code }, t.name + " — " + t.code));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }

    var form = card("Crear torneo");
    var name = field(form, "Nombre del torneo", el("input", { id: "pt-name", maxlength: "80" }));
    var players = field(form, "¿Cuántos jugadores?", el("input", { id: "pt-players", type: "number", min: "2", max: "200", value: "24", inputmode: "numeric" }));
    var stack = field(form, "Fichas iniciales", el("input", { id: "pt-stack", type: "number", min: "100", max: "1000000", value: "1000", inputmode: "numeric" }));
    var round = field(form, "Tiempo tranquilo en cada ronda (después suben las ciegas cada 5 min)",
      select("pt-round", [[10, "10 minutos"], [20, "20 minutos"], [30, "30 minutos"], [60, "1 hora"]], 10));
    var final = field(form, "Mesa final (sin límite de tiempo): las ciegas suben cada",
      select("pt-final", [[20, "20 minutos"], [30, "30 minutos"]], 20));
    button(form, "Crear torneo", function () {
      act(async function () {
        var response = await call("POST", API, {
          name: name.value,
          playerLimit: Number(players.value),
          startingStack: Number(stack.value),
          roundMinutes: Number(round.value),
          finalLevelMinutes: Number(final.value),
        });
        if (response.status !== 201) return failure(response);
        root.location.assign("/poker-torneo.html?codigo=" + response.json.code);
      });
    });
  }

  // ---------- One tournament ----------

  function playerCard(view) {
    var box = card(view.name);
    box.appendChild(el("p", {}, "Inscritos: " + view.registeredCount + " de " + view.playerLimit));

    if (view.status === "REGISTRATION") {
      if (view.registered) {
        box.appendChild(el("p", {}, "Ya estás inscrito. Cuando se armen las mesas, acá aparece la tuya."));
        button(box, "Salirme", function () { change("DELETE"); });
      } else if (view.registeredCount >= view.playerLimit) {
        box.appendChild(el("p", {}, "El torneo ya está lleno."));
      } else {
        button(box, "Inscribirme", function () { change("POST"); });
      }
      return;
    }
    if (view.status === "FINISHED") {
      box.appendChild(el("p", {}, view.winnerName ? "Terminó el torneo. Ganó " + view.winnerName + "." : "El torneo terminó sin ganador."));
    } else if (view.eliminatedRound) {
      box.appendChild(el("p", {}, "Quedaste fuera en la ronda " + view.eliminatedRound + "."));
    } else if (view.myTable && view.myTable.closed) {
      box.appendChild(el("p", {}, "Tu mesa terminó. Si pasaste, acá aparece tu mesa nueva cuando terminen las demás."));
    } else if (view.myTable) {
      box.appendChild(el("p", {}, "Ronda " + view.round + ": tu mesa es la " + view.myTable.tableNumber + " (código " + view.myTable.roomCode + "). Pasan " + view.myTable.advanceCount + "."));
      box.appendChild(el("a", { class: "pt-go", href: tableLink(view.myTable.roomCode) }, "Entrar a mi mesa"));
    } else if (view.status === "SEATING") {
      box.appendChild(el("p", {}, "Se están armando las mesas…"));
    } else {
      box.appendChild(el("p", {}, "Las mesas ya están armadas."));
    }
  }

  function change(method) {
    act(async function () {
      var response = await call(method, API + "/" + code + "/register");
      if (response.status !== 200) return failure(response);
      await refresh();
    });
  }

  async function deal(table) {
    return call("POST", "/api/gaming/poker/tables/" + table.pokerTableId + "/hand", null, table.hostToken);
  }

  function organizerCards(view) {
    var organizer = view.organizer;

    if (view.status === "FINISHED") return;
    if (view.round === 0) {
      var share = card("Invitá a los jugadores");
      share.appendChild(root.RoomShare.invite(view.code, signupLink(view.code)));
      share.appendChild(el("p", { class: "pt-note" }, "Cada jugador escanea el QR o abre " + signupLink(view.code) + " y se inscribe con su cuenta."));

      var box = card("Inscritos (" + organizer.players.length + ")");
      var ul = el("ul");
      organizer.players.forEach(function (name) { ul.appendChild(el("li", {}, name)); });
      box.appendChild(ul);
      var draw = button(box, "Armar mesas", function () {
        if (!root.confirm("Se cierra la inscripción y se sortean las mesas con " + view.registeredCount + " jugadores. ¿Seguimos?")) return;
        act(async function () {
          var response = await call("POST", API + "/" + code + "/seat");
          if (response.status !== 200) return failure(response);
          await refresh();
        });
      });
      if (view.registeredCount < 2) draw.disabled = true;
    }

    var plan = card("Plan de rondas");
    var rounds = el("ul");
    organizer.plan.forEach(function (round) {
      var sizes = round.tables.join(", ");
      rounds.appendChild(el("li", {}, (round.isFinal ? "Final" : "Ronda " + round.round) + ": " + round.tables.length + (round.tables.length === 1 ? " mesa" : " mesas") + " (" + sizes + ")"));
    });
    plan.appendChild(rounds);
    plan.appendChild(el("p", { class: "pt-note" }, view.round ? "Cada ronda empieza con las fichas iniciales. La siguiente se arma sola cuando terminan todas las mesas." : "Si se llena. Se ajusta a los que se inscriban."));

    if (!view.round) return;

    var waiting = organizer.tables.filter(function (t) { return !t.started && !t.closed; });
    var ready = waiting.filter(function (t) { return t.seated >= 2; });
    if (waiting.length) {
      var start = card("Empezar");
      start.appendChild(el("p", {}, "Mesas listas para repartir: " + ready.length + " de " + waiting.length + "."));
      var all = button(start, "Repartir en las mesas listas", function () {
        act(async function () {
          var failed = 0;
          for (var i = 0; i < ready.length; i++) if ((await deal(ready[i])).status !== 200) failed++;
          await refresh();
          return failed ? "No se pudo repartir en " + failed + " mesa(s)." : "Repartido.";
        });
      });
      if (!ready.length) all.disabled = true;
      start.appendChild(el("p", { class: "pt-note" }, "Repartí cuando estén todos sentados: después de la primera mano nadie más puede entrar a esa mesa."));
    }

    organizer.tables.forEach(function (table) {
      var box = card("Ronda " + view.round + " · Mesa " + table.tableNumber);
      var state = table.closed ? "Terminada" : table.started ? "Jugando" : "Sentados " + table.seated + " de " + table.players.length;
      box.appendChild(el("p", {}, state + " · pasan " + table.advanceCount));
      var ul = el("ul");
      table.players.forEach(function (name) { ul.appendChild(el("li", {}, name)); });
      box.appendChild(ul);
      if (!table.closed) box.appendChild(root.RoomShare.invite(table.roomCode, tableLink(table.roomCode)));
      if (!table.started && !table.closed) {
        var one = button(box, "Repartir en esta mesa", function () {
          act(async function () {
            var response = await deal(table);
            await refresh();
            return response.status === 200 ? "Repartido." : "No se pudo repartir.";
          });
        });
        if (table.seated < 2) one.disabled = true;
      }
      if (!table.closed) {
        button(box, "Cerrar mesa", function () {
          if (!root.confirm("Se cierra la mesa " + table.tableNumber + " y pasan quienes tengan más fichas. Quien no esté sentado queda fuera. ¿Seguimos?")) return;
          act(async function () {
            var response = await call("POST", "/api/gaming/poker/tables/" + table.pokerTableId + "/close", null, table.hostToken);
            await refresh();
            return response.status === 200 ? "Mesa cerrada." : "No se pudo cerrar.";
          });
        });
      }
    });
  }

  async function refresh(mine) {
    var current = mine === undefined ? visit : mine;
    var response = await call("GET", API + "/" + encodeURIComponent(code));
    if (current !== visit) return;
    if (response.status !== 200) {
      // A failed refresh keeps what is on screen; only a first load says why it is empty.
      if (!drawn) say(failure(response));
      return;
    }
    // Redrawn only when something changed, so a tap is never lost to the clock.
    var next = JSON.stringify(response.json);
    if (next === drawn) return;
    drawn = next;
    rootBox.replaceChildren();
    if (response.json.organizer) {
      organizerCards(response.json);
      // The organizer may play too; one who does not has nothing in that card while the rounds are being played.
      var playing = response.json.status === "SEATED" || response.json.status === "SEATING";
      if (!playing || response.json.registered) playerCard(response.json);
    } else {
      playerCard(response.json);
    }
  }

  function stop() {
    if (timer) root.clearInterval(timer);
    timer = null;
  }

  async function start() {
    var mine = ++visit;
    stop();
    drawn = "";
    say("");
    var token = await UrbanoAuth.getAccessToken();
    if (mine !== visit) return;
    if (!token) return signedOut();
    if (!code) return home(mine);
    rootBox.replaceChildren();
    await refresh(mine);
    if (mine !== visit) return;
    timer = root.setInterval(function () { if (!busy && !doc.hidden) refresh(); }, POLL_MS);
  }

  UrbanoAuth.attachSignInButton(doc.getElementById("btn-signin"), doc.getElementById("signin-status"), {
    accountLink: doc.getElementById("account-link"),
  });
  if (UrbanoAuth.onIdentityReset) Promise.resolve(UrbanoAuth.onIdentityReset(function () { visit++; stop(); drawn = ""; signedOut(); })).catch(function () {});
  Promise.resolve(UrbanoAuth.onIdentityChange(start)).catch(function () {});
  start();
})(window);
