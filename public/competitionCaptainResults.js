(function () {
  "use strict";
  // The words here are English; /competitionsI18n.es.js holds the Spanish. Without it, say() just fills in the values.
  function say(source) {
    const values = Array.prototype.slice.call(arguments, 1);
    const i18n = typeof window !== "undefined" ? window.CompetitionsI18n : undefined;
    return i18n ? i18n.t(source, values) : source.replace(/\{(\d+)\}/g, (whole, n) => (n < values.length ? String(values[n]) : whole));
  }
  const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  };
  const input = (form, label, type, required = true) => {
    const row = node("label", label + " ");
    const field = node("input");
    field.type = type;
    field.required = required;
    row.append(field);
    form.append(row, node("br"));
    return field;
  };

  function scoreFields(form, teamA, teamB, league) {
    const a = input(form, say("{0} score", teamA), "number");
    const b = input(form, say("{0} score", teamB), "number");
    a.min = b.min = "0";
    a.step = b.step = "1";
    const shootout = node("select");
    for (const [value, label] of [["", say("No shootout")], ["A", teamA], ["B", teamB]]) {
      const option = node("option", label);
      option.value = value;
      shootout.append(option);
    }
    const tie = node("label", say("Shootout winner "));
    tie.append(shootout);
    if (!league) form.append(tie, node("br"));
    return { a, b, shootout };
  }

  // `correctionOnly` is the organizer's view of a finished tournament inside the 48 hours: one control, the score correction.
  function mount(container, fixtureId, teamA, teamB, request, refresh, roundPath, correctionOnly) {
    const path = roundPath || "/api/gaming/competitions/fixtures/" + encodeURIComponent(fixtureId) + "/captain-result";
    const open = node("button", correctionOnly ? say("Correct the score") : say("Match reports"));
    const output = node("div");
    output.setAttribute("aria-live", "polite");
    container.append(open, output);
    let generation = 0;
    async function load() {
      const serial = ++generation;
      open.disabled = true;
      output.replaceChildren(node("p", say("Loading match reports…")));
      const response = await request(path, { cache: "no-store" }).catch(() => null);
      if (!output.isConnected || serial !== generation) return;
      open.disabled = false;
      if (!response || response.status !== 200 || !response.json) {
        output.replaceChildren(node("p", response?.status === 404 ? say("Match reporting is not available for this account.") : say("Could not load the match reports.")));
        return;
      }
      const view = correctionOnly ? { status: response.json.status, matchDate: response.json.matchDate, venue: response.json.venue, league: response.json.league, canCorrect: response.json.canCorrect } : response.json;
      const status = { OPEN: say("Waiting for captain reports."), WAITING: say("One team has reported."), DISPUTED: say("Reports differ. A host or URBANO admin must resolve this match."), CLOSED: say("Match closed."), ESCALATED: say("Waiting for URBANO. Neither team can report another match until it is resolved.") };
      output.replaceChildren(node("p", status[view.status] || say("Match reporting is unavailable.")));
      output.append(node("p", (view.matchDate ? say("Match date: {0}", view.matchDate) : say("No match date assigned.")) +
        (view.venue ? " · " + view.venue : "")));
      if (view.matchDate) output.append(node("p", say("Teams arrange the time and court directly.")));
      if (view.dateStatus === "REQUEST") {
        output.append(node("p", say("Date change requested{0}: {1}", (view.proposedDate ? say(" for {0}", view.proposedDate) : ""), view.dateReason)));
      } else if (view.dateStatus === "APPROVE" || view.dateStatus === "REJECT") {
        output.append(node("p", view.dateStatus === "APPROVE" ? say("Date change approved.") : say("Date change rejected.")));
      }
      const post = async (body, button, message) => {
        button.disabled = true;
        const saved = await request(path, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
        if (!output.isConnected || serial !== generation) return;
        if (saved?.status !== 200) {
          message.textContent = saved?.json?.error || say("Could not confirm the write. Reopen Match reports to check.");
          button.disabled = false;
          return;
        }
        if (saved.json?.status === "CLOSED") {
          output.replaceChildren(node("p", say("Match closed.")));
          await refresh();
        } else if (saved.json?.status === "GOAL_RECORDED") {
          await refresh();
        } else {
          await load();
        }
      };
      if (view.canAssignDate === true || view.canRequestDate === true || view.canDecideDate === true) {
        const form = node("form");
        const date = input(form, view.canAssignDate ? say("Match date") : say("New date"), "date", false);
        if (view.canDecideDate && view.proposedDate) date.value = view.proposedDate;
        const reason = view.canRequestDate ? input(form, say("Reason for requesting a new date"), "text") : null;
        if (reason) reason.maxLength = 280;
        const message = node("p");
        const actions = view.canAssignDate ? [["ASSIGN", say("Assign date")]] : view.canRequestDate
          ? [["REQUEST", say("Request date change")]] : [["APPROVE", say("Approve new date")], ["REJECT", say("Reject request")]];
        for (const [action, label] of actions) {
          const button = node("button", label);
          button.value = action;
          form.append(button);
        }
        form.append(message);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const button = event.submitter;
          if (!button || !form.isConnected) return;
          if (["ASSIGN", "APPROVE"].includes(button.value) && !date.value) {
            message.textContent = say("Choose a date.");
            date.focus();
            return;
          }
          post({ dateAction: button.value, matchDate: button.value === "REJECT" ? null : date.value || null,
            reason: reason ? reason.value : null, requestId: view.canDecideDate ? view.requestId : null }, button, message);
        });
        output.append(form);
      }
      if (view.held === true && view.status !== "ESCALATED") {
        output.append(node("p", say("Your team cannot report yet: another of its matches, or of its opponent's, is waiting for URBANO.")));
      }
      if (view.canEscalate === true) {
        const form = node("form");
        form.append(node("h4", say("Cannot verify what happened?")));
        form.append(node("p", say("Send the disagreement to URBANO. Both teams will not be able to report any other match until URBANO resolves it.")));
        const reason = input(form, say("What you could not verify"), "text");
        reason.maxLength = 280;
        const submit = node("button", say("Send to URBANO"));
        const message = node("p");
        form.append(submit, message);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!form.isConnected || submit.disabled) return;
          post({ escalate: true, reason: reason.value }, submit, message);
        });
        output.append(form);
      }
      if (view.canReport === true && Array.isArray(view.roster)) {
        const form = node("form");
        const { a, b, shootout } = scoreFields(form, teamA, teamB, view.league);
        const minimum = roundPath ? view.minimumParticipants : 4;
        if (!Number.isInteger(minimum) || minimum < 4) return;
        const players = node("fieldset");
        players.append(node("legend", roundPath ? say("Players who took part (select at least {0})", minimum) : say("Players who took part (select at least four)")));
        const choices = [];
        for (const member of view.roster) {
          const checkbox = node("input");
          checkbox.type = "checkbox";
          checkbox.value = member.id;
          const label = node("label");
          label.append(checkbox, document.createTextNode(" " + member.name));
          players.append(label, node("br"));
          choices.push(checkbox);
        }
        const count = node("p", say("0 players selected"));
        const submit = node("button", say("Submit team report"));
        submit.disabled = true;
        const message = node("p");
        players.addEventListener("change", () => {
          const selected = choices.filter((field) => field.checked).length;
          count.textContent = say("{0} players selected", selected);
          submit.disabled = selected < minimum;
        });
        form.append(players, count, submit, message);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!form.isConnected || submit.disabled) return;
          post({ teamAScore: a.valueAsNumber, teamBScore: b.valueAsNumber, shootoutWinner: shootout.value || null,
            participantIds: choices.filter((field) => field.checked).map((field) => field.value) }, submit, message);
        });
        output.append(form);
      }
      if (view.canResolve === true && Array.isArray(view.scores) && view.scores.length === 2) {
        const form = node("form");
        const reason = input(form, say("Reason for the decision"), "text");
        reason.maxLength = 280;
        const message = node("p");
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const button = event.submitter;
          if (button && form.isConnected) post({ selectedReport: button.value, reason: reason.value }, button, message);
        });
        view.scores.forEach((score, i) => {
          const reporter = i === 0 ? teamA : teamB;
          const penalties = score.shootout ? say(" (penalties: {0})", (score.shootout === "A" ? teamA : teamB)) : "";
          const button = node("button", say("Confirm {0} report: {1} – {2}{3}", reporter, score.a, score.b, penalties));
          button.value = i === 0 ? "A" : "B";
          form.append(button);
        });
        form.append(message);
        output.append(form);
      }
      if (view.canResolve === true || view.canRecover === true || view.canCorrect === true) {
        const official = node("form");
        official.append(node("h4", view.canCorrect ? say("Correct the official score") : view.canResolve ? say("Enter a different official score") : say("Enter the official score")));
        const { a, b, shootout } = scoreFields(official, teamA, teamB, view.league);
        const officialReason = input(official, say("Reason for the official score"), "text");
        officialReason.maxLength = 280;
        const submit = node("button", say("Save official score"));
        const officialMessage = node("p");
        official.append(submit, officialMessage);
        official.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!official.isConnected || submit.disabled) return;
          post({ [view.canCorrect ? "correctedScore" : "officialScore"]: { teamAScore: a.valueAsNumber, teamBScore: b.valueAsNumber,
            shootoutWinner: shootout.value || null }, reason: officialReason.value }, submit, officialMessage);
        });
        output.append(official);
      }
      if (view.canRecover === true) {
        const form = node("form");
        form.append(node("h4", say("Record a no-show")));
        const label = node("label", say("Team that did not show "));
        const team = node("select");
        team.required = true;
        for (const [value, name] of [["", say("Select team")], ["A", teamA], ["B", teamB]]) {
          const option = node("option", name);
          option.value = value;
          team.append(option);
        }
        label.append(team);
        form.append(label, node("br"));
        const reason = input(form, say("Reason for declaring forfeit"), "text");
        reason.maxLength = 280;
        const submit = node("button", say("Record forfeit"));
        const message = node("p");
        form.append(submit, message);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!form.isConnected || submit.disabled) return;
          post({ forfeitingSide: team.value, reason: reason.value }, submit, message);
        });
        output.append(form);
      }
      if (view.canAddGoal === true && Array.isArray(view.scorers) && view.scorers.length) {
        const form = node("form");
        const label = node("label", say("Optional: record a goal scorer "));
        const select = node("select");
        for (const member of view.scorers) {
          const option = node("option", member.name);
          option.value = member.id;
          select.append(option);
        }
        label.append(select);
        const submit = node("button", say("Record goal"));
        const message = node("p");
        let attempt = null;
        select.addEventListener("change", () => { attempt = null; });
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!form.isConnected || submit.disabled) return;
          attempt ??= { goalId: crypto.randomUUID(), scorerId: select.value };
          post(attempt, submit, message);
        });
        form.append(label, submit, message);
        output.append(form);
      }
    }
    open.addEventListener("click", load);
  }
  // The same result controls serve knockout and league matches. A detached
  // container cannot receive responses from the previous competition. With
  // `options.readOnly` (the organizer's view of a finished tournament) only the
  // standings and results are drawn: no draw, no report, no decision, no correction.
  async function rounds(container, competition, request, refresh, options) {
    const readOnly = !!options && options.readOnly === true;
    const path = "/api/gaming/competitions/" + encodeURIComponent(competition.competitionId) + "/rounds";
    const panel = node("section");
    panel.className = "card";
    container.append(panel);
    const title = node("h3", competition.structure.kind === "LEAGUE" ? say("League standings") : say("Knockout bracket"));
    const reload = node("button", say("Refresh results"));
    reload.className = "secondary";
    reload.onclick = refresh;
    panel.append(title, reload);
    const note = node("p", say("Loading matches…"));
    note.setAttribute("role", "status");
    panel.append(note);
    const response = await request(path, {cache:"no-store"}).catch(() => null);
    if (!container.contains(panel)) return;
    if (response?.status !== 200 || !Array.isArray(response.json?.matches)) {
      note.textContent = say("Could not load the matches for this account.");
      return;
    }
    const data = response.json;
    if (!data.matches.length) {
      note.textContent = say("Registration is frozen. The draw assigns the teams to their positions and cannot be repeated.");
      if (data.canDraw === true && !readOnly) {
        const draw = node("button", say("Draw teams and create matches"));
        draw.onclick = async () => {
          draw.disabled = true;
          const saved = await request(path, { method:"POST", body:JSON.stringify({draw:true}) }).catch(() => null);
          if (!panel.isConnected) return;
          if (saved?.status === 200) await refresh();
          else note.textContent = say("Could not confirm the draw. Refresh results to check.");
        };
        panel.append(draw);
      }
      return;
    }
    const names = new Map(data.teams.map(t => [t.id,t.name]));
    const name = id => names.get(id) || say("To be decided");
    note.textContent = data.champion ? say("Champion: {0}", name(data.champion))
      : say("{0} of {1} matches completed", data.matches.filter(m => m.result).length, data.matches.length);
    if (data.table.length) {
      const scroll = node("div");
      scroll.style.overflowX = "auto";
      const table = node("table");
      table.append(node("caption", data.complete ? say("Final standings") : say("Live standings")));
      const head = table.createTHead().insertRow();
      for (const label of ["#", say("Team"), say("P"), say("W"), say("D"), say("L"), say("GF"), say("GA"), say("GD"), say("Pts")]) head.append(node("th", label));
      const body = table.createTBody();
      data.table.forEach((t,i) => {
        const tr = body.insertRow();
        for (const value of [i+1,name(t.id),t.played,t.won,t.drawn,t.lost,t.gf,t.ga,t.gd,t.points]) tr.insertCell().textContent = String(value);
      });
      scroll.append(table);
      panel.append(scroll, node("p",say("Win 3 · Draw 1 · Loss 0. Ties: head-to-head, goal difference, goals scored, then drawing lots.")));
      if (data.table.some(t => t.byLot)) panel.append(node("p",say("Positions decided by lot: {0}", data.table.filter(t => t.byLot).map(t => name(t.id)).join(", "))));
    }
    let round = 0;
    for (const m of data.matches) {
      if (round !== m.round) {
        round = m.round;
        panel.append(node("h4", !data.table.length && round === data.matches[data.matches.length-1].round ? say("Final") : say("Round {0}", round)));
      }
      const row = node("article");
      const label = m.result ? m.result.a + " – " + m.result.b : say("vs");
      row.append(node("strong", name(m.A) + " " + label + " " + name(m.B)));
      const state = { OPEN:"", WAITING:say("One report received"), DISPUTED:say("Reports differ"), CLOSED:say("Final score"), ESCALATED:say("Waiting for URBANO") };
      row.append(node("p", [m.date, state[m.status], m.result?.shootout ? say("Won on penalties: {0}", name(m.winner)) : ""].filter(Boolean).join(" · ")));
      const matchPath = path + "?match=" + encodeURIComponent(m.id);
      if (m.controls && !readOnly) mount(row, m.id, name(m.A), name(m.B), request, refresh, matchPath);
      else if (readOnly && m.correctable === true) mount(row, m.id, name(m.A), name(m.B), request, refresh, matchPath, true);
      panel.append(row, node("hr"));
    }
    trail(panel, data.overrides, name);
  }
  // What URBANO changed, for everyone who sees the tournament: the earlier decision stays written down next to the new one.
  function trail(panel, overrides, name) {
    if (!Array.isArray(overrides) || !overrides.length) return;
    panel.append(node("h4", say("Decisions overridden by URBANO")));
    const said = o => [o.result ? o.result.a + " – " + o.result.b : say("no score"), o.date || say("no date")].join(", ");
    for (const entry of overrides) {
      const row = node("article");
      row.append(node("strong", say("{0} vs {1}", name(entry.match.A), name(entry.match.B))));
      row.append(node("p", say("Before: {0}. Now: {1}.", said(entry.before), said(entry.after))));
      row.append(node("p", say("Reason: {0}", entry.reason)));
      const files = entry.proof.join(", ");
      row.append(node("p", entry.filesDeleted ? say("Proof files deleted 30 days after the tournament ended: {0}", files) : say("Proof kept by URBANO: {0}", files)));
      if (entry.voided.length) row.append(node("p", say("Matches to be played again: {0}", entry.voided.map(v => say("{0} vs {1}", name(v.A), name(v.B))).join("; "))));
      panel.append(row);
    }
  }
  window.CompetitionCaptainResults = { mount, rounds };

})();
