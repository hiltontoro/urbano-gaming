/*
 * The «Canjes» tab of the Admin Portal: businesses, who may work for them, their usual prizes and the matches they are on. The portal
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
  const row = (...children) => {
    const element = node("div", null, { class: "row" });
    element.append(...children);
    return element;
  };

  /** read(): Promise<answer|null>. write(payload, what): Promise<answer|null>; null means the screen moved on. */
  function mount({ read, write }) {
    const box = node("section", null, { id: "canjes", class: "card", "aria-labelledby": "canjes-title" });
    const status = node("p", "", { id: "canjes-status", class: "muted", role: "status", "aria-live": "polite", tabindex: "-1" });
    const select = node("select", null, { id: "canjes-venue", "aria-label": "Comercio" });
    const detail = node("div", null, { id: "canjes-detail" });
    const creator = node("details", null, { id: "canjes-new" });
    let data = null;
    let chosen = "";
    let seq = 0;

    const name = field("canjes-name", "Nombre del comercio", { maxlength: "80" });
    const lat = field("canjes-lat", "Latitud", { inputmode: "decimal" });
    const lon = field("canjes-lon", "Longitud", { inputmode: "decimal" });
    const radius = field("canjes-radius", "Radio en metros", { inputmode: "numeric" });
    radius.input.value = "150";
    const here = node("button", "Usar mi ubicación", { type: "button" });
    here.addEventListener("click", () => {
      if (!navigator.geolocation) return void (status.textContent = "Este equipo no da ubicación: escríbela.");
      navigator.geolocation.getCurrentPosition(
        (position) => {
          lat.input.value = String(position.coords.latitude);
          lon.input.value = String(position.coords.longitude);
        },
        () => (status.textContent = "No se pudo leer la ubicación: escríbela.")
      );
    });
    const create = node("button", "Crear comercio", { type: "button", id: "canjes-create" });
    create.addEventListener("click", () => {
      const number = (input) => (input.value.trim() === "" ? NaN : Number(input.value.replace(",", ".")));
      const payload = { action: "create_venue", name: name.input.value.trim(), latitude: number(lat.input), longitude: number(lon.input), radiusMeters: number(radius.input) };
      if (!payload.name || ![payload.latitude, payload.longitude, payload.radiusMeters].every(Number.isFinite)) {
        return void (status.textContent = "Escribe el nombre, la ubicación y el radio.");
      }
      save(payload, "Comercio creado.", () => (name.input.value = lat.input.value = lon.input.value = ""));
    });
    creator.append(node("summary", "Crear un comercio nuevo"), ...name.parts, ...lat.parts, ...lon.parts, ...radius.parts, row(here, create));

    const refresh = node("button", "Actualizar", { type: "button", id: "canjes-refresh" });
    refresh.addEventListener("click", () => load());
    const open = node("a", "Ver el portal del comercio", { href: "/canjes.html", class: "open-tool" });
    box.append(node("h2", "Canjes", { id: "canjes-title" }), status, select, detail, creator, row(refresh), open);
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
        status.textContent = (after ? after + " " : "") + "No se pudo cargar. Usa «Actualizar».";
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
      const reason = answer.body && typeof answer.body.error === "string" ? answer.body.error : "No se pudo confirmar. Usa «Actualizar» antes de repetirlo.";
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
        parts.push(...one.parts);
      }
      return { inputs, parts };
    }

    function staffSection(venue) {
      const section = node("div", null, { class: "application" });
      section.append(node("strong", "Quién puede canjear"));
      if (!venue.staff.length) section.append(node("p", "Nadie todavía.", { class: "muted" }));
      venue.staff.forEach((person) => {
        const remove = node("button", "Quitar acceso", { type: "button" });
        remove.addEventListener("click", () => {
          if (!root.confirm("¿Quitar el acceso de " + person.email + " a " + venue.name + "?")) return;
          save({ action: "revoke", venueId: venue.venueId, staffId: person.staffId }, "Acceso quitado.");
        });
        section.append(row(node("span", person.email), remove));
      });
      const email = field("canjes-email", "Correo de la cuenta URBANO del empleado", { inputmode: "email", maxlength: "200" });
      const grant = node("button", "Dar acceso", { type: "button", id: "canjes-grant" });
      grant.addEventListener("click", () => {
        const value = email.input.value.trim();
        if (!value) return void (status.textContent = "Escribe el correo.");
        if (!root.confirm("¿Dar a " + value + " acceso a los canjes de " + venue.name + "?")) return;
        save({ action: "grant", venueId: venue.venueId, email: value }, "Acceso dado.");
      });
      section.append(...email.parts, row(grant));
      return section;
    }

    function defaultsSection(venue) {
      const section = node("div", null, { class: "application" });
      section.append(node("strong", "Premios habituales"), node("p", "Se copian a cada partido donde agregues el comercio.", { class: "muted" }));
      const { inputs, parts } = labelInputs("canjes-default", venue.defaults, 3);
      const button = node("button", "Guardar premios habituales", { type: "button", id: "canjes-defaults" });
      button.addEventListener("click", () => save({ action: "defaults", venueId: venue.venueId, labels: inputs.map((i) => i.value) }, "Premios habituales guardados."));
      section.append(...parts, row(button));
      return section;
    }

    function matchSection(venue) {
      const section = node("div", null, { class: "application" });
      section.append(node("strong", "Partidos"));
      const picker = node("select", null, { id: "canjes-match", "aria-label": "Partido" });
      const taken = new Set(venue.matches.map((m) => m.title + "|" + m.kickoffAt));
      const free = data.matches.filter((m) => !taken.has(m.title + "|" + m.kickoffAt));
      picker.append(node("option", free.length ? "Elige un partido" : "No hay más partidos próximos", { value: "" }));
      picker.append(...free.map((m) => node("option", m.title + " · " + when(m.kickoffAt), { value: m.matchId })));
      const add = node("button", "Agregar al partido", { type: "button", id: "canjes-add" });
      add.addEventListener("click", () => {
        if (!picker.value) return void (status.textContent = "Elige un partido.");
        if (!root.confirm("¿Agregar " + venue.name + " a este partido? Sus premios se verán en URBANO Score.")) return;
        save({ action: "add_match", venueId: venue.venueId, matchId: picker.value }, "Comercio agregado al partido.");
      });
      section.append(picker, row(add));
      venue.matches.forEach((match) => {
        const card = node("div", null, { class: "application" });
        card.append(node("p", match.title + " · " + when(match.kickoffAt)));
        if (match.locked) card.append(node("p", "Ya hay participaciones: premios fijos.", { class: "muted" }));
        const { inputs, parts } = labelInputs("canjes-" + match.venueActivationId, match.labels, match.maxLevel, match.locked, match.firstLevelIsRaffle);
        card.append(...parts);
        if (!match.locked) {
          const button = node("button", "Guardar premios del partido", { type: "button" });
          button.addEventListener("click", () =>
            save({ action: "set_prizes", venueActivationId: match.venueActivationId, labels: inputs.map((i) => i.value) }, "Premios del partido guardados.")
          );
          card.append(row(button));
        }
        section.append(card);
      });
      return section;
    }

    function winnersSection(venue) {
      const pending = venue.prizes.filter((p) => p.status === "PENDING").length;
      const done = venue.prizes.filter((p) => p.status === "REDEEMED").length;
      const section = node("div", null, { class: "application" });
      section.append(node("strong", "Entregas"), node("p", pending + " por entregar · " + done + " entregados.", { class: "muted" }));
      return section;
    }

    function draw() {
      select.replaceChildren(...data.venues.map((v) => node("option", v.name, { value: v.venueId })));
      select.value = chosen;
      select.hidden = !data.venues.length;
      const venue = data.venues.find((v) => v.venueId === chosen);
      if (!venue) return void detail.replaceChildren(node("p", "Todavía no hay comercios.", { class: "muted" }));
      detail.replaceChildren(staffSection(venue), defaultsSection(venue), matchSection(venue), winnersSection(venue));
    }

    return { box, load: () => load() };
  }

  root.CanjesAdmin = { mount };
})(window);
