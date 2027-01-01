/*
 * Businesses in the Admin Portal. «Canjes»: who may work for them and their prizes. Inside Score: which of them play a match. The portal
 * (adminPortal.js) keeps the identity rules and hands this file two calls, read() and write(); this file only draws. Every string from
 * the server reaches the page through textContent.
 */
(function (root) {
  "use strict";

  function node(tag, text, attributes) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    Object.keys(attributes || {}).forEach((name) => element.setAttribute(name, attributes[name]));
    return element;
  }
  const when = (iso) => new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const field = (id, label, attributes) => {
    const input = node("input", null, { id, type: "text", autocomplete: "off", ...(attributes || {}) });
    return { input, parts: [node("label", label, { for: id }), input] };
  };
  const wrap = (tag, className, ...children) => {
    const element = node(tag, null, className ? { class: className } : {});
    element.append(...children);
    return element;
  };
  const row = (...children) => wrap("div", "row", ...children);
  const block = (title, hint, ...children) =>
    wrap("div", "cj-block", node("h3", title), ...(hint ? [node("p", hint, { class: "muted" })] : []), ...children);
  const chip = (text, kind) => node("span", text, { class: "cj-chip" + (kind ? " " + kind : "") });

  /** Coordinates from «14.08, -87.18» or from a full Google Maps link. A short link carries none: null. */
  function readPlace(text) {
    const value = String(text || "").trim();
    const found =
      /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(value) ||
      /[@=\/](-?\d+\.\d+),(?:%20|\+)?(-?\d+\.\d+)/.exec(value) ||
      /^\(?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*\)?$/.exec(value);
    if (!found) return null;
    const latitude = Number(found[1]);
    const longitude = Number(found[2]);
    return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
  }

  /** read(): Promise<answer|null>. write(payload, what): Promise<answer|null>; null means the screen moved on. */
  function mount({ read, write }) {
    const box = node("section", null, { id: "canjes", class: "card", "aria-labelledby": "canjes-title" });
    const status = node("p", "", { id: "canjes-status", class: "muted", role: "status", "aria-live": "polite", tabindex: "-1" });
    const select = node("select", null, { id: "canjes-venue", "aria-label": "Comercio" });
    const detail = node("div", null, { id: "canjes-detail" });
    const stats = node("dl", null, { class: "cj-stats" });
    let data = null;
    let chosen = "";
    let seq = 0;

    const refresh = node("button", "Actualizar", { type: "button", id: "canjes-refresh" });
    refresh.addEventListener("click", () => load());
    const open = node("a", "Ver el portal del comercio", { href: "/canjes.html", class: "write-mail" });
    const picker = wrap("div", "cj-venue", node("label", "Comercio", { for: "canjes-venue" }), select);
    box.append(
      wrap("div", "cj-head", node("h2", "Canjes", { id: "canjes-title" }), wrap("div", "cj-tools", open, refresh)),
      status,
      picker,
      stats,
      detail
    );
    select.addEventListener("change", () => {
      chosen = select.value;
      draw();
    });

    async function load(after) {
      const mine = (seq += 1);
      status.textContent = after || "Cargando…";
      const answer = await read();
      if (!answer || mine !== seq) return;
      const body = answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.venues) || !Array.isArray(body.matches)) {
        status.textContent = (after ? after + " " : "") + "No se pudo cargar. Usá «Actualizar».";
        return;
      }
      data = body;
      if (!data.venues.some((v) => v.venueId === chosen)) chosen = data.venues.length ? data.venues[0].venueId : "";
      status.textContent = after || "";
      draw();
    }

    async function save(payload, done, onDone) {
      status.textContent = "Guardando…";
      const answer = await write(payload, "el cambio en Canjes");
      if (!answer) return;
      if (answer.status === 200) {
        if (onDone) onDone();
        return load(done);
      }
      const reason = answer.body && typeof answer.body.error === "string" ? answer.body.error : "No se pudo confirmar. Usá «Actualizar» antes de repetirlo.";
      status.textContent = reason;
      status.focus();
    }

    function labelInputs(prefix, labels, count, disabled, raffle) {
      const inputs = [];
      const parts = [];
      for (let level = 1; level <= count; level += 1) {
        const one = field(prefix + "-" + level, "Nivel " + level + (raffle && level === 1 ? " (entrada al sorteo)" : ""), { maxlength: "80" });
        one.input.value = labels[level - 1] || "";
        one.input.disabled = !!disabled;
        inputs.push(one.input);
        parts.push(wrap("div", "cj-level", ...one.parts));
      }
      return { inputs, parts };
    }

    function staffSection(venue) {
      const people = venue.staff.map((person) => {
        const remove = node("button", "Quitar", { type: "button", class: "cj-quiet", "aria-label": "Quitar acceso a " + person.email });
        remove.addEventListener("click", () => {
          if (!root.confirm("¿Quitar el acceso de " + person.email + " a " + venue.name + "?")) return;
          save({ action: "revoke", venueId: venue.venueId, staffId: person.staffId }, "Acceso quitado.");
        });
        return wrap("li", "cj-person", node("span", person.email), remove);
      });
      const email = field("canjes-email", "Correo de la cuenta URBANO del empleado", { inputmode: "email", maxlength: "200", placeholder: "nombre@correo.com" });
      const grant = node("button", "Dar acceso", { type: "button", id: "canjes-grant" });
      grant.addEventListener("click", () => {
        const value = email.input.value.trim();
        if (!value) return void (status.textContent = "Escribí el correo.");
        if (!root.confirm("¿Dar a " + value + " acceso a los canjes de " + venue.name + "?")) return;
        save({ action: "grant", venueId: venue.venueId, email: value }, "Acceso dado.");
      });
      return block(
        "Quién puede canjear",
        "",
        people.length ? wrap("ul", "cj-people", ...people) : node("p", "Nadie todavía.", { class: "muted" }),
        wrap("div", "cj-field", ...email.parts),
        row(grant)
      );
    }

    function defaultsSection(venue) {
      const { inputs, parts } = labelInputs("canjes-default", venue.defaults, 3);
      const button = node("button", "Guardar premios habituales", { type: "button", id: "canjes-defaults" });
      button.addEventListener("click", () => save({ action: "defaults", venueId: venue.venueId, labels: inputs.map((i) => i.value) }, "Premios habituales guardados."));
      return block("Premios habituales", "Se copian a cada partido donde agregués el comercio.", ...parts, row(button));
    }

    function matchCard(match) {
      const card = wrap(
        "article",
        "cj-match",
        wrap("div", "cj-match-head", wrap("div", "", node("strong", match.title), node("span", when(match.kickoffAt), { class: "muted" })), chip(match.locked ? "Premios fijos" : "Se puede editar", match.locked ? "off" : "ok"))
      );
      if (match.locked) {
        const list = [];
        for (let level = 1; level <= match.maxLevel; level += 1) {
          const extra = match.firstLevelIsRaffle && level === 1 ? " (entrada al sorteo)" : "";
          list.push(wrap("li", "", node("span", "Nivel " + level + extra, { class: "muted" }), node("span", match.labels[level - 1] || "Sin premio")));
        }
        card.append(wrap("ul", "cj-fixed", ...list), node("p", "Ya hay participaciones: premios fijos.", { class: "muted" }));
        return card;
      }
      const { inputs, parts } = labelInputs("canjes-" + match.venueActivationId, match.labels, match.maxLevel, false, match.firstLevelIsRaffle);
      const button = node("button", "Guardar premios del partido", { type: "button" });
      button.addEventListener("click", () =>
        save({ action: "set_prizes", venueActivationId: match.venueActivationId, labels: inputs.map((i) => i.value) }, "Premios del partido guardados.")
      );
      card.append(...parts, row(button));
      return card;
    }

    function matchSection(venue) {
      const section = block(
        "Premios por partido",
        "",
        venue.matches.length
          ? wrap("div", "cj-matches", ...venue.matches.map(matchCard))
          : node("p", "Este comercio no está activado en ningún partido próximo. Se activa en Score.", { class: "muted" })
      );
      section.classList.add("wide");
      return section;
    }

    function drawStats(venue) {
      stats.hidden = !venue;
      if (!venue) return;
      const count = (status_) => venue.prizes.filter((p) => p.status === status_).length;
      stats.replaceChildren(
        ...[
          ["Por entregar", count("PENDING"), "warn"],
          ["Entregados", count("REDEEMED"), "ok"],
          ["Con acceso", venue.staff.length, ""],
          ["Partidos", venue.matches.length, ""],
        ].map(([label, value, kind]) => wrap("div", "cj-stat " + kind, node("dt", label), node("dd", String(value))))
      );
    }

    function draw() {
      select.replaceChildren(...data.venues.map((v) => node("option", v.name, { value: v.venueId })));
      select.value = chosen;
      picker.hidden = !data.venues.length;
      const venue = data.venues.find((v) => v.venueId === chosen);
      open.setAttribute("href", "/canjes.html" + (venue ? "?comercio=" + encodeURIComponent(venue.venueId) : ""));
      drawStats(venue);
      if (!venue) return void detail.replaceChildren(node("p", "Todavía no hay comercios. Crealo en Score, al elegir un partido.", { class: "muted" }));
      detail.replaceChildren(wrap("div", "cj-grid", staffSection(venue), defaultsSection(venue), matchSection(venue)));
    }

    return { box, load: () => load(), choose: (venueId) => (chosen = venueId) };
  }

  /**
   * Inside Score: the businesses where the chosen match is played. show(matchId) draws them; prizes(venueId) leads to Canjes,
   * where the prizes of a business are written.
   */
  function mountMatch({ read, write, prizes }) {
    const box = node("section", null, { id: "score-venues", class: "card", "aria-labelledby": "score-venues-title" });
    const status = node("p", "", { id: "score-venues-status", class: "muted", role: "status", "aria-live": "polite", tabindex: "-1" });
    const list = node("ul", null, { id: "score-venues-list", class: "cj-people" });
    const creator = node("details", null, { id: "canjes-new", class: "cj-new" });
    let matchId = "";
    let data = null;
    let seq = 0;

    const name = field("canjes-name", "Nombre del comercio", { maxlength: "80" });
    const where = field("canjes-where", "Ubicación", { maxlength: "600", placeholder: "Pegá el enlace de Google Maps o las coordenadas" });
    const radius = field("canjes-radius", "Distancia máxima para participar (metros)", { inputmode: "numeric" });
    radius.input.value = "150";
    const here = node("button", "Usar mi ubicación", { type: "button" });
    here.addEventListener("click", () => {
      if (!navigator.geolocation) return void (status.textContent = "Este equipo no da ubicación: escribila.");
      navigator.geolocation.getCurrentPosition(
        (position) => {
          where.input.value = position.coords.latitude + ", " + position.coords.longitude;
        },
        () => (status.textContent = "No se pudo leer la ubicación: escribila.")
      );
    });
    const create = node("button", "Crear comercio", { type: "button", id: "canjes-create" });
    create.addEventListener("click", () => {
      const place = readPlace(where.input.value);
      const meters = Number(radius.input.value.trim().replace(",", "."));
      const label = name.input.value.trim();
      if (!label || !(meters > 0)) return void (status.textContent = "Escribí el nombre y la distancia.");
      if (!place) {
        return void (status.textContent = "No entendí la ubicación. En Google Maps mantené presionado el lugar, copiá los dos números y pegalos aquí.");
      }
      save({ action: "create_venue", name: label, latitude: place.latitude, longitude: place.longitude, radiusMeters: meters }, "Comercio creado.", () => {
        name.input.value = where.input.value = "";
        creator.open = false;
      });
    });
    const cell = (f, className) => wrap("div", "cj-field" + (className ? " " + className : ""), ...f.parts);
    creator.append(
      node("summary", "Nuevo comercio"),
      wrap("div", "cj-form", cell(name, "wide"), cell(where, "wide"), cell(radius, "wide")),
      row(here, create)
    );

    box.append(
      node("h2", "2. Comercios donde se juega", { id: "score-venues-title" }),
      node("p", "En un comercio activado se puede predecir este partido con Score.", { class: "muted" }),
      status,
      list,
      creator
    );
    box.hidden = true;

    async function load(after) {
      const mine = (seq += 1);
      status.textContent = after || "Cargando…";
      const answer = await read();
      if (!answer || mine !== seq) return;
      const body = answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.venues) || !Array.isArray(body.matches)) {
        status.textContent = (after ? after + " " : "") + "No se pudieron cargar los comercios.";
        return;
      }
      data = body;
      status.textContent = after || "";
      draw();
    }

    async function save(payload, done, onDone) {
      status.textContent = "Guardando…";
      const answer = await write(payload, "el cambio de comercios");
      if (!answer) return;
      if (answer.status === 200) {
        if (onDone) onDone();
        return load(done);
      }
      status.textContent = answer.body && typeof answer.body.error === "string" ? answer.body.error : "No se pudo confirmar. Revisá antes de repetirlo.";
      status.focus();
    }

    function venueRow(venue) {
      const on = venue.matches.find((m) => m.matchId === matchId);
      let action;
      if (on) {
        action = node("button", "Quitar", { type: "button", class: "cj-quiet", "aria-label": "Quitar " + venue.name + " de este partido" });
        action.addEventListener("click", () => {
          if (!root.confirm("¿Quitar " + venue.name + " de este partido?")) return;
          save({ action: "remove_match", venueActivationId: on.venueActivationId }, "Comercio quitado del partido.");
        });
        if (on.locked) action = chip("Con participaciones", "off");
      } else if (!venue.defaults.length) {
        action = node("button", "Poner premios", { type: "button", "aria-label": "Poner premios a " + venue.name });
        action.addEventListener("click", () => prizes(venue.venueId));
      } else {
        action = node("button", "Activar", { type: "button", "aria-label": "Activar " + venue.name });
        action.addEventListener("click", () => {
          if (!root.confirm("¿Activar " + venue.name + " en este partido? Sus premios se verán en URBANO Score.")) return;
          save({ action: "add_match", venueId: venue.venueId, matchId }, "Comercio activado.");
        });
      }
      const state = on ? chip("Activado", "ok") : !venue.defaults.length ? chip("Sin premios", "off") : null;
      return wrap("li", "cj-person", wrap("span", "", node("strong", venue.name), ...(state ? [state] : [])), action);
    }

    function draw() {
      const open = data.matches.some((m) => m.matchId === matchId);
      list.replaceChildren(...(open ? data.venues.map(venueRow) : []));
      if (!open) status.textContent = "Este partido ya empezó o no admite comercios.";
      else if (!data.venues.length) status.textContent = "Todavía no hay comercios. Creá el primero abajo.";
    }

    return {
      box,
      show(next) {
        if (next === matchId) return;
        matchId = next;
        box.hidden = !matchId;
        list.replaceChildren();
        if (matchId) load();
      },
      reload: () => (matchId ? load() : undefined),
    };
  }

  root.CanjesAdmin = { mount, mountMatch, readPlace };
})(window);
