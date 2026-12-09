(function () {
  "use strict";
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

  function scoreFields(form, teamA, teamB) {
    const a = input(form, teamA + " score", "number");
    const b = input(form, teamB + " score", "number");
    a.min = b.min = "0";
    a.step = b.step = "1";
    const shootout = node("select");
    for (const [value, label] of [["", "No shootout"], ["A", teamA], ["B", teamB]]) {
      const option = node("option", label);
      option.value = value;
      shootout.append(option);
    }
    const tie = node("label", "Shootout winner ");
    tie.append(shootout);
    form.append(tie, node("br"));
    return { a, b, shootout };
  }

  function mount(container, fixtureId, teamA, teamB, request, refresh) {
    const path = "/api/gaming/competitions/fixtures/" + encodeURIComponent(fixtureId) + "/captain-result";
    const open = node("button", "Match reports");
    const output = node("div");
    output.setAttribute("aria-live", "polite");
    container.append(open, output);
    let generation = 0;
    async function load() {
      const serial = ++generation;
      open.disabled = true;
      output.replaceChildren(node("p", "Loading match reports…"));
      const response = await request(path, { cache: "no-store" }).catch(() => null);
      if (!output.isConnected || serial !== generation) return;
      open.disabled = false;
      if (!response || response.status !== 200 || !response.json) {
        output.replaceChildren(node("p", response?.status === 404 ? "Match reporting is not available for this account." : "Could not load the match reports."));
        return;
      }
      const view = response.json;
      const status = { OPEN: "Waiting for captain reports.", WAITING: "One team has reported.", DISPUTED: "Reports differ. A host or URBANO admin must resolve this match.", CLOSED: "Match closed." };
      output.replaceChildren(node("p", status[view.status] || "Match reporting is unavailable."));
      output.append(node("p", (view.matchDate ? "Match date: " + view.matchDate : "No match date assigned.") +
        (view.venue ? " · " + view.venue : "")));
      if (view.matchDate) output.append(node("p", "Teams arrange the time and court directly."));
      if (view.dateStatus === "REQUEST") {
        output.append(node("p", "Date change requested" + (view.proposedDate ? " for " + view.proposedDate : "") + ": " + view.dateReason));
      } else if (view.dateStatus === "APPROVE" || view.dateStatus === "REJECT") {
        output.append(node("p", view.dateStatus === "APPROVE" ? "Date change approved." : "Date change rejected."));
      }
      const post = async (body, button, message) => {
        button.disabled = true;
        const saved = await request(path, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
        if (!output.isConnected || serial !== generation) return;
        if (saved?.status !== 200) {
          message.textContent = saved?.json?.error || "Could not confirm the write. Reopen Match reports to check.";
          button.disabled = false;
          return;
        }
        if (saved.json?.status === "CLOSED") {
          output.replaceChildren(node("p", "Match closed."));
          await refresh();
        } else if (saved.json?.status === "GOAL_RECORDED") {
          await refresh();
        } else {
          await load();
        }
      };
      if (view.canAssignDate === true || view.canRequestDate === true || view.canDecideDate === true) {
        const form = node("form");
        const date = input(form, view.canAssignDate ? "Match date" : "New date", "date", false);
        if (view.canDecideDate && view.proposedDate) date.value = view.proposedDate;
        const reason = view.canRequestDate ? input(form, "Reason for requesting a new date", "text") : null;
        if (reason) reason.maxLength = 280;
        const message = node("p");
        const actions = view.canAssignDate ? [["ASSIGN", "Assign date"]] : view.canRequestDate
          ? [["REQUEST", "Request date change"]] : [["APPROVE", "Approve new date"], ["REJECT", "Reject request"]];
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
            message.textContent = "Choose a date.";
            date.focus();
            return;
          }
          post({ dateAction: button.value, matchDate: button.value === "REJECT" ? null : date.value || null,
            reason: reason ? reason.value : null, requestId: view.canDecideDate ? view.requestId : null }, button, message);
        });
        output.append(form);
      }
      if (view.canReport === true && Array.isArray(view.roster)) {
        const form = node("form");
        const { a, b, shootout } = scoreFields(form, teamA, teamB);
        const players = node("fieldset");
        players.append(node("legend", "Players who took part (select at least four)"));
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
        const count = node("p", "0 players selected");
        const submit = node("button", "Submit team report");
        submit.disabled = true;
        const message = node("p");
        players.addEventListener("change", () => {
          const selected = choices.filter((field) => field.checked).length;
          count.textContent = selected + " players selected";
          submit.disabled = selected < 4;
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
        const reason = input(form, "Reason for the decision", "text");
        reason.maxLength = 280;
        const message = node("p");
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const button = event.submitter;
          if (button && form.isConnected) post({ selectedReport: button.value, reason: reason.value }, button, message);
        });
        view.scores.forEach((score, i) => {
          const reporter = i === 0 ? teamA : teamB;
          const penalties = score.shootout ? " (penalties: " + (score.shootout === "A" ? teamA : teamB) + ")" : "";
          const button = node("button", "Confirm " + reporter + " report: " + score.a + " – " + score.b + penalties);
          button.value = i === 0 ? "A" : "B";
          form.append(button);
        });
        form.append(message);
        output.append(form);
      }
      if (view.canResolve === true || view.canRecover === true || view.canCorrect === true) {
        const official = node("form");
        official.append(node("h4", view.canCorrect ? "Correct the official score" : view.canResolve ? "Enter a different official score" : "Enter the official score"));
        const { a, b, shootout } = scoreFields(official, teamA, teamB);
        const officialReason = input(official, "Reason for the official score", "text");
        officialReason.maxLength = 280;
        const submit = node("button", "Save official score");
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
        form.append(node("h4", "Record a no-show"));
        const label = node("label", "Team that did not show ");
        const team = node("select");
        team.required = true;
        for (const [value, name] of [["", "Select team"], ["A", teamA], ["B", teamB]]) {
          const option = node("option", name);
          option.value = value;
          team.append(option);
        }
        label.append(team);
        form.append(label, node("br"));
        const reason = input(form, "Reason for declaring forfeit", "text");
        reason.maxLength = 280;
        const submit = node("button", "Record forfeit");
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
        const label = node("label", "Optional: record a goal scorer ");
        const select = node("select");
        for (const member of view.scorers) {
          const option = node("option", member.name);
          option.value = member.id;
          select.append(option);
        }
        label.append(select);
        const submit = node("button", "Record goal");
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
  window.CompetitionCaptainResults = { mount };
})();
