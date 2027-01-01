// A FIFA tournament, direct elimination: the organizer creates it, draws the bracket and records each score; players sign up
// with their account and follow it. Every name here is chosen by whoever signed up, so text goes into the page as text nodes only.
(function (root) {
  "use strict";

  var API = "/api/gaming/fifa/tournaments";
  var POLL_MS = 5000;
  var SERVER = {
    "No tournament has that code.": "No hay un torneo con ese código.",
    "This tournament is full.": "El torneo ya está lleno.",
    "Registration for this tournament is closed.": "La inscripción de este torneo ya está cerrada.",
    "Only the organizer of this tournament may do that.": "Eso solo lo puede hacer quien organiza el torneo.",
    "At least 2 registered players are needed to draw the bracket.": "Hacen falta al menos 2 inscritos para sortear las llaves.",
    "That match cannot take a result now.": "Ese partido ya no admite resultado.",
    "The tournament changed. Try again.": "El torneo cambió. Intentá de nuevo.",
    "Penalties cannot end level.": "Los penales no pueden quedar empatados.",
    "Only the players of this match may do that.": "Eso solo lo pueden hacer quienes juegan el partido.",
    "Add a photo of the final score (JPG, PNG or WebP, up to 4 MB).": "Agregá una foto del marcador final (JPG, PNG o WebP, hasta 4 MB).",
    "There is no photo for that.": "No hay foto.",
    "Save your gamertag before signing up.": "Guardá tu gamertag antes de inscribirte.",
    "That request is no longer there.": "Esa solicitud ya no está.",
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
  var operator = false; // the administration account runs tournaments and never signs up for one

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
    return response.status === 400 ? "Revisá los datos." : "No se pudo. Intentá de nuevo.";
  }
  function signupLink(value) { return root.location.origin + "/fifa-torneo.html?codigo=" + value; }

  async function call(method, path, body, bearer) {
    var token = bearer || (await UrbanoAuth.getAccessToken());
    if (!token) return { status: 401, json: null };
    var options = { method: method, headers: { authorization: "Bearer " + token }, cache: "no-store" };
    // A form (with a photo) goes as it is: the browser writes its own content type.
    if (body && body instanceof root.FormData) options.body = body;
    else if (body) { options.headers["content-type"] = "application/json"; options.body = JSON.stringify(body); }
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
  // Tournaments are created and listed in Competitions; this page only takes a code.
  function home() {
    rootBox.replaceChildren();

    var go = card("Tengo un código de torneo");
    var codeInput = el("input", { id: "pt-code", maxlength: "6", autocomplete: "off", autocapitalize: "characters", placeholder: "ABC123" });
    field(go, "Código", codeInput);
    button(go, "Ver torneo", function () {
      var value = codeInput.value.trim().toUpperCase();
      if (value.length !== 6) return say("El código tiene 6 letras y números.");
      root.location.assign("/fifa-torneo.html?codigo=" + encodeURIComponent(value));
    });

  }

  // ---------- One tournament ----------

  function roundName(index, total) {
    var left = total - index;
    if (left === 1) return "Final";
    if (left === 2) return "Semifinales";
    if (left === 3) return "Cuartos de final";
    if (left === 4) return "Octavos de final";
    return "Ronda " + (index + 1);
  }

  function playerCard(view) {
    var box = card(view.name);
    box.appendChild(el("p", {}, "Inscritos: " + view.registeredCount + " de " + view.playerLimit));
    if (view.status === "REGISTRATION" && view.startsAt) box.appendChild(el("p", {}, "Empieza: " + momentText(view.startsAt)));
    if (view.status === "CANCELLED") {
      box.appendChild(el("p", { class: "ff-mine" }, "Este torneo fue cancelado."));
      if (view.cancelReason) box.appendChild(el("p", { class: "pt-note" }, "Motivo: " + view.cancelReason));
    } else if (view.status === "FINISHED") {
      box.appendChild(el("p", {}, "Terminó el torneo. Ganó " + view.winnerName + "."));
    } else if (view.status === "PLAYING") {
      if (!view.registered && !view.organizer) box.appendChild(el("p", {}, "El torneo ya empezó."));
    } else if (view.registered) {
      box.appendChild(el("p", {}, "Ya estás inscrito. Cuando se sorteen las llaves, acá aparece tu partido."));
      button(box, "Salirme", function () { change("DELETE"); });
    } else if (view.requestStatus === "PENDING") {
      box.appendChild(el("p", {}, "Tu solicitud está enviada. Falta que la confirme quien organiza."));
      button(box, "Cancelar solicitud", function () { change("DELETE"); });
    } else if (operator) {
      box.appendChild(el("p", { class: "pt-note" }, "Esta es la cuenta de administración: no participa en torneos."));
    } else if (view.requestStatus === "REJECTED") {
      box.appendChild(el("p", {}, "Quien organiza no aceptó tu solicitud."));
    } else if (view.registeredCount >= view.playerLimit) {
      box.appendChild(el("p", {}, "El torneo ya está lleno."));
    } else if (!view.hasGamertag) {
      box.appendChild(el("p", {}, "Para inscribirte, primero guardá tu consola y tu gamertag acá arriba."));
    } else if (view.entryMode === "APPROVAL") {
      box.appendChild(el("p", {}, "En este torneo, quien organiza confirma a cada jugador."));
      button(box, "Pedir inscripción", function () { change("POST"); });
    } else {
      button(box, "Inscribirme", function () { change("POST"); });
    }
  }

  // Who is waiting for the organizer's answer. Someone not accepted can still be accepted while registration is open.
  function requestCard(view) {
    var requests = view.requests || [];
    if (!requests.length && view.entryMode !== "APPROVAL") return;
    var waiting = requests.filter(function (r) { return r.status === "PENDING"; });
    var box = card("Solicitudes por revisar (" + waiting.length + ")");
    if (!requests.length) box.appendChild(el("p", { class: "pt-note" }, "Acá aparecen quienes piden entrar."));
    var full = view.registeredCount >= view.playerLimit;
    if (full && waiting.length) box.appendChild(el("p", { class: "pt-note" }, "El torneo está lleno: ya no se puede aceptar a nadie más."));
    requests.forEach(function (request) {
      var line = el("div", { class: "ff-match" });
      line.appendChild(el("p", {}, request.name + (request.status === "REJECTED" ? " · no aceptado" : "")));
      if (request.console) {
        line.appendChild(el("p", { class: "pt-note" }, (request.console.platform === "PS5" ? "PS5" : "Xbox") + ": " + request.console.gamertag));
      }
      var accept = button(line, "Aceptar", function () { decide(request, true); });
      accept.disabled = full;
      if (request.status === "PENDING") {
        button(line, "No aceptar", function () {
          if (root.confirm("No se acepta a " + request.name + ". ¿Seguimos?")) decide(request, false);
        });
      }
      box.appendChild(line);
    });
  }

  function decide(request, accept) {
    act(async function () {
      var response = await call("POST", API + "/" + code + "/requests", { requestId: request.requestId, accept: accept });
      if (response.status !== 200) return failure(response);
      await refresh();
    });
  }

  function change(method) {
    act(async function () {
      var response = await call(method, API + "/" + code + "/register");
      if (response.status !== 200) return failure(response);
      await refresh();
    });
  }

  function registrationCards(view) {
    var share = card("Invitá a los jugadores");
    share.appendChild(root.RoomShare.invite(view.code, signupLink(view.code)));
    share.appendChild(el("p", { class: "pt-note" }, "Cada jugador escanea el QR o abre " + signupLink(view.code) +
      (view.entryMode === "APPROVAL" ? " y pide inscribirse con su cuenta." : " y se inscribe con su cuenta.")));
    requestCard(view);

    var box = card("Inscritos (" + view.players.length + ")");
    var ul = el("ul");
    view.players.forEach(function (name) { ul.appendChild(el("li", {}, name)); });
    box.appendChild(ul);
    var draw = button(box, "Sortear llaves", function () {
      if (!root.confirm("Se cierra la inscripción y se sortean las llaves con " + view.registeredCount + " jugadores. ¿Seguimos?")) return;
      act(async function () {
        var response = await call("POST", API + "/" + code + "/start");
        if (response.status !== 200) return failure(response);
        await refresh();
      });
    });
    if (view.registeredCount < 2) draw.disabled = true;
    if (view.startsAt && Date.now() < Date.parse(view.startsAt)) {
      draw.disabled = true;
      box.appendChild(el("p", { class: "pt-note" }, "Vas a poder sortear desde el " + momentText(view.startsAt)));
    }
  }

  // The organizer calls it off. Asked twice, with the reason the players will read.
  function cancelCard() {
    var box = card("Cancelar torneo");
    var open = button(box, "Cancelar este torneo", function () {
      open.hidden = true;
      var reason = el("input", { type: "text", maxlength: "200", autocomplete: "off", "aria-label": "Motivo" });
      box.append(el("p", { class: "pt-note" }, "Escribí el motivo. Lo ven los jugadores y no se puede deshacer."), reason);
      button(box, "Confirmar cancelación", function () {
        var why = reason.value.trim();
        if (!why) return say("Escribí el motivo de la cancelación.");
        act(async function () {
          var response = await call("POST", API + "/" + code + "/cancel", { reason: why });
          if (response.status !== 200) return failure(response);
          await refresh();
        });
      });
      reason.focus();
    });
  }

  function scoreInput(label, value) {
    var node = el("input", { type: "number", min: "0", max: "99", inputmode: "numeric", "aria-label": label });
    if (value !== null && value !== undefined) node.value = String(value);
    return node;
  }

  function sideLine(box, match, side, control) {
    var name = side === "A" ? match.a : match.b;
    var line = el("div", { class: "ff-side" + (match.winner === side ? " ff-won" : "") });
    line.appendChild(el("span", {}, name || "Por definir"));
    if (control) line.appendChild(control);
    box.appendChild(line);
  }

  function scoreText(score) {
    var text = score.goalsA + " – " + score.goalsB;
    if (score.penaltiesA !== null) text += " (penales " + score.penaltiesA + " – " + score.penaltiesB + ")";
    return text;
  }

  // The score fields of one match, with the penalties line that appears only when it is level.
  function scoreFields(box, match, start) {
    var goalsA = scoreInput("Goles de " + match.a, start.goalsA);
    var goalsB = scoreInput("Goles de " + match.b, start.goalsB);
    sideLine(box, match, "A", goalsA);
    sideLine(box, match, "B", goalsB);
    var penalties = el("div", {});
    var penaltiesA = scoreInput("Penales de " + match.a, start.penaltiesA);
    var penaltiesB = scoreInput("Penales de " + match.b, start.penaltiesB);
    penalties.appendChild(el("p", { class: "pt-note" }, "Empate: ¿cómo quedaron los penales?"));
    [[match.a, penaltiesA], [match.b, penaltiesB]].forEach(function (pair) {
      var line = el("div", { class: "ff-side" });
      line.appendChild(el("span", {}, pair[0]));
      line.appendChild(pair[1]);
      penalties.appendChild(line);
    });
    box.appendChild(penalties);
    function level() { penalties.hidden = goalsA.value === "" || goalsA.value !== goalsB.value; }
    goalsA.addEventListener("input", level);
    goalsB.addEventListener("input", level);
    level();
    // null while something is missing.
    return function () {
      var tied = goalsA.value === goalsB.value;
      if (goalsA.value === "" || goalsB.value === "" || (tied && (penaltiesA.value === "" || penaltiesB.value === ""))) return null;
      return {
        round: match.round,
        match: match.match,
        goalsA: Number(goalsA.value),
        goalsB: Number(goalsB.value),
        penaltiesA: tied ? Number(penaltiesA.value) : null,
        penaltiesB: tied ? Number(penaltiesB.value) : null,
      };
    };
  }

  function record(score) {
    act(async function () {
      var response = await call("POST", API + "/" + code + "/results", score);
      if (response.status !== 200) return failure(response);
      await refresh();
      return "Resultado guardado.";
    });
  }

  // A phone photo is shrunk here so it travels quickly; the server encodes it again. Where the browser cannot, it goes as it is.
  async function shrink(file) {
    try {
      var bitmap = await root.createImageBitmap(file);
      var scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      var canvas = doc.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.82); });
      return blob || file;
    } catch (error) {
      return file;
    }
  }

  async function showPhoto(match, side, holder) {
    holder.textContent = "Cargando foto…";
    try {
      var token = await UrbanoAuth.getAccessToken();
      var response = await root.fetch(API + "/" + code + "/photo?round=" + match.round + "&match=" + match.match + "&side=" + side, {
        method: "GET", headers: { authorization: "Bearer " + token }, cache: "no-store",
      });
      if (response.status === 404) { holder.textContent = "La foto ya se borró: se guardan 30 días después del torneo."; return; }
      if (response.status !== 200) throw new Error();
      var url = root.URL.createObjectURL(await response.blob());
      var image = el("img", { src: url, alt: "Foto del marcador enviada por " + (side === "A" ? match.a : match.b), style: "max-width:100%;border-radius:10px;" });
      holder.replaceChildren(image);
    } catch (error) {
      holder.textContent = "No se pudo cargar la foto.";
    }
  }

  // What each player sent: the score, their photo, and for the organizer the button that makes it the result.
  function reportList(box, match) {
    match.reports.forEach(function (report) {
      var name = report.side === "A" ? match.a : match.b;
      var line = el("div", {});
      line.appendChild(el("p", {}, name + " envió: " + match.a + " " + scoreText(report) + " " + match.b));
      var holder = el("div", {});
      button(line, "Ver foto", function () { showPhoto(match, report.side, holder); });
      if (match.canRecord && !match.score) {
        button(line, "Validar este resultado", function () {
          if (!root.confirm("Queda como resultado oficial: " + scoreText(report) + ". ¿Seguimos?")) return;
          record({ round: match.round, match: match.match, goalsA: report.goalsA, goalsB: report.goalsB, penaltiesA: report.penaltiesA, penaltiesB: report.penaltiesB });
        });
      }
      line.appendChild(holder);
      box.appendChild(line);
    });
  }

  function reportForm(box, match) {
    var sent = match.reports.filter(function (r) { return r.side === match.mySide; })[0];
    var form = el("div", {});
    form.appendChild(el("p", { class: "pt-note" }, "Si ganaste, subí la foto del marcador final. Tu rival también puede subir la suya."));
    form.appendChild(el("p", { class: "pt-note" }, "Las fotos se borran 30 días después de que termina el torneo."));
    var read = scoreFields(form, match, sent || {});
    var label = el("label", { for: "ff-photo-" + match.round + "-" + match.match }, "Foto del marcador final");
    var photo = el("input", { id: "ff-photo-" + match.round + "-" + match.match, type: "file", accept: "image/jpeg,image/png,image/webp" });
    form.appendChild(label);
    form.appendChild(photo);
    button(form, sent ? "Cambiar mi resultado" : "Enviar resultado", function () {
      var score = read();
      var file = photo.files && photo.files[0];
      if (!score) return say("Completá el marcador.");
      if (!file) return say("Elegí la foto del marcador final.");
      act(async function () {
        var data = new root.FormData();
        Object.keys(score).forEach(function (name) { if (score[name] !== null) data.append(name, String(score[name])); });
        data.append("photo", await shrink(file), "marcador.jpg");
        var response = await call("POST", API + "/" + code + "/reports", data);
        if (response.status !== 200) return failure(response);
        // The chosen file is let go so the page may be drawn again.
        photo.value = "";
        drawn = "";
        await refresh();
        return response.json.confirmed ? "Resultado confirmado: los dos coinciden." : "Enviado. Falta que se confirme.";
      });
    });
    box.appendChild(form);
  }

  // Who to look for on the console. No link can open a PlayStation or Xbox profile reliably, so the name is copied.
  function consoleLines(box, match) {
    if (!match.consoles) return;
    [match.a, match.b].forEach(function (player, index) {
      var tag = match.consoles[index];
      if (!tag || (match.mine && match.mySide === (index ? "B" : "A"))) return;
      var line = el("div", { class: "ff-side" });
      line.appendChild(el("span", { class: "pt-note" }, player + " en " + (tag.platform === "PS5" ? "PS5" : "Xbox") + ": " + tag.gamertag));
      button(line, "Copiar", function () {
        var done = function () { say("Copiado: " + tag.gamertag); };
        var no = function () { say("No se pudo copiar. Escribilo: " + tag.gamertag); };
        if (!root.navigator.clipboard) return no();
        root.navigator.clipboard.writeText(tag.gamertag).then(done, no);
      });
      box.appendChild(line);
    });
    if (match.mine && !match.score) {
      box.appendChild(el("p", { class: "pt-note" }, "Para jugar: en el juego, buscá a tu rival por su nombre, agregalo como amigo e invitalo a un amistoso."));
    }
  }

  function matchBox(match) {
    var box = el("div", { class: "ff-match" });
    if (match.bye) {
      box.appendChild(el("p", {}, (match.a || match.b) + " pasa sin jugar."));
      return box;
    }
    if (match.mine) box.appendChild(el("p", { class: "ff-mine" }, "Tu partido"));
    if (match.disputed) box.appendChild(el("p", { class: "ff-mine" }, "En disputa: lo resuelve quien organiza."));
    else if (!match.score && match.reports.length) box.appendChild(el("p", { class: "pt-note" }, "Falta confirmar."));

    consoleLines(box, match);
    if (match.canReport) reportForm(box, match);
    if (match.canRecord) {
      var organizer = el("div", {});
      if (match.canReport) organizer.appendChild(el("p", { class: "ff-mine" }, "Como organizador"));
      var read = scoreFields(organizer, match, match.score || {});
      button(organizer, match.score ? "Corregir resultado" : "Guardar resultado", function () {
        var score = read();
        if (!score) return say("Completá el marcador.");
        record(score);
      });
      box.appendChild(organizer);
    } else if (!match.canReport) {
      sideLine(box, match, "A");
      sideLine(box, match, "B");
      if (match.score) box.appendChild(el("p", { class: "pt-note" }, scoreText(match.score)));
    }
    reportList(box, match);
    return box;
  }

  // A moment, in the phone's own time.
  function momentText(iso) {
    return new Date(iso).toLocaleString("es-HN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  }

  // A day, read as that day wherever the phone is.
  function dayText(value) {
    var p = value.split("-").map(Number);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString("es-HN", { weekday: "long", day: "numeric", month: "long" });
  }

  // The day a round has to be played by. The organizer sets it; the two players agree the time.
  function deadline(box, view, matches, index) {
    var due = view.deadlines && view.deadlines[index];
    var pending = matches.some(function (m) { return !m.bye && !m.score; });
    if (due && pending) box.appendChild(el("p", { class: "pt-note" }, "Jueguen antes del " + dayText(due) + ". La hora la acuerdan entre ustedes."));
    if (!view.organizer || !pending) return;
    var input = el("input", { type: "date", id: "ff-due-" + (index + 1) });
    if (due) input.value = due;
    var line = el("div", { class: "ff-side ff-due" });
    line.appendChild(el("label", { for: input.id }, "Fecha límite"));
    line.appendChild(input);
    box.appendChild(line);
    button(box, "Guardar fecha", function () {
      act(async function () {
        var response = await call("POST", API + "/" + code + "/deadlines", { round: index + 1, dueOn: input.value || null });
        if (response.status !== 200) return failure(response);
        input.blur();
        await refresh();
        return input.value ? "Fecha guardada." : "Fecha quitada.";
      });
    });
  }

  function bracketCards(view) {
    view.rounds.forEach(function (matches, index) {
      var box = card(roundName(index, view.rounds.length));
      deadline(box, view, matches, index);
      matches.forEach(function (match) { box.appendChild(matchBox(match)); });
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
    var view = response.json;
    // A cancelled tournament asks nothing of the player.
    doc.getElementById("ff-gamertag").hidden = view.status === "CANCELLED" || operator;
    playerCard(view);
    if (view.status === "REGISTRATION") {
      if (view.organizer) registrationCards(view);
    } else if (view.rounds) {
      bracketCards(view);
    }
    if (view.organizer && (view.status === "REGISTRATION" || view.status === "PLAYING")) cancelCard();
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
    operator = root.UrbanoOperator ? await root.UrbanoOperator() : false;
    if (mine !== visit) return;
    doc.getElementById("ff-gamertag").hidden = operator;
    if (!code) return home();
    rootBox.replaceChildren();
    await refresh(mine);
    if (mine !== visit) return;
    timer = root.setInterval(function () { var chosen = Array.prototype.some.call(rootBox.querySelectorAll("input[type=file]"), function (i) { return i.files && i.files.length; });
      if (!busy && !chosen && !doc.hidden && !(doc.activeElement && doc.activeElement.tagName === "INPUT")) refresh(); }, POLL_MS);
  }

  var gamertagCard = root.FifaGamertagCard && root.FifaGamertagCard.mount(doc.getElementById("ff-gamertag"), {
    onSaved: function () { drawn = ""; if (code) refresh(); },
  });

  UrbanoAuth.attachSignInButton(doc.getElementById("btn-signin"), doc.getElementById("signin-status"), {
    accountLink: doc.getElementById("account-link"),
  });
  if (UrbanoAuth.onIdentityReset) Promise.resolve(UrbanoAuth.onIdentityReset(function () { visit++; stop(); drawn = ""; signedOut(); if (gamertagCard) gamertagCard.reload(); })).catch(function () {});
  Promise.resolve(UrbanoAuth.onIdentityChange(function () { if (gamertagCard) gamertagCard.reload(); start(); })).catch(function () {});
  start();
})(window);
