// URBANO Gaming — the big screen of a room, for a TV or projector. It asks the server what the room's host sees and draws what
// players may see, with the Trivia Night design (triviaScreenModel, triviaScreenRender). It reads only. The room is managed
// from the host page, which also tells this window which room it is; the keys and buttons here move only what this window
// shows (pages of names, the places after a reveal, the ceremony at the end). No timer or reload advances anything.
(function () {
  "use strict";

  var Model = window.TriviaScreenModel;
  var Render = window.TriviaScreenRender;
  var Sala = window.PantallaSala;

  var ROOM_STORE = "urbanoPantallaSala";
  var ENDING_STORE = "urbanoPantallaEnding";
  var ASK = "urbano-pantalla:sala?";
  var TELL = "urbano-pantalla:sala";
  var ASK_MS = 2000;
  var WIDTH = 1920;
  var HEIGHT = 1080;
  var POLL_MS = 2000;
  var TIMEOUT_MS = 8000;
  var DOUBLE_PRESS_MS = 300; // a clicker that fires twice moves once
  var IDLE_MS = 3500;
  var RANK_HOLD_MS = 900;
  var NAMES_TURN_MS = 5000;
  var MIN_CHART_PX = 190;
  var MIN_NAME_PX = 18;
  var MIN_CODE_PX = 96;
  var NO_ROOM_MS = 6000; // a window nobody tells a room says so

  var $ = function (id) { return document.getElementById(id); };
  var motion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  var room = null; // { sessionId, roomCode, hostToken }, told by the host window
  var memory = null;
  var data = null; // the screen data of the last answer
  var local = null;
  var trouble = null; // why there is nothing to show
  var asking = false;
  var drawn = { id: "", signature: "" };
  var textPages = 1;
  var namesPaused = false;
  var lastStepAt = -Infinity;
  var pollTimer = 0;
  var idleTimer = 0;
  var rankingTimer = 0;
  var confettiTimer = 0;
  var namesTimer = 0;

  var reduced = function () { return Boolean(motion && motion.matches); };

  // ---- what survives a reload of this window -----------------------------------------------------------------------------
  function stored(name) {
    try { return window.sessionStorage.getItem(name); } catch (error) { return null; }
  }
  function store(name, value) {
    try {
      if (value === null) window.sessionStorage.removeItem(name);
      else window.sessionStorage.setItem(name, value);
    } catch (error) { /* a browser without storage keeps working until it is reloaded */ }
  }
  function saved(name) {
    try { return JSON.parse(stored(name) || "null"); } catch (error) { return null; }
  }

  var joinUrl = function (code) { return window.location.origin + "/participant.html?code=" + encodeURIComponent(code); };

  // ---- drawing -------------------------------------------------------------------------------------------------------------
  function currentScreen() {
    if (trouble) return { scene: "mensaje", id: "sin-sala:" + trouble, kicker: "URBANO Trivia", title: trouble, lines: ["Abrila desde la página del anfitrión, con el botón «Pantalla grande»."] };
    return Model.screenOf(data, local, joinUrl);
  }

  function section(screen, layout) {
    return Render.render(document, screen, layout);
  }

  /** Whether a drawn section is within the canvas. Where nothing is measured (no layout engine) everything fits. */
  function within(node) {
    if (node.scrollHeight > node.clientHeight + 1) return false;
    var body = node.querySelector(".question-body, .options-body");
    if (body) {
      // a centred box overflows on both sides, so its content is compared with the room it has
      var style = window.getComputedStyle(body);
      var room = body.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      var used = Array.prototype.reduce.call(body.children, function (sum, child) { return sum + child.offsetHeight; }, 0);
      if (used > room + 1) return false;
    }
    var chart = node.querySelector(".reveal-body");
    return !chart || chart.clientHeight === 0 || chart.clientHeight >= MIN_CHART_PX;
  }

  function measured(screen, layout) {
    var layer = $("measure");
    var node = section(screen, layout);
    layer.replaceChildren(node);
    var result = within(node);
    layer.replaceChildren();
    return result;
  }

  /**
   * How a question or answer is laid out: the approved screen, the same at its smallest readable sizes, or — only when its
   * texts are too long for either — in pages the presenter turns. Nothing is cut and nothing scrolls by itself.
   */
  function layoutOf(screen) {
    var one = { size: "base", page: null, pageIndex: 0, pageCount: 1 };
    if (screen.scene !== "pregunta" && screen.scene !== "reveal") return one;
    if (measured(screen, one)) return one;
    var small = { size: "min", page: null, pageIndex: 0, pageCount: 1 };
    if (measured(screen, small)) return small;
    var pages = Model.textPagesOf(screen.prompt, screen.options, function (page) {
      return measured(screen, { size: "min", page: page, pageIndex: 0, pageCount: 9 });
    });
    var index = Math.min(screen.textPage, pages.length - 1);
    return { size: "min", page: pages[index], pageIndex: index, pageCount: pages.length };
  }

  /** A long name steps down until all of it shows; names are never cut. */
  function fitNames(node) {
    Array.prototype.forEach.call(node.querySelectorAll("[data-fit]"), function (name) {
      var size = parseFloat(window.getComputedStyle(name).fontSize);
      var overflows = function () {
        return name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth + 1;
      };
      while (size > MIN_NAME_PX && overflows()) {
        size -= 2;
        name.style.fontSize = size + "px";
      }
    });
  }

  /** The room code is typed from this screen: one of wide letters steps down until all of it is inside its card. */
  function fitCode(node) {
    var code = node.querySelector(".join-code");
    if (!code) return;
    var size = parseFloat(window.getComputedStyle(code).fontSize);
    while (size > MIN_CODE_PX && code.scrollWidth > code.clientWidth + 1) {
      size -= 2;
      code.style.fontSize = size + "px";
    }
  }

  /** The new order is already on screen; each row starts where it was and glides to its place. */
  function animateRanking(node) {
    if (reduced()) return;
    var all = node.querySelectorAll(".board .row");
    var pitch = all.length > 1 ? all[1].offsetTop - all[0].offsetTop : 0;
    var rows = Array.prototype.slice.call(node.querySelectorAll(".row[data-from]"));
    rows.forEach(function (row) {
      row.style.transform = "translateY(" + (Number(row.dataset.from) - Number(row.dataset.to)) * pitch + "px)";
      if (Number(row.dataset.from) >= Model.TOP_ROWS) row.style.opacity = "0";
    });
    rankingTimer = window.setTimeout(function () {
      rows.forEach(function (row) {
        row.classList.add("is-moving");
        row.style.transform = "";
        row.style.opacity = "";
      });
    }, RANK_HOLD_MS);
  }

  /** A short burst that ends by itself; the same pieces every time. */
  function celebrate() {
    if (reduced()) return;
    var layer = $("confetti");
    var colours = ["#7c3aed", "#b57cff", "#d4af37", "#f5f1e8"];
    var seed = 20261205;
    var random = function () { return (seed = (seed * 48271) % 2147483647) / 2147483647; };
    layer.replaceChildren();
    for (var i = 0; i < 140; i++) {
      var piece = document.createElement("span");
      piece.className = "piece";
      piece.style.left = random() * 100 + "%";
      piece.style.background = colours[i % colours.length];
      piece.style.setProperty("--delay", (random() * 1.6).toFixed(2) + "s");
      piece.style.setProperty("--fall", (2.6 + random() * 1.6).toFixed(2) + "s");
      piece.style.setProperty("--spin", Math.round(360 + random() * 720) + "deg");
      layer.appendChild(piece);
    }
    window.clearTimeout(confettiTimer);
    confettiTimer = window.setTimeout(function () { layer.replaceChildren(); }, 6200);
  }

  /**
   * Draws what is current. `by` says who asked: only a presenter's arrival glides the places or celebrates; a server answer
   * or a reload shows the same screen without repeating either.
   */
  function draw(by) {
    var screen = currentScreen();
    var layout = layoutOf(screen);
    textPages = layout.pageCount;
    var signature = JSON.stringify([screen, layout.size, layout.pageIndex, layout.pageCount]);
    if (signature === drawn.signature) {
      updateControls();
      return;
    }
    var same = screen.id === drawn.id;
    if (!same) {
      window.clearTimeout(rankingTimer);
      window.clearTimeout(confettiTimer);
      $("confetti").replaceChildren();
    }
    var node = section(screen, layout);
    // the same screen with new facts from the server (one more player, one more answer) must not enter again
    if (same && by !== "presenter") node.classList.add("is-update");
    $("scene").replaceChildren(node);
    fitNames(node);
    fitCode(node);
    drawn = { id: screen.id, signature: signature };
    if (by === "presenter" && !same) {
      if (screen.scene === "posiciones" && !screen.list) animateRanking(node);
      if (screen.scene === "celebracion") celebrate();
    }
    if (!same) $("announce").textContent = Model.titleOf(screen);
    rotateNames(false);
    updateControls();
  }

  // ---- the lobby's names turn a page at a time ----------------------------------------------------------------------------
  function namePages() {
    var screen = currentScreen();
    return screen.scene === "lobby" && screen.pages > 1;
  }
  /** Starts or stops the rotation; it keeps running through new arrivals. `again`: a page turned by hand stays its full time. */
  function rotateNames(again) {
    var wanted = namePages() && !namesPaused && !reduced();
    if (namesTimer && (!wanted || again)) {
      window.clearInterval(namesTimer);
      namesTimer = 0;
    }
    if (wanted && !namesTimer) namesTimer = window.setInterval(function () { turn("more"); }, NAMES_TURN_MS);
  }

  // ---- the room and the server -----------------------------------------------------------------------------------------------
  function connection(lost) {
    $("connection").hidden = !lost;
    document.body.classList.toggle("is-offline", lost);
  }

  /** The room the host window hosts now. A different room is the next match: nothing of the last one stays. */
  function adopt(next, number) {
    if (!next || typeof next.sessionId !== "string" || typeof next.hostToken !== "string") return;
    if (room && room.sessionId === next.sessionId && room.hostToken === next.hostToken) return;
    var match = number || (room ? memory.number + (room.sessionId === next.sessionId ? 0 : 1) : 1);
    room = { sessionId: next.sessionId, roomCode: String(next.roomCode || ""), hostToken: next.hostToken };
    memory = Sala.initialMemory(match);
    store(ROOM_STORE, JSON.stringify(Object.assign({ number: match }, room)));
    data = null;
    trouble = null;
    drawn.signature = "";
    draw("server");
    poll();
  }

  function askHost() {
    if (window.opener && !window.opener.closed) window.opener.postMessage({ type: ASK }, window.location.origin);
  }

  function receive(answer) {
    var before = data;
    data = answer;
    var next = Model.follow(local, data);
    var moved = next.on !== local.on;
    local = next;
    store(ENDING_STORE, local.ending ? JSON.stringify(local.ending) : null);
    // a question's server state changed under the presenter: nothing of the old one stays
    if (moved || JSON.stringify(before) !== JSON.stringify(answer)) draw("server");
    else updateControls();
  }

  function poll() {
    window.clearTimeout(pollTimer);
    // one request at a time, so that an older answer can never replace a newer one
    if (!room || asking) return;
    asking = true;
    var asked = room;
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timeout = window.setTimeout(function () { if (controller) controller.abort(); }, TIMEOUT_MS);
    var gone = false;
    window
      .fetch("/api/sessions/" + encodeURIComponent(asked.sessionId), {
        method: "GET", headers: { authorization: "Bearer " + asked.hostToken }, cache: "no-store", credentials: "omit",
        signal: controller ? controller.signal : undefined,
      })
      .then(function (response) {
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          if (asked !== room) return null;
          gone = true;
          connection(false);
          data = null;
          trouble = "Esta sala ya no está disponible.";
          draw("server");
          return null;
        }
        if (!response.ok) throw new Error("unavailable");
        return response.json().then(function (body) {
          if (asked !== room) return;
          if (!body || typeof body.sessionId !== "string" || !Array.isArray(body.participants)) throw new Error("unreadable");
          connection(false);
          trouble = null;
          receive(Sala.adapt(body, room.roomCode, memory));
        });
      })
      .catch(function () { if (asked === room) connection(true); })
      .then(function () {
        window.clearTimeout(timeout);
        asking = false;
        if (asked !== room) poll();
        else if (!gone) pollTimer = window.setTimeout(poll, POLL_MS);
      });
  }

  // ---- the presenter's actions: only what this window shows ---------------------------------------------------------------
  function turn(action) {
    if (trouble || !data) return;
    var next = Model.act(data, local, action, textPages);
    if (next === local) return;
    local = next;
    store(ENDING_STORE, local.ending ? JSON.stringify(local.ending) : null);
    if (currentScreen().scene === "lobby" && drawn.id === currentScreen().id) {
      // only the names change; the code, the QR and the count stay put
      var fresh = section(currentScreen(), null);
      var old = $("scene").querySelector(".roster");
      var roster = fresh.querySelector(".roster");
      if (old && roster) {
        old.replaceWith(roster);
        fitNames(roster);
        drawn.signature = "";
        updateControls();
        return;
      }
    }
    draw("presenter");
  }

  function act(action) {
    if (trouble || !data) return;
    var paced = action === "next" || action === "back" || action === "skip";
    if (paced && performance.now() - lastStepAt < DOUBLE_PRESS_MS) return;
    if (action === "pause") {
      if (!namePages() || reduced()) return;
      namesPaused = !namesPaused;
      rotateNames(false);
      updateControls();
      return;
    }
    if (paced) lastStepAt = performance.now();
    turn(action);
    if (action === "more" || action === "fewer") rotateNames(true);
  }

  // ---- controls ---------------------------------------------------------------------------------------------------------------
  /** A button that exists only on the screens that need it; if it goes while it has the focus, the main button takes it. */
  function offer(id, choice) {
    var button = $(id);
    var hadFocus = document.activeElement === button;
    button.hidden = !choice;
    if (choice) {
      button.textContent = choice.label;
      button.title = choice.title;
      button.dataset.action = choice.action;
    } else if (hadFocus) {
      $("btn-next").focus();
    }
  }

  function updateControls() {
    var actions = trouble || !data ? { next: null, back: null, skip: false, list: false, names: false } : Model.actionsOf(data, local, textPages);
    var screen = currentScreen();
    $("btn-next").textContent = actions.next ? actions.next.label : "Siguiente";
    $("btn-next").disabled = !actions.next;
    $("btn-back").disabled = !actions.back;
    offer("btn-alt", actions.skip ? { label: "Saltar la ceremonia", title: "Saltar la ceremonia (S)", action: "skip" } : null);
    offer("btn-view", actions.names
      ? { label: "Más nombres", title: "Más nombres (↓)", action: "more" }
      : actions.list ? { label: screen.list ? "Cerrar la lista" : "Lista completa", title: "Lista completa (V)", action: "list" } : null);
    offer("btn-pause", actions.names && !reduced()
      ? { label: namesPaused ? "Rotar nombres" : "Pausar nombres", title: "Pausar o seguir la rotación (P)", action: "pause" }
      : null);
    $("btn-fullscreen").textContent = document.fullscreenElement ? "Salir de pantalla completa" : "Pantalla completa";
  }

  // ---- fullscreen: only on the presenter's action; if the browser refuses, the screen goes on in the window -----------------
  function notify(text) {
    var notice = $("notice");
    notice.textContent = text;
    notice.hidden = !text;
    if (text) window.setTimeout(function () { if (notice.textContent === text) notice.hidden = true; }, 7000);
  }

  function toggleFullscreen() {
    notify("");
    if (document.fullscreenElement) {
      Promise.resolve(document.exitFullscreen()).catch(function () { notify("Para salir de pantalla completa, presioná Esc."); });
      return;
    }
    var page = document.documentElement;
    if (!document.fullscreenEnabled || typeof page.requestFullscreen !== "function") {
      notify("Este navegador no permite pantalla completa aquí. La presentación sigue en la ventana.");
      return;
    }
    var refused = function () { notify("No se pudo activar la pantalla completa. La presentación sigue en la ventana."); };
    try {
      Promise.resolve(page.requestFullscreen()).catch(refused);
    } catch (error) {
      refused();
    }
  }

  /** The controls step aside when nothing happens, and stay while the keyboard is on them. */
  function wake() {
    document.body.classList.remove("idle");
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(function () {
      if (!$("controls").contains(document.activeElement)) document.body.classList.add("idle");
    }, IDLE_MS);
  }

  function onControl(id, handler) {
    $(id).addEventListener("click", function (event) {
      handler();
      if (event.detail > 0) event.currentTarget.blur(); // a pointer press does not keep the bar on screen
      wake();
    });
  }

  var KEYS = {
    ArrowRight: "next", PageDown: "next", " ": "next", Enter: "next",
    ArrowLeft: "back", PageUp: "back", Backspace: "back",
    ArrowDown: "more", ArrowUp: "fewer",
    p: "pause", P: "pause", v: "list", V: "list", s: "skip", S: "skip",
  };

  function onKey(event) {
    if (event.key === "Tab") {
      wake();
      return;
    }
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    var focused = event.target instanceof Element && event.target.closest("button");
    if (focused && (event.key === "Enter" || event.key === " ")) return; // the focused button acts by itself
    if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    var action = KEYS[event.key];
    if (!action) return;
    event.preventDefault();
    act(action);
  }

  function fit() {
    $("stage").style.setProperty("--scale", String(Math.min(window.innerWidth / WIDTH, window.innerHeight / HEIGHT)));
  }

  function start() {
    onControl("btn-back", function () { act("back"); });
    onControl("btn-next", function () { act("next"); });
    onControl("btn-alt", function () { act($("btn-alt").dataset.action); });
    onControl("btn-view", function () { act($("btn-view").dataset.action); });
    onControl("btn-pause", function () { act($("btn-pause").dataset.action); });
    onControl("btn-fullscreen", toggleFullscreen);
    document.addEventListener("keydown", onKey);
    $("controls").addEventListener("focusin", wake);
    $("controls").addEventListener("focusout", wake);
    window.addEventListener("pointermove", wake);
    window.addEventListener("resize", fit);
    document.addEventListener("fullscreenchange", function () {
      fit();
      updateControls();
      wake();
    });
    window.addEventListener("online", poll);
    window.addEventListener("offline", function () { if (room) connection(true); });
    // only the window that opened this one may say which room it is
    window.addEventListener("message", function (event) {
      if (event.origin !== window.location.origin || !window.opener || event.source !== window.opener) return;
      if (event.data && event.data.type === TELL && event.data.room) adopt(event.data.room);
    });
    if (motion && motion.addEventListener) motion.addEventListener("change", function () { drawn.signature = ""; draw("server"); });

    local = Model.initialLocal(saved(ENDING_STORE));
    fit();
    var kept = saved(ROOM_STORE);
    if (kept) adopt(kept, kept.number);
    if (!room) {
      if (!window.opener) trouble = "Falta la sala.";
      draw("server");
    }
    askHost();
    window.setInterval(askHost, ASK_MS);
    window.setTimeout(function () {
      if (room || trouble) return;
      trouble = "Falta la sala.";
      draw("server");
    }, NO_ROOM_MS);
    // what is measured depends on the screen's own font: ask for it, and draw again once it is here
    if (document.fonts && document.fonts.load) {
      document.fonts.load('800 48px "UG Montserrat"').then(function () {
        drawn.signature = "";
        draw("server");
      }, function () { /* without the font the screen stays as drawn */ });
    }
    wake();
  }

  start();
})();
