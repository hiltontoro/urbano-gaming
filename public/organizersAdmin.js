/*
 * «Organizadores» in the Admin Portal: requests to start sooner, who may organize what, and cancelling tournaments. The portal
 * (adminPortal.js) keeps the identity rules and hands this file two calls, read() and write(); this file only draws. Every string
 * from the server reaches the page through textContent.
 */
(function (root) {
  "use strict";

  function node(tag, text, attributes) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    Object.keys(attributes || {}).forEach((name) => element.setAttribute(name, attributes[name]));
    return element;
  }
  const row = (...children) => {
    const element = node("div", null, { class: "row" });
    element.append(...children);
    return element;
  };
  const when = (iso) => new Date(iso).toLocaleString("es", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const KINDS = { VIRTUAL: "Virtual", IN_PERSON: "Presencial" };
  // The server's refusals, in the portal's language.
  const REFUSALS = {
    "There is no account with that username.": "No hay ninguna cuenta con ese nombre de usuario.",
    "That request was already answered.": "Ese pedido ya estaba respondido.",
    "That tournament was already cancelled.": "Ese torneo ya estaba cancelado.",
    "That competition can no longer be cancelled.": "Ese torneo ya no se puede cancelar.",
    "Write the reason, up to 200 characters.": "Escribe el motivo (hasta 200 caracteres).",
    "That is no longer there.": "Eso ya no existe. Usa «Actualizar».",
  };

  /** read(): Promise<answer|null>. write(payload, what): Promise<answer|null>; null means the screen moved on. */
  function mount({ read, write, onCount }) {
    const box = node("section", null, { id: "organizer-permissions", class: "card", "aria-labelledby": "organizers-title" });
    const status = node("p", "", { id: "organizers-status", class: "muted", role: "status", "aria-live": "polite", tabindex: "-1" });
    const requests = node("ul", null, { id: "organizers-requests", class: "applications" });
    const people = node("ul", null, { id: "organizers-people", class: "applications" });
    const tournaments = node("ul", null, { id: "organizers-tournaments", class: "applications" });
    const username = node("input", null, { id: "organizers-username", type: "text", autocomplete: "off", maxlength: "60" });
    let seq = 0;

    const button = (label, run, attributes) => {
      const element = node("button", label, { type: "button", ...(attributes || {}) });
      element.addEventListener("click", run);
      return element;
    };
    const refresh = button("Actualizar", () => load(), { id: "organizers-refresh" });
    const grant = (kind) => {
      const name = username.value.trim();
      if (!name) return say("Escribe el nombre de usuario.");
      send({ action: "GRANT", kind, username: name }, "el permiso de " + name, "Permiso dado a " + name + ".");
    };
    box.append(
      row(node("h2", "Organizadores", { id: "organizers-title" }), refresh),
      status,
      node("h3", "Pedidos de acceso inmediato"),
      node("p", "Quieren empezar en menos de 24 horas. El cargo extra se cobra fuera de la app: aprueba cuando esté pagado.", { class: "muted" }),
      requests,
      node("h3", "Dar permiso"),
      node("label", "Nombre de usuario", { for: "organizers-username" }),
      row(username, button("Dar virtual", () => grant("VIRTUAL"), { id: "organizers-grant-virtual" }), button("Dar presencial", () => grant("IN_PERSON"), { id: "organizers-grant-person" })),
      node("p", "Virtual: videojuegos como FIFA. Presencial: fútbol, pádel y otros deportes.", { class: "muted" }),
      people,
      node("h3", "Torneos sin terminar"),
      tournaments
    );

    function say(text) {
      status.textContent = text;
    }

    const empty = (text) => node("li", text, { class: "muted" });

    function paint(data) {
      if (onCount) onCount(data.requests.length);
      requests.replaceChildren(...(data.requests.length ? data.requests.map(requestRow) : [empty("No hay pedidos.")]));
      people.replaceChildren(...(data.organizers.length ? data.organizers.map(personRow) : [empty("Nadie tiene permiso todavía.")]));
      tournaments.replaceChildren(...(data.tournaments.length ? data.tournaments.map(tournamentRow) : [empty("No hay torneos.")]));
    }

    function requestRow(r) {
      const item = node("li", null, { class: "application" });
      const answer = (accept) => {
        if (!root.confirm((accept ? "¿Aprobar" : "¿Rechazar") + " el acceso inmediato de " + r.who + " para «" + r.name + "»?")) return;
        send({ action: "DECIDE", requestId: r.requestId, accept }, "la respuesta a " + r.who, accept ? "Aprobado." : "Rechazado.");
      };
      item.append(
        node("strong", r.who + " · " + KINDS[r.kind]),
        node("p", "«" + r.name + "» · " + when(r.startsAt)),
        row(button("Aprobar", () => answer(true), { class: "primary" }), button("Rechazar", () => answer(false)))
      );
      return item;
    }

    function personRow(p) {
      const item = node("li", null, { class: "application" });
      const actions = p.kinds.map((kind) =>
        button("Quitar " + KINDS[kind].toLowerCase(), () => {
          if (!root.confirm("¿Quitar a " + p.username + " el permiso " + KINDS[kind].toLowerCase() + "?\n\nSus torneos ya creados siguen.")) return;
          send({ action: "REVOKE", kind, username: p.username }, "el retiro a " + p.username, "Permiso quitado a " + p.username + ".");
        })
      );
      item.append(node("strong", p.username), node("p", p.kinds.map((k) => KINDS[k]).join(" y "), { class: "muted" }), row(...actions));
      return item;
    }

    function tournamentRow(t) {
      const item = node("li", null, { class: "application" });
      const slot = node("div");
      const cancel = button("Cancelar torneo", () => {
        const reason = node("input", null, { type: "text", maxlength: "200", autocomplete: "off", "aria-label": "Motivo" });
        const confirm = button("Confirmar cancelación", () => {
          const text = reason.value.trim();
          if (!text) return say("Escribe el motivo. Lo ven los jugadores.");
          send({ action: "CANCEL", type: t.type, id: t.id, reason: text }, "la cancelación de " + t.name, "Cancelado: " + t.name + ".");
        });
        slot.replaceChildren(node("p", "Motivo (lo ven los jugadores). No se puede deshacer.", { class: "muted" }), reason, row(confirm, button("Volver", () => slot.replaceChildren())));
        reason.focus();
      });
      item.append(
        node("strong", t.name),
        node("p", [t.type === "FIFA" ? "FIFA" : "Fútbol", t.who, t.startsAt ? "empieza " + when(t.startsAt) : "sin fecha de inicio"].join(" · "), { class: "muted" }),
        row(cancel),
        slot
      );
      return item;
    }

    const usable = (body) => body && Array.isArray(body.requests) && Array.isArray(body.organizers) && Array.isArray(body.tournaments);

    async function load(after) {
      const mine = (seq += 1);
      say("Cargando…");
      const answer = await read();
      if (!answer || mine !== seq) return;
      if (answer.status !== 200 || !usable(answer.body)) {
        return say(answer.status === 403 ? "Tu cuenta no tiene el permiso para esto." : "No se pudo cargar. Usa «Actualizar».");
      }
      paint(answer.body);
      say(after || "");
    }

    async function send(payload, what, done) {
      say("Guardando…");
      const answer = await write(payload, what);
      if (!answer) return;
      const refused = answer.status === 400 && answer.body && typeof answer.body.error === "string";
      if (answer.status === 200 && usable(answer.body)) {
        seq += 1;
        paint(answer.body);
        username.value = "";
        return say(done);
      }
      // Whatever else happened, the list is read again so that what is on screen is what the server holds.
      await load(refused ? "No se guardó. " + (REFUSALS[answer.body.error] || answer.body.error) : "No se pudo confirmar " + what + ". Mira cómo quedó antes de repetirlo.");
    }

    return { box, load: () => load() };
  }

  root.OrganizersAdmin = { mount };
})(typeof window !== "undefined" ? window : this);
