/*
 * URBANO Gaming — the redemption portal of a business (public/canjes.html). An employee signs in with their own account and sees only
 * their business: its winners, the delivery of a prize (by QR or code) and the prizes of its coming matches. Nothing here decides who
 * may do anything: the server checks on every request. Every string from the server reaches the page through textContent.
 */
(function () {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const CODE_KEY = "urbano.canje.code";
  let venues = [];
  let current = null; // the chosen venue id
  let serial = 0; // only the newest load is drawn
  let account = "";
  let busy = false;

  function node(tag, text, attributes) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    Object.keys(attributes || {}).forEach((name) => element.setAttribute(name, attributes[name]));
    return element;
  }

  function say(id, text, kind) {
    const element = byId(id);
    element.textContent = text || "";
    element.className = "msg" + (kind ? " " + kind : "");
  }

  const when = (iso) => new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const compact = (value) => String(value || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/^CL(?=.{6}$)/, "");

  // The code of a scanned QR arrives in the fragment, which is never sent to a server. It is kept while the person signs in.
  function takeScannedCode() {
    const match = /^#c=([0-9A-Za-z-]{6,12})$/.exec(window.location.hash || "");
    if (!match) return;
    try { window.sessionStorage.setItem(CODE_KEY, match[1]); } catch (error) { /* the person can type it */ }
    window.history.replaceState(null, "", window.location.pathname);
  }
  function pendingCode() {
    try { return window.sessionStorage.getItem(CODE_KEY) || ""; } catch (error) { return ""; }
  }
  function forgetCode() {
    try { window.sessionStorage.removeItem(CODE_KEY); } catch (error) { /* nothing kept */ }
  }

  async function call(path, payload) {
    const token = await UrbanoAuth.getAccessToken();
    const options = { cache: "no-store", headers: token ? { authorization: "Bearer " + token } : {} };
    if (payload) {
      options.method = "POST";
      options.headers["content-type"] = "application/json";
      options.body = JSON.stringify(payload);
    }
    const res = await fetch(path, options);
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }

  const failed = (answer, fallback) => (answer && answer.body && typeof answer.body.error === "string" ? answer.body.error : fallback);
  const venue = () => venues.find((v) => v.venueId === current) || null;

  async function load() {
    const mine = (serial += 1);
    say("status", "Cargando…");
    let answer;
    try {
      answer = await call("/api/gaming/canjes");
    } catch (error) {
      answer = null;
    }
    if (mine !== serial) return;
    if (!answer || answer.status !== 200 || !answer.body || !Array.isArray(answer.body.venues)) {
      close(answer && answer.status === 401 ? "Volvé a iniciar sesión." : failed(answer, "No se pudo cargar. Tocá «Iniciar sesión» o recargá la página."));
      return;
    }
    venues = answer.body.venues;
    backLink(answer.body.operator === true);
    // The Admin Portal opens this page on the business it was looking at.
    const wanted = new URLSearchParams(window.location.search).get("comercio");
    if (current === null && venues.some((v) => v.venueId === wanted)) current = wanted;
    if (!venues.some((v) => v.venueId === current)) current = venues.length ? venues[0].venueId : null;
    say("status", "");
    draw();
    const scanned = compact(pendingCode());
    if (scanned) {
      byId("code").value = "CL-" + scanned;
      forgetCode();
      find();
    }
  }

  function backLink(operator) {
    byId("back").setAttribute("href", operator ? "/admin.html#canjes" : "/");
    byId("back").textContent = operator ? "← Portal admin" : "← URBANO Gaming";
  }

  // Nothing of a business stays on screen for someone who may not see it.
  function close(message) {
    venues = [];
    current = null;
    backLink(false);
    byId("portal").hidden = true;
    ["found", "stats", "prizes", "matches"].forEach((id) => byId(id).replaceChildren());
    byId("venue").replaceChildren();
    say("redeem-msg", "");
    say("status", message, message ? "error" : "");
  }

  function draw() {
    byId("portal").hidden = false;
    const select = byId("venue");
    select.replaceChildren(...venues.map((v) => node("option", v.name, { value: v.venueId })));
    select.value = current;
    const only = venues.length === 1;
    select.hidden = only;
    byId("venue-label").textContent = only && venue() ? venue().name : "Comercio";
    drawPrizes();
    drawMatches();
  }

  const STATUS = { PENDING: "Por entregar", REDEEMED: "Entregado", UNAVAILABLE: "No se puede entregar" };

  const wrap = (className, ...children) => {
    const element = node("div", null, { class: className });
    element.append(...children);
    return element;
  };

  function prizeItem(prize, withButton) {
    const item = wrap(
      "item " + prize.status,
      wrap("item-head", node("p", prize.displayName, { class: "name" }), node("span", STATUS[prize.status], { class: "chip" })),
      node("p", prize.prizeLabel, { class: "prize" }),
      node("p", prize.match, { class: "muted" }),
      wrap("item-foot", node("p", prize.code, { class: "code" }), node("p", prize.redeemedAt ? when(prize.redeemedAt) : "", { class: "muted" }))
    );
    if (withButton && prize.status === "PENDING") {
      const button = node("button", "Marcar como entregado", { type: "button", class: "primary" });
      button.addEventListener("click", () => redeem(prize, button));
      item.appendChild(button);
    }
    return item;
  }

  function drawPrizes() {
    const prizes = venue() ? venue().prizes : [];
    const order = { PENDING: 0, REDEEMED: 1, UNAVAILABLE: 2 };
    const sorted = prizes.slice().sort((a, b) => order[a.status] - order[b.status]);
    const pending = prizes.filter((p) => p.status === "PENDING").length;
    byId("stats").replaceChildren(
      ...[["PENDING", "Por entregar", pending], ["REDEEMED", "Entregados", prizes.filter((p) => p.status === "REDEEMED").length]].map(([kind, label, value]) =>
        wrap("stat " + kind, node("span", label), node("strong", String(value)))
      )
    );
    byId("prizes-summary").textContent = prizes.length ? pending + " por entregar de " + prizes.length + "." : "Todavía no hay ganadores.";
    byId("prizes").replaceChildren(...sorted.map((p) => prizeItem(p, true)));
  }

  // A code, typed or scanned, is looked for in every business this account works for (the chosen one first), and the page changes to
  // the business that holds it: a winner is never turned away because another business happens to be chosen.
  function find() {
    byId("found").replaceChildren();
    const code = compact(byId("code").value);
    const holds = (p) => compact(p.code) === code;
    const owner = [venue(), ...venues].find((v) => v && v.prizes.some(holds));
    if (!owner) return say("redeem-msg", "Ese código no es un premio de tu comercio.", "error");
    if (owner.venueId !== current) {
      current = owner.venueId;
      draw();
    }
    say("redeem-msg", "");
    const item = prizeItem(owner.prizes.find(holds), true);
    item.classList.add("found");
    byId("found").appendChild(item);
  }

  async function redeem(prize, button) {
    if (busy || !window.confirm("¿Ya entregaste «" + prize.prizeLabel + "» a " + prize.displayName + "? No se puede deshacer.")) return;
    busy = true;
    button.disabled = true;
    const who = account;
    let answer;
    try {
      answer = await call("/api/gaming/canjes/redeem", { code: prize.code, confirm: true });
    } catch (error) {
      answer = null;
    }
    busy = false;
    if (who !== account) return;
    byId("found").replaceChildren();
    byId("code").value = "";
    await load();
    if (answer && answer.status === 200 && answer.body) {
      const again = answer.body.outcome === "ALREADY_REDEEMED";
      say("redeem-msg", again ? "Ese premio ya estaba entregado." : "Entregado: " + prize.prizeLabel + " a " + prize.displayName + ".", again ? "error" : "success");
    } else {
      say("redeem-msg", failed(answer, "No se pudo confirmar. Revisá la lista antes de entregar otra vez."), "error");
    }
  }

  function matchItem(match) {
    const item = wrap(
      "item",
      wrap("item-head", node("p", match.title, { class: "name" }), node("span", match.locked ? "Fijos" : "Editable", { class: "chip " + (match.locked ? "off" : "ok") })),
      node("p", when(match.kickoffAt), { class: "muted" })
    );
    if (match.locked) item.append(node("p", "Ya hay participaciones: premios fijos.", { class: "muted" }));
    const inputs = [];
    for (let level = 1; level <= match.maxLevel; level += 1) {
      const id = "m-" + match.venueActivationId + "-" + level;
      const title = "Nivel " + level + (level === 1 && match.firstLevelIsRaffle ? " (entrada al sorteo)" : "");
      if (match.locked) {
        item.append(wrap("fixed", node("span", title, { class: "muted" }), node("span", match.labels[level - 1] || "Sin premio")));
        continue;
      }
      const input = node("input", null, { id, type: "text", maxlength: "80", autocomplete: "off" });
      input.value = match.labels[level - 1] || "";
      inputs.push(input);
      item.append(wrap("level", node("label", title, { for: id }), input));
    }
    if (!match.locked) {
      const message = node("p", "", { class: "msg", role: "status" });
      const button = node("button", "Guardar premios", { type: "button" });
      button.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        button.disabled = true;
        const who = account;
        let answer;
        try {
          answer = await call("/api/gaming/canjes/prizes", { venueActivationId: match.venueActivationId, labels: inputs.map((i) => i.value) });
        } catch (error) {
          answer = null;
        }
        busy = false;
        button.disabled = false;
        if (who !== account) return;
        const ok = answer && answer.status === 200;
        message.textContent = ok ? "Guardado." : failed(answer, "No se pudo guardar.");
        message.className = "msg " + (ok ? "success" : "error");
      });
      const actions = node("div", null, { class: "row" });
      actions.appendChild(button);
      item.append(actions, message);
    }
    return item;
  }

  function drawMatches() {
    const matches = venue() ? venue().matches : [];
    byId("matches").replaceChildren(
      ...(matches.length ? matches.map(matchItem) : [node("p", "No hay partidos próximos para tu comercio.", { class: "muted" })])
    );
  }

  async function onIdentity() {
    let state;
    try {
      state = await UrbanoAuth.getState();
    } catch (error) {
      return close("No se pudo comprobar tu sesión. Recargá la página.");
    }
    const next = state.status === "authenticated" ? String(state.authUserId || state.gamingMemberId) : "";
    if (next !== account) close("");
    else if (next) return;
    account = next;
    if (!account) return close(pendingCode() ? "Iniciá sesión para entregar ese premio." : "");
    return load();
  }

  takeScannedCode();
  byId("venue").addEventListener("change", (event) => {
    current = event.target.value;
    byId("found").replaceChildren();
    say("redeem-msg", "");
    draw();
  });
  byId("code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    find();
  });
  byId("refresh").addEventListener("click", () => load());
  window.addEventListener("hashchange", () => {
    takeScannedCode();
    if (account) load();
  });
  UrbanoAuth.attachSignInButton(byId("btn-signin"), byId("signin-status"), { accountLink: byId("account-link") });
  UrbanoAuth.onIdentityReset(() => {
    account = "";
    close("");
  });
  UrbanoAuth.onIdentityChange(onIdentity);
  onIdentity();
})();
