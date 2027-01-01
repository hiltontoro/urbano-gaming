// URBANO Gaming — Sala (Party Room) screen. ADR-038; rules in Product/Papelitos_Minigame.md (PR-1…PR-8).
// The room offers its games (Papelitos, Impostor, Pizarrazo, Confesiones, Pura Paja); each one's screens live in its own file.
//
// What this phone keeps, and why:
//   localStorage "urbano.party.v1": the seat credential per room code. It survives locking the phone, closing the tab and scanning the
//   QR again, so a person comes back to the same seat instead of joining as somebody new. It is removed as soon as the server says the
//   seat is no longer valid (room closed, removed, or moved to another device).
//   The one-time recovery code is never stored: it arrives in the address fragment (which browsers do not send to servers), is taken out
//   of the address bar immediately and is only sent in the body of the claim, after the person presses the button.
//
// Everything a person typed (names) reaches the page through textContent only (LG-2). Polling re-draws the member list only when it
// changed and never touches a form field (LG-3).
//
// The page carries its own words (ES default, EN) so it keeps working if the shared language module fails; the module only says which
// language was chosen.
(function (root) {
  "use strict";

  var doc = root.document;
  var STORE_KEY = "urbano.party.v1";
  var PREFILL_KEY = "urbano.party.prefillName";
  var MAX_SEATS = 5;
  var POLL_MS = 2500;
  var REQUEST_TIMEOUT_MS = 12000;
  var ACCOUNT_TIMEOUT_MS = 6000;
  var ROOM_CODE = /^[A-Z0-9]{6}$/;
  var RECOVERY_CODE = /^[A-Za-z0-9_-]{20,128}$/;

  // The room's games: what the header shows for each, and the name a link may ask for (?juego=).
  var GAMES = {
    PAPELITOS: { slug: "papelitos", mark: "/papelitos-mark.svg" },
    IMPOSTOR: { slug: "impostor", mark: "/impostor-mark.svg" },
    PIZARRAZO: { slug: "pizarrazo", mark: "/pizarrazo-mark.svg" },
    CONFESIONES: { slug: "confesiones", mark: "/confesiones-mark.svg" },
    PURA_PAJA: { slug: "pura-paja", mark: "/purapaja-mark.svg" }
  };

  var STRINGS = {
    es: {
      "head.any.page": "Minijuegos — URBANO Gaming",
      "head.any.title": "Minijuegos URBANO",
      "head.any.lead": "Juegos de grupo para jugar en persona, cada quien con su teléfono.",
      "head.PAPELITOS.page": "Papelitos — URBANO Gaming",
      "head.PAPELITOS.title": "URBANO Papelitos",
      "head.PAPELITOS.lead": "Describir, actuar y decir una sola palabra. Se juega en persona y en equipos, de 4 a 20 personas.",
      "head.IMPOSTOR.page": "Impostor — URBANO Gaming",
      "head.IMPOSTOR.title": "URBANO Impostor",
      "head.IMPOSTOR.lead": "Todos ven la misma palabra menos el impostor. Se juega en persona, hablando y votando, de 3 a 20 personas.",
      "head.PIZARRAZO.page": "Pizarrazo — URBANO Gaming",
      "head.PIZARRAZO.title": "URBANO Pizarrazo",
      "head.PIZARRAZO.lead": "Uno dibuja en su teléfono y su equipo adivina. Se juega en persona y en equipos, de 4 a 20 personas.",
      "head.CONFESIONES.page": "Confesiones — URBANO Gaming",
      "head.CONFESIONES.title": "URBANO Confesiones",
      "head.CONFESIONES.lead": "Yo nunca he… Cada «sí» te da una letra de PECADO. Se juega en persona, de 3 a 20 personas.",
      "head.PURA_PAJA.page": "Pura Paja — URBANO Gaming",
      "head.PURA_PAJA.title": "URBANO Pura Paja",
      "head.PURA_PAJA.lead": "Dos verdades y una mentira: ¿cuál es la pura paja? Se juega en persona, de 3 a 20 personas.",
      back: "← Volver al inicio",
      loading: "Cargando…",
      offline: "Sin conexión. Reintentando…",
      "join.title": "Unirme a una sala",
      "join.code": "Código de la sala",
      "join.submit": "Entrar",
      "name.label": "Tu nombre",
      "create.title": "Crear una sala",
      "create.lead": "Invitás a los demás y también podés jugar.",
      "create.submit": "Crear sala",
      "create.reveal": "Crear mi propia sala",
      "lost.summary": "¿Ya estabas en la sala?",
      "lost.body": "Si entraste con tu cuenta URBANO, volvé a entrar con ella. Si no, pedile a quien maneja la sala que toque ⋯ junto a tu nombre, elija «Devolver su lugar» y te pase el enlace.",
      "recover.title": "Recuperar tu lugar",
      "recover.body": "Este teléfono va a tomar tu lugar en la sala. El teléfono anterior deja de funcionar.",
      "recover.warning": "Este teléfono ya estuvo en una sala. Si es la misma, ese lugar se reemplaza por el tuyo.",
      "recover.submit": "Recuperar mi lugar",
      "recover.host": "Desde este teléfono se maneja esa sala. Abrí el enlace en el teléfono de la persona que perdió su lugar: si lo usaras acá, nadie podría manejar la sala.",
      cancel: "Cancelar",
      close: "Cerrar",
      "room.code": "Código de la sala",
      "room.invite": "Para invitar, pasales este enlace o que escriban el código en la página de la sala.",
      "room.inviteQr": "Para invitar, que escaneen este código con la cámara del teléfono, o pasales el enlace. También pueden escribir el código de la sala.",
      "qr.invite": "Código QR para entrar a la sala {code}",
      "qr.recovery": "Código QR para devolver su lugar a {name}",
      "room.copy": "Copiar enlace",
      "room.inviteShow": "Invitar a más personas",
      "room.inviteHide": "Ocultar la invitación",
      "room.copied": "Enlace copiado.",
      "room.copyManual": "No se pudo copiar solo. Mantené presionado el enlace para copiarlo.",
      "room.other": "Ir a otra sala",
      "room.close": "Cerrar la sala",
      "members.title": "En la sala ({n})",
      "badge.you": "Vos",
      "member.options": "Opciones de {name}",
      "member.recover": "Devolver su lugar",
      "member.makeHost": "Pasarle el control",
      "member.remove": "Sacar de la sala",
      "host.hint": "¿Alguien perdió su lugar? Tocá ⋯ junto a su nombre.",
      "games.wait": "Esperando que quien maneja la sala elija un juego.",
      "confirm.remove.title": "¿Sacar a {name}?",
      "confirm.remove.body": "Deja de estar en la sala. Puede volver a entrar con el código.",
      "confirm.remove.ok": "Sacar",
      "confirm.host.title": "¿Pasarle el control a {name}?",
      "confirm.host.body": "Vas a dejar de manejar la sala.",
      "confirm.host.ok": "Pasarle el control",
      "confirm.close.title": "¿Cerrar la sala?",
      "confirm.close.body": "Se borra todo para todos. No se puede deshacer.",
      "confirm.close.ok": "Cerrar la sala",
      "offer.title": "Devolver su lugar a {name}",
      "offer.body": "Pasale este enlace para que lo abra en el teléfono que va a usar. Sirve una sola vez y vence en 5 minutos.",
      "offer.bodyQr": "Que escanee este código con la cámara del teléfono que va a usar, o pasale el enlace. Sirve una sola vez y vence en 5 minutos.",
      "gone.lost": "Ya no estás en esa sala. Puede que se haya cerrado, que te hayan sacado o que tu lugar haya pasado a otro teléfono.",
      "gone.closed": "Cerraste la sala. Se borró todo.",
      "gone.moved": "Tu lugar en esta sala pasó a otro aparato.",
      "gone.return": "Traerlo de vuelta acá",
      "move.title": "Ya estás en esta sala",
      "move.body": "Estás como «{name}» en otro aparato o navegador. Si pasás tu lugar acá, el otro deja de funcionar. También podés entrar como otra persona, sin tu cuenta.",
      "move.ok": "Pasar mi lugar acá",
      "move.other": "Entrar como otra persona",
      "move.otherNamed": "Entrar como «{other}», otra persona",
      "move.nameOther": "Vas a entrar como otra persona, sin tu cuenta. Escribí su nombre y tocá Entrar.",
      "err.code": "Escribí el código de 6 letras o números.",
      "err.INVALID_NAME": "Escribí un nombre de 1 a 40 caracteres.",
      "err.NAME_NOT_ALLOWED": "Ese nombre no está permitido. Elegí otro.",
      "err.NAME_TAKEN": "Ese nombre ya está en la sala. Usá otro, o mirá «¿Ya estabas en la sala?».",
      "err.ROOM_NOT_FOUND": "No encontramos esa sala. Revisá el código.",
      "err.ROOM_FULL": "La sala está llena: ya hay 24 personas.",
      "err.ROOM_CLOSED": "Esa sala ya se cerró.",
      "err.MATCH_IN_PROGRESS.join": "La partida ya empezó. Vas a poder entrar cuando termine.",
      "err.MATCH_IN_PROGRESS": "No se puede hacer eso mientras hay una partida en curso.",
      "err.MATCH_ACTIVE": "No se puede sacar a alguien que está en la partida.",
      "err.NOT_HOST": "Solo quien maneja la sala puede hacer eso.",
      "err.UNKNOWN_MEMBER": "Esa persona ya no está en la sala.",
      "err.RECOVERY_INVALID": "Ese enlace ya no sirve: se usó, venció o fue reemplazado. Pedile otro a quien maneja la sala.",
      "err.INVALID_ACCOUNT_TOKEN": "Tu sesión de URBANO venció. Iniciá sesión de nuevo.",
      "err.PROFILE_INCOMPLETE": "Completá tu perfil de URBANO para entrar con tu cuenta.",
      "err.network": "No hay conexión. Probá de nuevo.",
      "err.UNEXPECTED": "Algo salió mal. Probá de nuevo."
    },
    en: {
      "head.any.page": "Party games — URBANO Gaming",
      "head.any.title": "URBANO party games",
      "head.any.lead": "Group games played in person, each one on their own phone.",
      "head.PAPELITOS.page": "Papelitos — URBANO Gaming",
      "head.PAPELITOS.title": "URBANO Papelitos",
      "head.PAPELITOS.lead": "Describe, act it out and say a single word. Played in person, in teams, by 4 to 20 people.",
      "head.IMPOSTOR.page": "Impostor — URBANO Gaming",
      "head.IMPOSTOR.title": "URBANO Impostor",
      "head.IMPOSTOR.lead": "Everyone sees the same word except the impostor. Played in person, talking and voting, by 3 to 20 people.",
      "head.PIZARRAZO.page": "Pizarrazo — URBANO Gaming",
      "head.PIZARRAZO.title": "URBANO Pizarrazo",
      "head.PIZARRAZO.lead": "One draws on their phone and their team guesses. Played in person, in teams, by 4 to 20 people.",
      "head.CONFESIONES.page": "Confesiones — URBANO Gaming",
      "head.CONFESIONES.title": "URBANO Confesiones",
      "head.CONFESIONES.lead": "Never have I ever… Every “yes” gives you a letter of PECADO. Played in person, by 3 to 20 people.",
      "head.PURA_PAJA.page": "Pura Paja — URBANO Gaming",
      "head.PURA_PAJA.title": "URBANO Pura Paja",
      "head.PURA_PAJA.lead": "Two truths and a lie: which one is the tall tale? Played in person, by 3 to 20 people.",
      back: "← Back to home",
      loading: "Loading…",
      offline: "No connection. Retrying…",
      "join.title": "Join a room",
      "join.code": "Room code",
      "join.submit": "Join",
      "name.label": "Your name",
      "create.title": "Create a room",
      "create.lead": "You invite the others, and you can play too.",
      "create.submit": "Create room",
      "create.reveal": "Create my own room",
      "lost.summary": "Were you already in the room?",
      "lost.body": "If you joined with your URBANO account, sign in with it and join again. If not, ask the person running the room to tap ⋯ next to your name, choose “Give their seat back” and send you the link.",
      "recover.title": "Get your seat back",
      "recover.body": "This phone will take your seat in the room. The previous phone stops working.",
      "recover.warning": "This phone has been in a room before. If it is this one, that seat is replaced by yours.",
      "recover.submit": "Get my seat back",
      "recover.host": "That room is run from this phone. Open the link on the phone of the person who lost their seat: using it here would leave nobody running the room.",
      cancel: "Cancel",
      close: "Close",
      "room.code": "Room code",
      "room.invite": "To invite people, send them this link or have them type the code on the room page.",
      "room.inviteQr": "To invite people, have them scan this with their phone camera, or send them the link. They can also type the room code.",
      "qr.invite": "QR code to join room {code}",
      "qr.recovery": "QR code to give {name} their seat back",
      "room.copy": "Copy link",
      "room.inviteShow": "Invite more people",
      "room.inviteHide": "Hide the invitation",
      "room.copied": "Link copied.",
      "room.copyManual": "Could not copy it for you. Press and hold the link to copy it.",
      "room.other": "Go to another room",
      "room.close": "Close the room",
      "members.title": "In the room ({n})",
      "badge.you": "You",
      "member.options": "Options for {name}",
      "member.recover": "Give their seat back",
      "member.makeHost": "Hand over the controls",
      "member.remove": "Remove from the room",
      "host.hint": "Did someone lose their seat? Tap ⋯ next to their name.",
      "games.wait": "Waiting for the person running the room to choose a game.",
      "confirm.remove.title": "Remove {name}?",
      "confirm.remove.body": "They leave the room. They can join again with the code.",
      "confirm.remove.ok": "Remove",
      "confirm.host.title": "Hand the controls to {name}?",
      "confirm.host.body": "You will stop running the room.",
      "confirm.host.ok": "Hand over",
      "confirm.close.title": "Close the room?",
      "confirm.close.body": "Everything is erased for everybody. This cannot be undone.",
      "confirm.close.ok": "Close the room",
      "offer.title": "Give {name} their seat back",
      "offer.body": "Send them this link to open on the phone they will use. It works once and expires in 5 minutes.",
      "offer.bodyQr": "Have them scan this with the camera of the phone they will use, or send them the link. It works once and expires in 5 minutes.",
      "gone.lost": "You are no longer in that room. It may have been closed, you may have been removed, or your seat may have moved to another phone.",
      "gone.closed": "You closed the room. Everything was erased.",
      "gone.moved": "Your seat in this room moved to another device.",
      "gone.return": "Bring it back here",
      "move.title": "You are already in this room",
      "move.body": "You are in it as “{name}” on another device or browser. If you move your seat here, the other one stops working. You can also join as someone else, without your account.",
      "move.ok": "Move my seat here",
      "move.other": "Join as someone else",
      "move.otherNamed": "Join as “{other}”, another person",
      "move.nameOther": "You will join as someone else, without your account. Type their name and tap Join.",
      "err.code": "Type the 6-character room code.",
      "err.INVALID_NAME": "Type a name of 1 to 40 characters.",
      "err.NAME_NOT_ALLOWED": "That name is not allowed. Choose another one.",
      "err.NAME_TAKEN": "That name is already in the room. Use another one, or see “Were you already in the room?”.",
      "err.ROOM_NOT_FOUND": "We could not find that room. Check the code.",
      "err.ROOM_FULL": "The room is full: there are already 24 people.",
      "err.ROOM_CLOSED": "That room has already closed.",
      "err.MATCH_IN_PROGRESS.join": "The game has already started. You can join when it ends.",
      "err.MATCH_IN_PROGRESS": "That cannot be done while a game is being played.",
      "err.MATCH_ACTIVE": "Someone who is in the game cannot be removed.",
      "err.NOT_HOST": "Only the person running the room can do that.",
      "err.UNKNOWN_MEMBER": "That person is no longer in the room.",
      "err.RECOVERY_INVALID": "That link no longer works: it was used, it expired or it was replaced. Ask the person running the room for another one.",
      "err.INVALID_ACCOUNT_TOKEN": "Your URBANO session expired. Sign in again.",
      "err.PROFILE_INCOMPLETE": "Complete your URBANO profile to join with your account.",
      "err.network": "No connection. Try again.",
      "err.UNEXPECTED": "Something went wrong. Try again."
    }
  };

  var state = {
    view: "loading",
    code: null, // the room this page is in
    token: null, // this phone's seat credential for it
    room: null,
    drawn: "", // what the member list currently shows
    epoch: 0, // bumped by every command, so an older poll cannot undo it
    openMenu: null, // member id whose options are open
    noticeKey: null,
    recovery: null, // one-time code waiting for the person to press the button
    dialog: null,
    busy: false,
    phase: null, // "SETUP", "PLAYING" or "FINISHED" while the room has a game to show; the game itself belongs to its own file
    wanted: null, // the game the link asked for, shown while the room is not playing one
    inviteOpen: false,
    accountName: null, // the signed-in person's own name, so a prefilled field is not read as somebody else's
    guestCode: null, // the room where the next "Entrar" joins as somebody else, without the account
    lostCode: null // the room whose seat moved to another device, for "bring it back"
  };
  var memoryStore = null;
  var sync = null;
  var game = null;

  // ---- words -------------------------------------------------------------

  function lang() {
    var module = root.UrbanoI18n;
    var chosen = module && typeof module.getLang === "function" ? module.getLang() : "es";
    return STRINGS[chosen] ? chosen : "es";
  }

  function t(key, vars) {
    var text = STRINGS[lang()][key];
    if (text === undefined) text = STRINGS.es[key];
    return text.replace(/\{(\w+)\}/g, function (whole, name) {
      return vars && vars[name] !== undefined ? String(vars[name]) : whole;
    });
  }

  // ---- small DOM helpers -------------------------------------------------

  function $(id) {
    return doc.getElementById(id);
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, onClick) {
    var node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function setHidden(id, hidden) {
    $(id).hidden = hidden;
  }

  // ---- what this phone remembers ----------------------------------------

  function loadStore() {
    try {
      var raw = root.localStorage.getItem(STORE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.seats === "object" && parsed.seats !== null) return parsed;
      }
    } catch (err) {
      // storage blocked or damaged: this page still works, it just will not survive a reload
    }
    return memoryStore || { current: null, seats: {} };
  }

  function saveStore(store) {
    memoryStore = store;
    try {
      root.localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch (err) {
      // see loadStore
    }
  }

  function seatFor(code) {
    var seats = loadStore().seats;
    return Object.prototype.hasOwnProperty.call(seats, code) ? seats[code] : null;
  }

  function keepSeat(code, token) {
    var store = loadStore();
    store.seats[code] = { token: token, at: Date.now() };
    store.current = code;
    Object.keys(store.seats)
      .sort(function (a, b) {
        return store.seats[b].at - store.seats[a].at;
      })
      .slice(MAX_SEATS)
      .forEach(function (old) {
        delete store.seats[old];
      });
    saveStore(store);
  }

  /** Forgets a seat only if it is still the credential that failed: another tab may have just replaced it. */
  function dropSeat(code, token) {
    var store = loadStore();
    if (store.seats[code] && store.seats[code].token === token) delete store.seats[code];
    if (store.current === code) store.current = null;
    saveStore(store);
  }

  function leaveCurrent() {
    var store = loadStore();
    store.current = null;
    saveStore(store);
  }

  // ---- addresses ---------------------------------------------------------

  function normalizeCode(raw) {
    return String(raw || "").replace(/\s+/g, "").toUpperCase();
  }

  function inviteLink(code) {
    return root.location.origin + "/sala.html?sala=" + encodeURIComponent(code);
  }

  function recoveryLink(recoveryCode) {
    return root.location.origin + "/sala.html#recuperar=" + encodeURIComponent(recoveryCode) +
      "&sala=" + encodeURIComponent(state.room.code);
  }

  function showAddress(code) {
    var query = [];
    if (state.wanted) query.push("juego=" + GAMES[state.wanted].slug);
    if (code) query.push("sala=" + encodeURIComponent(code));
    try {
      root.history.replaceState(null, "", "/sala.html" + (query.length ? "?" + query.join("&") : ""));
    } catch (err) {
      // the address is a convenience only
    }
  }

  var recoveryRoom = null; // the room a recovery link is for, when the link says
  var claimHeld = false; // true while this phone may be that room's host

  /** Reads a recovery code from the fragment and takes it out of the address bar before anything else runs. */
  function takeRecoveryCode() {
    var match = /^#recuperar=([^&]*)(?:&sala=([^&]*))?$/.exec(root.location.hash || "");
    if (!match) return null;
    recoveryRoom = ROOM_CODE.test(match[2] || "") ? match[2] : null;
    try {
      root.history.replaceState(null, "", root.location.pathname + root.location.search);
    } catch (err) {
      root.location.hash = "";
    }
    return RECOVERY_CODE.test(match[1]) ? match[1] : "";
  }

  function takePrefillName() {
    try {
      var name = root.sessionStorage.getItem(PREFILL_KEY);
      root.sessionStorage.removeItem(PREFILL_KEY);
      return name || "";
    } catch (err) {
      return "";
    }
  }

  // ---- server ------------------------------------------------------------

  function request(method, path, options) {
    var opts = options || {};
    var headers = {};
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers["X-Party-Token"] = opts.token;
    if (opts.account) headers.Authorization = "Bearer " + opts.account;
    var abort = typeof root.AbortController === "function" ? new root.AbortController() : null;
    var timer = abort ? root.setTimeout(function () { abort.abort(); }, REQUEST_TIMEOUT_MS) : null;
    var done = function (result) {
      if (timer !== null) root.clearTimeout(timer);
      return result;
    };
    return root
      .fetch(path, {
        method: method,
        headers: headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
        signal: abort ? abort.signal : undefined
      })
      .then(function (response) {
        return response.json().then(
          function (json) { return done({ status: response.status, json: json }); },
          function () { return done({ status: response.status, json: null }); }
        );
      })
      .catch(function () {
        return done({ status: 0, json: null });
      });
  }

  function errorKey(result, context) {
    if (result.status === 0) return "err.network";
    var code = result.json && typeof result.json.error === "string" ? result.json.error : "";
    if (context && STRINGS.es["err." + code + "." + context]) return "err." + code + "." + context;
    return Object.prototype.hasOwnProperty.call(STRINGS.es, "err." + code) ? "err." + code : "err.UNEXPECTED";
  }

  /** The signed-in person's URBANO token, or null. Never keeps a guest waiting if sign-in is slow or broken. */
  function accountToken() {
    if (typeof UrbanoAuth === "undefined" || typeof UrbanoAuth.getAccessToken !== "function") return Promise.resolve(null);
    var slow = new Promise(function (resolve) {
      root.setTimeout(function () { resolve(null); }, ACCOUNT_TIMEOUT_MS);
    });
    var token = Promise.resolve()
      .then(function () { return UrbanoAuth.getAccessToken(); })
      .then(function (value) { return value || null; }, function () { return null; });
    return Promise.race([token, slow]);
  }

  // ---- drawing -----------------------------------------------------------

  function setNotice(key) {
    state.noticeKey = key;
    var node = $("sala-notice");
    node.textContent = key ? t(key) : "";
    node.hidden = !key;
    // "Bring it back" belongs to its message: any other message takes it away.
    if (key !== "gone.moved") setHidden("btn-return", true);
  }

  function setOffline(offline) {
    setHidden("sala-offline", !offline);
  }

  function show(view) {
    var changed = view !== state.view;
    state.view = view;
    ["loading", "entry", "recover", "room"].forEach(function (name) {
      setHidden("view-" + name, name !== view);
    });
    // Inside a room the game's header shrinks to one line, so the code and the turn stay on top.
    $("sala-game").classList.toggle("sala-game--compact", view === "room");
    setHidden("sala-back", view !== "entry"); // the way out is offered at the door, never in the middle of a game
    drawHeader();
    // A new screen starts at its top, wherever the button that led here was.
    if (changed && doc.documentElement) doc.documentElement.scrollTop = 0;
  }

  /** The game the room has on (being set up, played or just finished), else the one the link asked for. */
  function currentGame() {
    var match = state.view === "room" && state.room ? state.room.match : null;
    if (match && GAMES[match.game] && (match.status === "SETUP" || match.status === "PLAYING" || match.status === "FINISHED")) {
      return match.game;
    }
    return state.wanted;
  }

  function drawHeader() {
    var game = currentGame();
    var mark = game ? GAMES[game].mark : "/urbano-mark.svg";
    var words = "head." + (game || "any");
    if ($("sala-mark").getAttribute("src") !== mark) $("sala-mark").setAttribute("src", mark);
    $("sala-title").textContent = t(words + ".title");
    $("sala-lead").textContent = t(words + ".lead");
    doc.title = t(words + ".page");
    $("games").setAttribute("data-current", game || ""); // the game that is on goes first
    if (root.UrbanoReglas) root.UrbanoReglas.header(game, state.view === "entry"); // its rules, one tap away
  }

  /** The words written in the page itself. Dynamic parts are drawn by renderRoom and renderDialog. */
  function translatePage() {
    var nodes = doc.querySelectorAll("[data-sala]");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-sala"));
  }

  function renderRoom() {
    var room = state.room;
    if (!room) return;
    var focused = doc.activeElement && doc.activeElement.getAttribute && doc.activeElement.getAttribute("data-focus");
    $("room-code").textContent = room.code;
    $("room-link").textContent = inviteLink(room.code);
    var scannable = drawQr("room-qr", inviteLink(room.code), t("qr.invite", { code: room.code }));
    var invite = $("invite-hint");
    invite.setAttribute("data-sala", scannable ? "room.inviteQr" : "room.invite");
    invite.textContent = t(invite.getAttribute("data-sala"));
    $("members-title").textContent = t("members.title", { n: room.members.length });

    var list = $("members");
    list.textContent = "";
    room.members.forEach(function (member) {
      var item = el("li");
      var row = el("div", "sala-member-row");
      row.appendChild(el("span", "sala-member-name", member.displayName));
      if (member.isYou) row.appendChild(el("span", "sala-badge sala-badge--you", t("badge.you")));
      var open = state.openMenu === member.id;
      if (room.you.isHost && !member.isYou) {
        var more = button("sala-more", "⋯", function () {
          state.openMenu = open ? null : member.id;
          renderRoom();
        });
        more.setAttribute("aria-label", t("member.options", { name: member.displayName }));
        more.setAttribute("aria-expanded", String(open));
        more.setAttribute("data-focus", "more:" + member.id);
        row.appendChild(more);
      }
      item.appendChild(row);
      if (room.you.isHost && !member.isYou && open) {
        var actions = el("div", "sala-actions");
        [
          ["recover", "member.recover", offerSeat],
          ["host", "member.makeHost", confirmMakeHost],
          ["remove", "member.remove", confirmRemove]
        ].forEach(function (entry) {
          var action = button("", t(entry[1]), function () { entry[2](member); });
          action.setAttribute("data-action", entry[0]);
          action.setAttribute("data-focus", entry[0] + ":" + member.id);
          actions.appendChild(action);
        });
        item.appendChild(actions);
      }
      list.appendChild(item);
    });

    setHidden("host-hint", !(room.you.isHost && room.members.length > 1));
    setHidden("btn-close-room", !room.you.isHost);
    arrange(room);

    if (focused) {
      var again = list.querySelector('[data-focus="' + focused + '"]');
      if (again) again.focus();
    }
  }

  /** A game being set up or played goes first. The invitation steps aside, and is not offered once nobody can come in. */
  function arrange(room) {
    var status = room.match ? room.match.status : null;
    var phase = status === "SETUP" || status === "PLAYING" || status === "FINISHED" ? status : null;
    var moved = phase !== null && phase !== state.phase; // a game was set up, began or ended
    if (phase !== state.phase) state.inviteOpen = false;
    state.phase = phase;

    drawHeader();
    var area = $("games");
    var before = $(phase ? "invite-card" : "room-actions");
    if (area.nextElementSibling !== before) $("view-room").insertBefore(area, before);
    // one line for who waits: with no game on, only who runs the room can choose one
    setHidden("games-wait", room.you.isHost || phase !== null);

    setHidden("invite-card", phase === "PLAYING");
    // Between games people may still be invited: the invitation folds away, one touch from sight.
    var folds = phase === "SETUP" || phase === "FINISHED";
    setHidden("invite-body", folds && !state.inviteOpen);
    var toggle = $("btn-invite");
    toggle.hidden = !folds;
    toggle.textContent = t(state.inviteOpen ? "room.inviteHide" : "room.inviteShow");
    toggle.setAttribute("aria-expanded", String(state.inviteOpen));
    if (moved && state.view === "room" && area.scrollIntoView) area.scrollIntoView();
  }

  /** Draws the room and lets the game catch up; the promise is the game's own read. */
  function applyRoom(room) {
    state.room = room;
    var next = JSON.stringify(room);
    if (next !== state.drawn) {
      state.drawn = next;
      renderRoom();
    }
    if (state.view !== "room") show("room");
    return game ? game.sync(state.token, room) : Promise.resolve();
  }

  // ---- QR codes ----------------------------------------------------------

  var SVG_NS = "http://www.w3.org/2000/svg";
  var QR_MARGIN = 4; // the white squares a camera needs around the code

  /** The code as a picture, or null when it cannot be made: the link and the room code are still there. */
  function qrPicture(text) {
    if (typeof root.qrcode !== "function") return null;
    var qr, count;
    try {
      qr = root.qrcode(0, "M"); // 0: the smallest size that holds the text
      qr.addData(text);
      qr.make();
      count = qr.getModuleCount();
    } catch (err) {
      return null;
    }
    var size = count + QR_MARGIN * 2;
    var dark = "";
    for (var row = 0; row < count; row++) {
      for (var col = 0; col < count; col++) {
        if (qr.isDark(row, col)) dark += "M" + (col + QR_MARGIN) + " " + (row + QR_MARGIN) + "h1v1h-1z";
      }
    }
    var svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("aria-hidden", "true");
    var paper = doc.createElementNS(SVG_NS, "rect");
    paper.setAttribute("width", String(size));
    paper.setAttribute("height", String(size));
    paper.setAttribute("fill", "#fff"); // always dark on white, whatever the theme
    var ink = doc.createElementNS(SVG_NS, "path");
    ink.setAttribute("d", dark);
    ink.setAttribute("fill", "#000");
    svg.appendChild(paper);
    svg.appendChild(ink);
    return svg;
  }

  /** Shows `text` as a QR code in the element, or empties it when there is no text. Returns whether one is showing. */
  function drawQr(id, text, label) {
    var node = $(id);
    if (node.qrText !== text) {
      node.qrText = text; // kept in the script only, so that a poll does not redraw the same picture
      node.textContent = "";
      var picture = text ? qrPicture(text) : null;
      if (picture) node.appendChild(picture);
    }
    var drawn = !!node.firstChild;
    node.hidden = !drawn;
    if (drawn) node.setAttribute("aria-label", label);
    else node.removeAttribute("aria-label");
    return drawn;
  }

  // ---- dialog ------------------------------------------------------------

  var dialogReturnFocus = null;

  function renderDialog() {
    var dialog = state.dialog;
    if (!dialog) return;
    var words = dialog.translate || t; // a game asks its questions in its own words
    $("dialog-title").textContent = words(dialog.title, dialog.vars);
    var scannable = drawQr("dialog-qr", dialog.link || "", dialog.link ? t("qr.recovery", dialog.vars) : "");
    $("room-qr").classList.toggle("sala-qr--behind", scannable); // one code for the camera to find, not two
    $("dialog-body").textContent = words(scannable && dialog.bodyQr ? dialog.bodyQr : dialog.body, dialog.vars);
    $("dialog-link").textContent = dialog.link || "";
    setHidden("dialog-link", !dialog.link);
    $("dialog-status").textContent = dialog.status ? t(dialog.status) : "";
    setHidden("dialog-status", !dialog.status);
    $("dialog-confirm").textContent = words(dialog.ok);
    $("dialog-alt").textContent = dialog.alt ? words(dialog.alt, dialog.vars) : "";
    setHidden("dialog-alt", !dialog.alt);
    $("dialog-cancel").textContent = t(dialog.link ? "close" : "cancel");
  }

  function openDialog(dialog) {
    dialogReturnFocus = doc.activeElement;
    state.dialog = dialog;
    renderDialog();
    setHidden("dialog", false);
    $("dialog-cancel").focus();
  }

  function closeDialog() {
    if (!state.dialog) return;
    state.dialog = null;
    setHidden("dialog", true);
    $("dialog-link").textContent = ""; // a recovery link does not stay in the page,
    drawQr("dialog-qr", "", ""); // and neither does its picture
    $("room-qr").classList.remove("sala-qr--behind");
    if (dialogReturnFocus && doc.contains(dialogReturnFocus)) dialogReturnFocus.focus();
    dialogReturnFocus = null;
  }

  // ---- copying -----------------------------------------------------------

  function copyText(text) {
    var clipboard = root.navigator && root.navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== "function") return Promise.resolve(false);
    return clipboard.writeText(text).then(
      function () { return true; },
      function () { return false; }
    );
  }

  // ---- moving between views ----------------------------------------------

  function stopSync() {
    if (sync) sync.stop();
  }

  function startSync() {
    if (sync) sync.start();
  }

  function forgetRoomState() {
    stopSync();
    closeDialog();
    state.code = null;
    state.token = null;
    state.room = null;
    state.drawn = "";
    state.openMenu = null;
    state.phase = null;
    state.inviteOpen = false;
    state.epoch += 1;
    setOffline(false);
    if (game) game.reset();
  }

  function showEntry(code, noticeKey) {
    forgetRoomState();
    state.guestCode = null;
    state.lostCode = null;
    var invited = ROOM_CODE.test(code || "");
    if (invited) $("join-code").value = code;
    // Arriving through a link or QR, joining is the only thing to do; creating stays one tap away.
    setHidden("form-create", invited);
    setHidden("btn-show-create", !invited);
    showAddress(invited ? code : null);
    setNotice(noticeKey || null);
    show("entry");
  }

  function enterRoom(token, room) {
    stopSync();
    keepSeat(room.code, token);
    state.code = room.code;
    state.token = token;
    state.openMenu = null;
    state.drawn = "";
    state.epoch += 1;
    setNotice(null);
    setOffline(false);
    setHidden("copy-status", true);
    showAddress(room.code);
    applyRoom(room);
    startSync();
  }

  /** The seat stopped being valid: use the one another tab may have saved, or leave. */
  function seatLost(failedToken) {
    var code = state.code;
    var seat = seatFor(code);
    if (seat && seat.token !== failedToken) {
      state.token = seat.token;
      return;
    }
    dropSeat(code, failedToken);
    if (game) game.discard();
    showEntry(null, "gone.lost");
    $("join-code").value = code;
    explainLoss(code);
  }

  /** The seat this account already holds in that room, or null — also when the question cannot be answered. */
  function seatElsewhere(code, account) {
    return request("POST", "/api/party/rooms/" + code + "/seat", { account: account }).then(function (result) {
      return (result.status === 200 && result.json && result.json.seat) || null;
    });
  }

  /** A signed-in person who was cut off hears it when the seat simply moved, and can bring it back. */
  function explainLoss(code) {
    var epoch = state.epoch;
    return accountToken().then(function (account) {
      if (!account) return undefined;
      return seatElsewhere(code, account).then(function (seat) {
        // They may have moved on while the answer travelled.
        if (!seat || state.epoch !== epoch || state.view !== "entry" || state.busy || state.dialog) return;
        state.lostCode = code;
        if (!$("join-code").value) $("join-code").value = code;
        setNotice("gone.moved");
        setHidden("btn-return", false);
      });
    });
  }

  /** Comes back to a seat this phone already holds. Never creates a second one, not even without connection. */
  function resume(code, token) {
    forgetRoomState();
    state.code = code;
    state.token = token;
    setNotice(null);
    show("loading");
    return request("GET", "/api/party/room", { token: token }).then(function (result) {
      if (state.token !== token) return "superseded";
      if (result.status === 200) {
        enterRoom(token, result.json.room);
        return "in";
      }
      if (result.status === 401) {
        dropSeat(code, token);
        if (game) game.discard(); // LG-10: nothing half typed outlives the room
        return "gone";
      }
      setOffline(true);
      startSync();
      return "waiting";
    });
  }

  function poll() {
    var token = state.token;
    if (!token) return Promise.resolve();
    var epoch = state.epoch;
    return request("GET", "/api/party/room", { token: token }).then(function (result) {
      if (token !== state.token || epoch !== state.epoch) return;
      if (result.status === 200) {
        setOffline(false);
        if (state.view !== "room") {
          keepSeat(state.code, token);
          showAddress(state.code);
        }
        return applyRoom(result.json.room);
      } else if (result.status === 401) {
        seatLost(token);
      } else {
        setOffline(true);
      }
    });
  }

  // ---- commands ----------------------------------------------------------

  /** One command at a time: a second tap while the first is travelling does nothing. */
  function once(buttonId, run) {
    if (state.busy) return Promise.resolve();
    state.busy = true;
    var node = buttonId ? $(buttonId) : null;
    if (node) node.disabled = true;
    var release = function () {
      state.busy = false;
      if (node) node.disabled = false;
    };
    return Promise.resolve()
      .then(run)
      .then(release, function (err) {
        release();
        if (root.console) root.console.error("Sala: action failed", err && err.name);
        setNotice("err.UNEXPECTED");
      });
  }

  function sendJoin(code, name, account) {
    return request("POST", "/api/party/rooms/" + code + "/join", { body: { displayName: name }, account: account }).then(
      function (result) {
        if (result.status === 201) return enterRoom(result.json.token, result.json.room);
        setNotice(errorKey(result, "join"));
        if (result.json && result.json.error === "NAME_TAKEN") $("lost-help").open = true;
      }
    );
  }

  /**
   * The account already has a seat in that room, on another device. Move it here, or join as somebody else without the
   * account (the account keeps the seat it has). A name typed that is neither the seat's nor the account's own is taken
   * to be that somebody's.
   */
  function askToMove(code, name, account, seatName) {
    var same = function (other) {
      return !!other && other.trim().toLowerCase() === name.toLowerCase();
    };
    var other = name && !same(seatName) && !same(state.accountName) ? name : "";
    openDialog({
      title: "move.title",
      body: "move.body",
      ok: "move.ok",
      alt: other ? "move.otherNamed" : "move.other",
      vars: { name: seatName, other: other },
      onConfirm: function () {
        closeDialog();
        once("btn-join", function () {
          setNotice(null);
          return sendJoin(code, name, account);
        });
      },
      onAlt: function () {
        closeDialog();
        state.guestCode = code;
        if (other) {
          once("btn-join", function () {
            setNotice(null);
            return sendJoin(code, other, null);
          });
          return;
        }
        $("join-name").value = "";
        $("join-name").focus();
        setNotice("move.nameOther");
      }
    });
  }

  function submitJoin() {
    return once("btn-join", function () {
      var code = normalizeCode($("join-code").value);
      var name = $("join-name").value.trim();
      if (!ROOM_CODE.test(code)) return setNotice("err.code");
      setNotice(null);

      var join = function () {
        if (state.guestCode === code) return name ? sendJoin(code, name, null) : setNotice("err.INVALID_NAME");
        return accountToken().then(function (account) {
          if (!name && !account) return setNotice("err.INVALID_NAME");
          if (!account) return sendJoin(code, name, null);
          // Joining again with the same account moves the seat here and cuts the other device off: ask first.
          return seatElsewhere(code, account).then(function (seat) {
            if (seat) return askToMove(code, name, account, seat.displayName);
            return sendJoin(code, name, account);
          });
        });
      };

      var seat = seatFor(code);
      if (!seat) return join();
      return resume(code, seat.token).then(function (outcome) {
        if (outcome !== "gone") return undefined;
        showEntry(code, null);
        return join();
      });
    });
  }

  function submitCreate() {
    return once("btn-create", function () {
      var name = $("create-name").value.trim();
      setNotice(null);
      return accountToken().then(function (account) {
        if (!name && !account) return setNotice("err.INVALID_NAME");
        return request("POST", "/api/party/rooms", { body: { displayName: name }, account: account }).then(function (result) {
          if (result.status === 201) return enterRoom(result.json.token, result.json.room);
          setNotice(errorKey(result));
        });
      });
    });
  }

  /** A host command that answers with the room. */
  function hostCommand(method, path, body) {
    return once(null, function () {
      var token = state.token;
      state.epoch += 1;
      setNotice(null);
      return request(method, path, { token: token, body: body }).then(function (result) {
        if (token !== state.token) return;
        state.epoch += 1;
        state.openMenu = null;
        state.drawn = "";
        if (result.status === 200) return applyRoom(result.json.room);
        if (result.status === 401) return seatLost(token);
        setNotice(errorKey(result));
        renderRoom();
      });
    });
  }

  function confirmRemove(member) {
    openDialog({
      title: "confirm.remove.title",
      body: "confirm.remove.body",
      ok: "confirm.remove.ok",
      vars: { name: member.displayName },
      onConfirm: function () {
        closeDialog();
        hostCommand("DELETE", "/api/party/room/members/" + encodeURIComponent(member.id));
      }
    });
  }

  function confirmMakeHost(member) {
    openDialog({
      title: "confirm.host.title",
      body: "confirm.host.body",
      ok: "confirm.host.ok",
      vars: { name: member.displayName },
      onConfirm: function () {
        closeDialog();
        hostCommand("POST", "/api/party/room/host", { memberId: member.id });
      }
    });
  }

  /** PR-6: the host gets a one-time link for a member; the host never receives that member's credential. */
  function offerSeat(member) {
    return once(null, function () {
      var token = state.token;
      setNotice(null);
      return request("POST", "/api/party/room/members/" + encodeURIComponent(member.id) + "/seat", { token: token }).then(
        function (result) {
          if (token !== state.token) return;
          if (result.status === 401) return seatLost(token);
          if (result.status !== 201) return setNotice(errorKey(result));
          var link = recoveryLink(result.json.recoveryCode);
          state.openMenu = null;
          renderRoom();
          var more = $("members").querySelector('[data-focus="more:' + member.id + '"]');
          if (more) more.focus();
          openDialog({
            title: "offer.title",
            body: "offer.body",
            bodyQr: "offer.bodyQr",
            ok: "room.copy",
            vars: { name: member.displayName },
            link: link,
            onConfirm: function () {
              var dialog = state.dialog;
              copyText(link).then(function (copied) {
                if (state.dialog !== dialog) return;
                dialog.status = copied ? "room.copied" : "room.copyManual";
                renderDialog();
              });
            }
          });
        }
      );
    });
  }

  function confirmCloseRoom() {
    openDialog({
      title: "confirm.close.title",
      body: "confirm.close.body",
      ok: "confirm.close.ok",
      onConfirm: function () {
        closeDialog();
        once("btn-close-room", function () {
          var token = state.token;
          var code = state.code;
          state.epoch += 1;
          return request("DELETE", "/api/party/room", { token: token }).then(function (result) {
            if (token !== state.token) return;
            if (result.status === 200) {
              dropSeat(code, token);
              if (game) game.discard();
              return showEntry(null, "gone.closed");
            }
            if (result.status === 401) return seatLost(token);
            setNotice(errorKey(result));
          });
        });
      }
    });
  }

  function showRecover(recoveryCode) {
    forgetRoomState();
    state.recovery = recoveryCode;
    setNotice(null);
    setHidden("recover-warning", Object.keys(loadStore().seats).length === 0);
    setHidden("recover-host", true);
    setHidden("recover-body", false);
    setHidden("btn-claim", false);
    show("recover");
    guardHostPhone(recoveryCode);
  }

  /**
   * A host who opens, on their own phone, the link meant for somebody else would take that seat and leave the room with
   * no host. When this phone holds a seat in the link's room, the server is asked who it is before the button is offered.
   */
  function guardHostPhone(recoveryCode) {
    var seat = recoveryRoom ? seatFor(recoveryRoom) : null;
    claimHeld = !!seat;
    if (!seat) return;
    setHidden("btn-claim", true);
    request("GET", "/api/party/room", { token: seat.token }).then(function (result) {
      if (state.recovery !== recoveryCode) return;
      if (result.status === 200 && result.json.room.you.isHost) {
        setHidden("recover-warning", true);
        setHidden("recover-body", true);
        setHidden("recover-host", false);
        return;
      }
      claimHeld = false;
      setHidden("btn-claim", false);
    });
  }

  function claim() {
    return once("btn-claim", function () {
      var recoveryCode = state.recovery;
      if (!recoveryCode || claimHeld) return;
      setNotice(null);
      return request("POST", "/api/party/seats/claim", { body: { recoveryCode: recoveryCode } }).then(function (result) {
        if (result.status === 201) {
          state.recovery = null;
          return enterRoom(result.json.token, result.json.room);
        }
        if (result.json && result.json.error === "RECOVERY_INVALID") {
          state.recovery = null;
          showEntry(null, "err.RECOVERY_INVALID");
          $("lost-help").open = true;
          return;
        }
        setNotice(errorKey(result));
      });
    });
  }

  /** Where to start: the room in the address, else the room this phone was last in, else the entry screen. */
  function start(linkCode) {
    var store = loadStore();
    var code = ROOM_CODE.test(linkCode) ? linkCode : store.current;
    var seat = code ? seatFor(code) : null;
    if (!seat) {
      showEntry(code && ROOM_CODE.test(linkCode) ? code : null, null);
      return Promise.resolve();
    }
    return resume(code, seat.token).then(function (outcome) {
      if (outcome !== "gone") return;
      showEntry(ROOM_CODE.test(linkCode) ? code : null, "gone.lost");
      explainLoss(code);
    });
  }

  function handleRecovery(recoveryCode) {
    if (recoveryCode === null) return false;
    if (recoveryCode === "") showEntry(null, "err.RECOVERY_INVALID");
    else showRecover(recoveryCode);
    return true;
  }

  function prefillNames(name) {
    if (!name) return;
    ["join-name", "create-name"].forEach(function (id) {
      var input = $(id);
      if (!input.value && doc.activeElement !== input) input.value = name.slice(0, 40);
    });
  }

  function wire() {
    $("form-join").addEventListener("submit", function (event) {
      event.preventDefault();
      submitJoin();
    });
    $("form-create").addEventListener("submit", function (event) {
      event.preventDefault();
      submitCreate();
    });
    $("btn-show-create").addEventListener("click", function () {
      setHidden("form-create", false);
      setHidden("btn-show-create", true);
      $("create-name").focus();
    });
    $("btn-return").addEventListener("click", function () {
      var code = state.lostCode;
      if (!code) return;
      once("btn-return", function () {
        return accountToken().then(function (account) {
          if (!account) return setNotice("err.INVALID_ACCOUNT_TOKEN");
          setNotice(null);
          return sendJoin(code, "", account);
        });
      });
    });
    $("btn-claim").addEventListener("click", claim);
    $("btn-claim-cancel").addEventListener("click", function () {
      state.recovery = null;
      start("");
    });
    $("btn-copy").addEventListener("click", function () {
      if (!state.room) return;
      copyText(inviteLink(state.room.code)).then(function (copied) {
        var node = $("copy-status");
        node.textContent = t(copied ? "room.copied" : "room.copyManual");
        node.setAttribute("data-sala", copied ? "room.copied" : "room.copyManual");
        node.hidden = false;
      });
    });
    $("btn-other").addEventListener("click", function () {
      // The seat is kept: typing that code again comes back to it.
      leaveCurrent();
      $("join-code").value = "";
      showEntry(null, null);
    });
    $("btn-close-room").addEventListener("click", confirmCloseRoom);
    $("btn-invite").addEventListener("click", function () {
      state.inviteOpen = !state.inviteOpen;
      if (state.room) arrange(state.room);
    });
    $("dialog-confirm").addEventListener("click", function () {
      if (state.dialog) state.dialog.onConfirm();
    });
    $("dialog-alt").addEventListener("click", function () {
      if (state.dialog && state.dialog.onAlt) state.dialog.onAlt();
    });
    $("dialog-cancel").addEventListener("click", closeDialog);
    $("dialog").addEventListener("click", function (event) {
      if (event.target === $("dialog")) closeDialog();
    });
    doc.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeDialog();
    });
    root.addEventListener("hashchange", function () {
      handleRecovery(takeRecoveryCode());
    });
  }

  function boot() {
    // First, so that no other script on the page ever sees a recovery code in the address.
    var recoveryCode = takeRecoveryCode();
    var linkCode = "";
    try {
      var query = new root.URLSearchParams(root.location.search);
      linkCode = normalizeCode(query.get("sala"));
      // Sumazo is played alone now: an old link to it as a room game goes to its own page.
      if (query.get("juego") === "sumazo" && !linkCode && recoveryCode === null) {
        root.location.replace("/sumazo.html");
        return;
      }
      Object.keys(GAMES).forEach(function (name) {
        if (query.get("juego") === GAMES[name].slug) state.wanted = name;
      });
    } catch (err) {
      linkCode = "";
    }

    var module = root.UrbanoI18n;
    if (module && typeof module.onChange === "function") {
      module.onChange(function () {
        translatePage();
        drawHeader();
        setNotice(state.noticeKey);
        state.drawn = "";
        if (state.room) {
          if (game) game.relabel();
          applyRoom(state.room);
        }
        renderDialog();
      });
    } else {
      var selector = doc.querySelector(".lang-switch");
      if (selector) selector.hidden = true;
    }
    translatePage();
    wire();
    var api = {
      lang: lang,
      request: request,
      confirm: openDialog,
      closeDialog: closeDialog,
      invalidate: function () { state.epoch += 1; },
      refresh: poll,
      seatLost: seatLost
    };
    var games = [root.UrbanoPapelitos, root.UrbanoImpostor, root.UrbanoPizarrazo, root.UrbanoConfesiones, root.UrbanoPuraPaja].filter(Boolean).map(function (module) {
      return module.create(api);
    });
    // To the room they are one thing: every game hears the same, and each decides what of it is its own.
    var each = function (name) {
      return function () {
        var args = arguments;
        return Promise.all(games.map(function (one) { return one[name].apply(one, args); }));
      };
    };
    game = { sync: each("sync"), relabel: each("relabel"), reset: each("reset"), discard: each("discard") };
    if (typeof root.createSessionSync === "function") sync = root.createSessionSync(poll, POLL_MS);

    var typedName = takePrefillName();
    prefillNames(typedName);
    if (typeof UrbanoAuth !== "undefined") {
      try {
        if (typeof UrbanoAuth.attachSignInButton === "function") {
          UrbanoAuth.attachSignInButton($("btn-signin"), $("signin-status"), { accountLink: $("account-link") });
        }
        if (typeof UrbanoAuth.getState === "function") {
          Promise.resolve(UrbanoAuth.getState()).then(
            function (auth) {
              if (!auth || auth.status !== "authenticated") return;
              state.accountName = auth.displayName || null;
              prefillNames(auth.displayName);
            },
            function () {}
          );
        }
      } catch (err) {
        if (root.console) root.console.warn("Sala: sign-in is not available");
      }
    }

    if (handleRecovery(recoveryCode)) return;
    start(linkCode);
    // The person already pressed Join on the entry page with this name: do not ask them to press it again.
    if (typedName && ROOM_CODE.test(linkCode) && !seatFor(linkCode)) submitJoin();
  }

  // For tests and for a manual "look again".
  root.UrbanoSala = { refresh: poll, strings: STRINGS };
  boot();
})(typeof window !== "undefined" ? window : this);
