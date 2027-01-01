/**
 * pokerParticipant.js — Participant Unified Entry Slice 002, extended
 * by the Poker Playtest UX + Showdown Transparency Slice and the
 * Player Table UI Slice 001.
 *
 * Poker's own participant-facing behavior (join, table fetch, private
 * cards, board, pot, seats, legal actions, hand result), shared by the
 * canonical /participant.html entry point and the standalone
 * /poker-table.html compatibility surface so they cannot silently
 * drift apart. Poker rules themselves are unchanged — this module only
 * renders what the server already decided (myLegalActions is computed
 * server-side; every button tap still goes through PLAYER_ACTION's own
 * full server-side validation, exactly as before).
 *
 * Poker seat identity persists in sessionStorage (tab-scoped), not
 * localStorage — a Participant Unified Entry Slice 002 correction: a
 * Poker seat joined in one browser tab must not silently become the
 * active Poker identity of every other tab, matching how Session
 * participant identity already works on this same page.
 *
 * The table (Founder, 2026-12-13/14): a casino half oval with the dealer at the top, the community cards and pot in the middle and
 * six seats along the curve (seat number 0 at the RIGHT end, 5 at the LEFT, so turns read clockwise). Positions are fixed: everyone
 * sees the same table. Cards are dealt one by one with CSS animation only, and each card animates exactly once: the table is redrawn
 * by comparing what this module GENERATES now with what it generated before (never with the screen, which the translator rewrites),
 * so an unchanged card stays the same element however many polls arrive — see redraw() and dealNewCards().
 *
 * One table screen for everyone (Founder, 2026-12-14). renderPokerTable(container, viewer) takes either
 *   - a seat: { pokerTableId, participantToken, seatNumber } (what join returns), or
 *   - the screen that is nobody's seat, for a creator who only hosts: { pokerTableId, hostToken, spectator: true }. The same table with
 *     no own-hand area and no action buttons, and bigger on a laptop or TV.
 * The creator (the spectator screen, or a seat in a tab holding this table's host key) sees the room code large above the table
 * (and above the seat choice) and gets "Start game"/"Continue" and "End Table" under it. Any other seat gets a "Continue" of its
 * own only when the read model says the host is late.
 *
 * Active Input Preservation (Poker Playtest UX Slice; see
 * ENGINEERING_PATTERNS.md's own named invariant): the live Bet/Raise
 * amount <input> must never be destroyed by a poll tick. The output is
 * split into a stable shell — #poker-live (screen-reader turn
 * announcements); #poker-table, the one green playing surface, holding
 * #poker-chrome (turn, dealer, pot, community cards, seats, the
 * player's own cards — none of it is ever mid-edit; on every successful
 * poll the parts that changed are redrawn), #poker-action-area (rebuilt only when the decision
 * it represents has genuinely changed — see renderPokerActionArea()) and
 * #poker-notice (the connection notice, last); and #poker-info, outside
 * the table, holding the hand result, the players and the room details
 * (also refreshed every successful poll). A FAILED poll no
 * longer replaces any of it: the last table stays on screen, clearly
 * labelled as possibly out of date, consequential actions are disabled
 * until a poll succeeds again, and nothing is ever replayed automatically.
 *
 * Data meaning (every number shown is a field of the table-state read
 * model or a derivation stated here — nothing is invented):
 *   - pot            = sum of every seat's committedThisHand (dead money from
 *                      folded seats and unmatched bets included); it persists
 *                      after the hand completes.
 *   - chips left     = stack − committedThisHand while a hand is in progress
 *                      (a seat's `stack` is the hand-START value until the hand
 *                      completes); the plain `stack` once the hand is COMPLETE
 *                      or there is no hand. The server uses the same formula for
 *                      the viewer's own remaining stack.
 *   - To call        = myLegalActions.callAmount (already clamped to the stack).
 *   - Bet / Raise to = myLegalActions.minRaiseTo .. maxAmount, both STREET TOTALS
 *                      (raise-TO, not raise-BY).
 *   - All-in puts in = the viewer's remaining stack (stack − committedThisHand),
 *                      not maxAmount (a street total).
 *   - payouts        = GROSS chips received from the pot (an uncalled excess is
 *                      refunded through the same list); never profit, never
 *                      summed across players.
 * Deliberately NOT shown because the read model cannot support it: a table-wide
 * "bet to match", blind positions, last actions, timers, or a side-pot breakdown.
 */
(function (global) {
  const POKER_SEAT_STORAGE_KEY = "urbano_poker_seat";
  // Written by host.html when the creator of a table chooses to sit down at it: { pokerTableId, roomCode, hostToken }.
  const POKER_HOST_STORAGE_KEY = "urbano_poker_host";
  const TABLE_SEATS = 6;

  function savePokerSeat(seat) {
    sessionStorage.setItem(POKER_SEAT_STORAGE_KEY, JSON.stringify(seat));
  }
  function loadPokerSeat() {
    try {
      return JSON.parse(sessionStorage.getItem(POKER_SEAT_STORAGE_KEY) || "null");
    } catch {
      return null;
    }
  }
  function clearPokerSeat() {
    sessionStorage.removeItem(POKER_SEAT_STORAGE_KEY);
  }
  // The host key of THIS table, or null: a key left over from another table gives nothing.
  function loadPokerHost(pokerTableId) {
    try {
      const host = JSON.parse(sessionStorage.getItem(POKER_HOST_STORAGE_KEY) || "null");
      return host && host.pokerTableId === pokerTableId && typeof host.hostToken === "string" && host.hostToken ? host : null;
    } catch {
      return null;
    }
  }

  // Before joining there is only the room code to go by: whether this tab holds the key of the table that has it.
  function holdsKeyForRoom(roomCode) {
    try {
      const host = JSON.parse(sessionStorage.getItem(POKER_HOST_STORAGE_KEY) || "null");
      return !!(host && host.roomCode === roomCode && typeof host.hostToken === "string" && host.hostToken);
    } catch {
      return false;
    }
  }

  // A seat's display name is chosen by whoever joined the table, so it is escaped wherever it is written into the HTML templates below.
  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function pokerApiFetch(path, options) {
    let res;
    try {
      res = await fetch(path, options);
    } catch (e) {
      return { status: 0, json: null };
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  // Chip counts are grouped for readability ("1,250,000"); the amount <input> itself always holds plain digits.
  const CHIP_FORMAT = typeof Intl !== "undefined" && Intl.NumberFormat ? new Intl.NumberFormat("en-US") : null;
  function fmt(n) {
    // Anything that is not a finite number can only be a malformed server value: show it, escaped, rather than trust it as markup.
    if (typeof n !== "number" || !isFinite(n)) return escapeHtml(String(n));
    return CHIP_FORMAT ? CHIP_FORMAT.format(n) : String(n);
  }

  // Poker Playtest UX Slice (card-rank display, §5): presentation
  // only — "T" is pokersolver's and this codebase's own internal rank
  // code for Ten (deck generation, the evaluator, storage, and the API
  // all keep using "T" unchanged); this map exists solely so a human
  // reader sees "10" on the card face instead of an unfamiliar letter.
  function displayRank(rank) {
    return rank === "T" ? "10" : rank;
  }

  const RANK_NAMES = {
    "2": "Two", "3": "Three", "4": "Four", "5": "Five", "6": "Six", "7": "Seven", "8": "Eight", "9": "Nine",
    T: "Ten", J: "Jack", Q: "Queen", K: "King", A: "Ace",
  };
  const SUIT_NAMES = { C: "clubs", D: "diamonds", H: "hearts", S: "spades" };
  const SUIT_SYMBOLS = { C: "♣", D: "♦", H: "♥", S: "♠" };
  const CARD_CODE = /^[2-9TJQKA][CDHS]$/;

  function cardName(code) {
    return typeof code === "string" && CARD_CODE.test(code) ? `${RANK_NAMES[code[0]]} of ${SUIT_NAMES[code[1]]}` : "Unknown card";
  }

  // Each face-up card carries its rank and a suit SYMBOL (so suit never depends on colour alone) and a spoken name.
  function renderCard(code, extraClass) {
    const extra = extraClass ? " " + extraClass : "";
    if (!code) return `<div class="playing-card face-down${extra}" aria-hidden="true"></div>`;
    if (typeof code !== "string" || !CARD_CODE.test(code)) {
      return `<div class="playing-card face-down${extra}" role="img" aria-label="Unknown card"></div>`;
    }
    const suit = code[1];
    const isRed = suit === "D" || suit === "H";
    return `<div class="playing-card${isRed ? " red" : ""}${extra}" role="img" aria-label="${cardName(code)}"><span class="pk-rank">${displayRank(code[0])}</span><span class="pk-suit">${SUIT_SYMBOLS[suit]}</span></div>`;
  }

  // Poker Playtest UX Slice (descriptor cleanup, §8): pokersolver's own
  // `descr` is clean, presentable prose for seven of nine hand
  // categories ("Pair, A's", "Straight, 10 High", "Full House, A's
  // over 9's", ...) — verified directly against the live library
  // across every category during this Slice's own readiness gate.
  // Exactly two categories (Flush, Straight Flush) embed a raw internal
  // card token instead of a clean rank word ("Flush, Kh High",
  // "Straight Flush, 10c High"). Rather than reconstructing the string
  // from scratch, this reformats only that one trailing token — every
  // other descr passes through untouched, since the regex only matches
  // the specific "{rank}{suit-letter} High" shape pokersolver produces
  // for those two categories.
  const RANK_WORDS = {
    "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7", "8": "8", "9": "9",
    "10": "10", T: "10", J: "Jack", Q: "Queen", K: "King", A: "Ace",
  };
  function cleanHandDescr(descr) {
    if (!descr) return descr;
    return descr.replace(/(\d{1,2}|[TJQKA])[cdhs]\s+High$/i, (match, rank) => {
      const word = RANK_WORDS[rank.toUpperCase()] || rank;
      return `${word} High`;
    });
  }

  function randomIdempotencyKey() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
  }

  // Who sits where, readable before joining: { maxSeats, seats: [{ seatNumber, displayName }] }.
  async function loadSeats(roomCode) {
    return pokerApiFetch(`/api/gaming/poker/tables/${encodeURIComponent(roomCode)}/seats`);
  }

  // Without a seatNumber the server gives the lowest free seat. The creator sends their host token, which marks the seat as theirs.
  // accessToken is the signed-in account's token: nobody sits down without an account, at any table, and the server seats the player
  // under the account's own name (a typed one is ignored; it is still sent as it always was, so a stale cached page keeps working).
  async function joinPokerTable(roomCode, displayName, seatNumber, hostToken, accessToken) {
    const body = {};
    const named = typeof displayName === "string" ? !accessToken || displayName.trim() !== "" : displayName !== undefined && displayName !== null;
    if (named) body.displayName = displayName;
    if (Number.isInteger(seatNumber)) body.seatNumber = seatNumber;
    if (hostToken) body.hostToken = hostToken;
    const headers = { "content-type": "application/json" };
    if (accessToken) headers.authorization = "Bearer " + accessToken;
    return pokerApiFetch(`/api/gaming/poker/tables/${roomCode}/join`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  // The token that starts hands and ends the table for this viewer, or null. A seat has it only where this tab holds the table's key.
  function hostTokenFor(viewer) {
    if (viewer.spectator) return viewer.hostToken || null;
    const host = loadPokerHost(viewer.pokerTableId);
    return host ? host.hostToken : null;
  }

  // The seat's own token, nothing else: the server finds the seat by it. Only works until the table's first hand is dealt.
  async function leavePokerTable(seat) {
    return pokerApiFetch(`/api/gaming/poker/tables/${seat.pokerTableId}/leave`, {
      method: "POST",
      headers: { authorization: "Bearer " + seat.participantToken },
    });
  }

  async function sendPokerAction(seat, pokerHandId, actionType, amount) {
    return pokerApiFetch(`/api/gaming/poker/tables/${seat.pokerTableId}/action`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + seat.participantToken },
      body: JSON.stringify({ pokerHandId, actionType, amount: amount ?? null, idempotencyKey: randomIdempotencyKey() }),
    });
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Read-model helpers
  // ------------------------------------------------------------------------------------------------------------------------------

  const BETTING_STREETS = ["PRE_FLOP", "FLOP", "TURN", "RIVER"];
  const STREET_LABELS = {
    PRE_FLOP: "Pre-flop",
    FLOP: "Flop",
    TURN: "Turn",
    RIVER: "River",
    SHOWDOWN: "Showdown",
    COMPLETE: "Hand complete",
  };
  const STREET_NOTES = {
    PRE_FLOP: "No community cards yet",
    FLOP: "3 community cards",
    TURN: "4 community cards",
    RIVER: "5 community cards",
    SHOWDOWN: "",
    COMPLETE: "",
  };

  function isClosed(state) {
    return state.closedAt !== null && state.closedAt !== undefined;
  }
  // A hand exists and has not completed: seat `stack` values are hand-START values, so chips left must subtract what is committed.
  function handInProgress(state) {
    return !!state.currentHandId && !!state.street && state.street !== "COMPLETE";
  }
  // Only these streets can have an acting player; SHOWDOWN and COMPLETE never show an acting-player instruction.
  function bettingOpen(state) {
    return !isClosed(state) && !!state.currentHandId && BETTING_STREETS.indexOf(state.street) !== -1;
  }
  function findSeat(state, seatNumber) {
    return (state.seats || []).find((s) => s.seatNumber === seatNumber) || null;
  }
  function chipsLeft(seat, inProgress) {
    return Math.max(0, inProgress ? seat.stack - seat.committedThisHand : seat.stack);
  }

  // Gross payout per seat (sum of that seat's own payout lines only — never summed across different seats).
  function payoutsBySeat(handResult) {
    const payoutBySeat = {};
    for (const pot of (handResult && handResult.pots) || []) {
      for (const p of pot.payouts || []) {
        payoutBySeat[p.seatNumber] = (payoutBySeat[p.seatNumber] || 0) + p.amount;
      }
    }
    return payoutBySeat;
  }
  // What the result record supports saying about each revealed seat at a showdown. Real settlement splits the chips into layers by
  // commitment level and, for each layer ("pot"), pays only the best-ranked group among that pot's ELIGIBLE seats. The first layer has
  // every contender eligible, so the pots with the most eligible seats are the ones every revealed hand was compared for:
  //   - "won"            = the sole payee of such a widest pot (the best hand among all contenders);
  //   - "shared the pot" = one of several payees of such a pot (a tie, split by chips, not by strength);
  //   - "lost"           = received no chips from any pot of a well-formed record. (Real settlement makes every revealed seat eligible
  //                        for the first layer, so in practice this means it was outranked in that widest comparison; the verb does
  //                        not re-check that, and it is the same zero-payout rule the original result lines used.)
  //   - "showed"         = everything else. A seat paid only from a smaller pot (a layer fewer seats could take: chips handed back, folded
  //                        players' chips, or a smaller contest) is neither a winner nor a loser of the hand — a deep stack can take a
  //                        small layer and still be down on the hand, and a stronger hand can be absent from it.
  // The record must be well-formed: every pot has an eligibility list and a payout list of positive amounts that adds up to the pot.
  // Otherwise nobody is called a winner or a loser (zero payout would then be missing data, not a result).
  function showdownVerbs(handResult) {
    const pots = (handResult && handResult.pots) || [];
    const wellFormed = (p) =>
      Array.isArray(p.eligibleSeatNumbers) &&
      Array.isArray(p.payouts) &&
      p.payouts.every((x) => typeof x.amount === "number" && isFinite(x.amount) && x.amount > 0) &&
      p.payouts.reduce((n, x) => n + x.amount, 0) === p.amount;
    const usable = pots.length > 0 && pots.every(wellFormed);
    const widest = usable ? Math.max(...pots.map((p) => p.eligibleSeatNumbers.length)) : 0;
    const soleWinners = new Set();
    const sharers = new Set();
    if (usable && widest >= 2) {
      for (const pot of pots) {
        if (pot.eligibleSeatNumbers.length !== widest) continue;
        const payees = Array.from(new Set(pot.payouts.map((p) => p.seatNumber)));
        for (const seatNumber of payees) (payees.length === 1 ? soleWinners : sharers).add(seatNumber);
      }
    }
    // Chips are paid in more than one distinct part when the pots do not all have the same eligible seats.
    const partsDiffer = usable && new Set(pots.map((p) => p.eligibleSeatNumbers.slice().sort((x, y) => x - y).join(","))).size > 1;
    const payout = payoutsBySeat(handResult);
    return {
      usable,
      partsDiffer,
      explicitWinners: new Set([...soleWinners, ...sharers]),
      verb: (seatNumber) =>
        !usable ? "showed" : soleWinners.has(seatNumber) ? "won" : sharers.has(seatNumber) ? "shared the pot" : (payout[seatNumber] || 0) > 0 ? "showed" : "lost",
    };
  }

  // How a seat is named in a result sentence. The viewer is "You"; so that another player who chose the display name "You" cannot be
  // read as the viewer (and invert the sentence), that name gets a plain suffix.
  function resultName(state, seatNumber, mySeatNumber) {
    if (seatNumber === mySeatNumber) return "You";
    const seatInfo = findSeat(state, seatNumber);
    if (!seatInfo) return `Seat ${seatNumber + 1}`;
    return /^\s*you\s*$/i.test(seatInfo.displayName) ? `${seatInfo.displayName} (another player)` : seatInfo.displayName;
  }
  // The chips a seat bet this hand, as the read model reports it (not a profit figure: nothing is subtracted).
  function putIn(state, seatNumber) {
    const seatInfo = findSeat(state, seatNumber);
    return seatInfo && seatInfo.inCurrentHand && seatInfo.committedThisHand > 0 ? seatInfo.committedThisHand : 0;
  }

  // The one seat left with chips once a hand has ended, or null while the game can go on. A newcomer brings chips, so it can.
  function chipHolder(state) {
    if (!state.currentHandId || state.street !== "COMPLETE") return null;
    const holders = (state.seats || []).filter((s) => s.stack > 0);
    return holders.length === 1 ? holders[0] : null;
  }

  // What the player is waiting for / being asked to do, as plain text parts. `name` is raw (unescaped) and optional.
  // mySeatNumber is null on the screen that is nobody's seat: it is never "you" and never "the next hand". isHost is the creator's
  // own screen, seated or not: it is never told to wait for the host, but which button under the table to tap.
  function describeTurn(state, mySeatNumber, isHost) {
    const say = (kind, before, name, after) => ({ kind, before, name: name === undefined ? null : name, after: after || "" });
    if (isClosed(state)) return say("closed", "This table has ended. Thanks for playing.");
    if (!state.currentHandId) return say("idle", isHost ? "Tap Start game below." : "Waiting for the host to deal.");
    const me = findSeat(state, mySeatNumber);
    // A seat dealt into the hand in progress still has the chips it started it with, so none here means none left.
    const broke = !!me && me.stack <= 0;
    const holder = chipHolder(state);
    if (holder) {
      if (holder.seatNumber === mySeatNumber) return say("over", "Game over. You have all the chips.");
      return say("over", (broke ? "Out of chips. " : "") + "Game over. ", resultName(state, holder.seatNumber, mySeatNumber), " has all the chips.");
    }
    const complete = state.street === "COMPLETE";
    if (broke) return say("out", complete && isHost ? "Out of chips. Tap Continue below." : "Out of chips");
    if (complete && isHost) return say("complete", "Hand complete. Tap Continue below.");
    // Away comes first: "you'll join the next hand" would be untrue until they tap I'm back (the panel under the table says how).
    if (me && me.away && !me.inCurrentHand) return say("away", "You're sitting out.");
    if (mySeatNumber !== null && (!me || !me.inCurrentHand)) return say("next", "You'll join the next hand.");
    if (complete) return say("complete", "Hand complete. Waiting for the host to deal the next hand.");
    if (state.street === "SHOWDOWN") return say("showdown", "Showdown. Waiting for the result.");
    if (state.myLegalActions) return say("mine", "Your turn");
    const prefix = !me ? "" : me.folded ? "You folded. " : me.allIn ? "You're all-in. " : "";
    const actor = (state.seats || []).find((s) => s.isCurrentActor);
    if (actor && actor.seatNumber !== mySeatNumber) return say("waiting", prefix + "Waiting for ", actor.displayName, " to act");
    return say("waiting", prefix + "Waiting for the table to continue.");
  }
  function turnPlainText(turn) {
    return turn.before + (turn.name !== null && turn.name !== undefined ? turn.name : "") + (turn.after || "");
  }
  function turnHtml(turn) {
    return turn.before + (turn.name !== null && turn.name !== undefined ? escapeHtml(turn.name || "") : "") + (turn.after || "");
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Chrome (redrawn on successful polls — contains no editable control)
  // ------------------------------------------------------------------------------------------------------------------------------

  // Poker Playtest UX Slice (showdown transparency, §6-8): every
  // revealed (non-folded) seat's own line — "{name} won/lost/showed/shared the pot —
  // {hand}" — built from data GET_TABLE_STATE already returns in full
  // to every caller once street reaches COMPLETE (handResult.
  // showdownHands). `descr` falls back to `rankName` for any hand
  // settled before that Slice shipped (a real production case:
  // existing poker_hand_results rows have no `descr` field at all) so
  // older completed hands still show something truthful, just coarser.
  // Folded seats are never present in showdownHands at any point — this
  // renders only what the existing, unchanged reveal rule already
  // exposes. Player Table UI Slice 001: each row also shows the revealed
  // cards and that seat's own gross payout, in separate elements so the
  // "{name} won/lost/showed/shared the pot — {hand}" line stays exactly that text.
  //
  // The verb is only as strong as the evidence (see showdownVerbs): "won" = sole payee of a contested pot; "shared the pot" = tied for
  // one; "lost" = received no chips at all; "showed" = received chips only from pots nobody else could contest (for example chips handed
  // back), or the record cannot support a verdict — neither a win nor a loss, so the line just says the hand was shown and lists the payout.
  function buildShowdownLines(state, mySeatNumber) {
    const handResult = state.handResult;
    if (!handResult || !handResult.showdownHands) return "";

    const payoutBySeat = payoutsBySeat(handResult);
    const verbs = showdownVerbs(handResult);
    const seatByNumber = new Map((state.seats || []).map((s) => [s.seatNumber, s]));

    const rows = Object.keys(handResult.showdownHands)
      .map(Number)
      .sort((a, b) => a - b)
      .map((seatNumber) => {
        const entry = handResult.showdownHands[String(seatNumber)];
        const seatInfo = seatByNumber.get(seatNumber);
        const name = resultName(state, seatNumber, mySeatNumber);
        const payout = payoutBySeat[seatNumber] || 0;
        const outcome = verbs.verb(seatNumber);
        const descr = cleanHandDescr(entry.descr || entry.rankName) || "";
        const cards = (entry.cards || (seatInfo && seatInfo.revealedHoleCards) || []).map((c) => renderCard(c, "pk-mini")).join("");
        const stake = putIn(state, seatNumber);
        const payoutHtml = payout > 0 ? `<span class="pk-payout">Payout ${fmt(payout)} chips${stake > 0 ? ` · put in ${fmt(stake)}` : ""}</span>` : "";
        return `<div class="poker-result-row${verbs.explicitWinners.has(seatNumber) ? " pk-winner" : ""}"><span class="pk-reveal-line">${escapeHtml(name)} ${outcome} — ${escapeHtml(descr)}</span><div class="pk-mini-cards">${cards}</div>${payoutHtml}</div>`;
      });

    return rows.join("");
  }

  // Payees that have no showdown line of their own (every payee in a fold-to-one hand; defensively, any unexpected payee at showdown).
  function buildPayoutLines(state, mySeatNumber, skipSeats) {
    const handResult = state.handResult;
    if (!handResult) return "";
    const payoutBySeat = payoutsBySeat(handResult);
    return Object.keys(payoutBySeat)
      .map(Number)
      .filter((n) => payoutBySeat[n] > 0 && !skipSeats.has(n))
      .sort((a, b) => a - b)
      .map((seatNumber) => {
        const payeeName = resultName(state, seatNumber, mySeatNumber);
        const stake = putIn(state, seatNumber);
        return `<div class="poker-result-row pk-payout-row"><span class="pk-payee">${escapeHtml(payeeName)} received ${fmt(payoutBySeat[seatNumber])} chips${stake > 0 ? ` (put in ${fmt(stake)})` : ""}</span></div>`;
      })
      .join("");
  }

  // The winner of a hand that ended without a showdown, or null. Named only when the evidence is unambiguous: exactly one payee, that
  // seat is not folded, every pot lists only that seat as eligible, and every other seat that was dealt in is marked folded (so
  // "everyone else in the hand folded" is itself true).
  function soleFoldWinner(state) {
    const hr = state.handResult;
    const payoutBySeat = payoutsBySeat(hr);
    const payeeSeats = Object.keys(payoutBySeat).map(Number).filter((n) => payoutBySeat[n] > 0);
    const sole = payeeSeats.length === 1 ? payeeSeats[0] : null;
    const soleSeat = sole === null ? null : findSeat(state, sole);
    const unambiguous =
        sole !== null &&
        !!soleSeat &&
        !soleSeat.folded &&
        (hr.pots || []).length > 0 &&
        hr.pots.every((p) => Array.isArray(p.eligibleSeatNumbers) && p.eligibleSeatNumbers.length === 1 && p.eligibleSeatNumbers[0] === sole) &&
        (state.seats || []).every((x) => x.seatNumber === sole || !x.inCurrentHand || x.folded);
    return unambiguous ? sole : null;
  }

  function buildResultHtml(state, mySeatNumber) {
    const hr = state.handResult;
    if (!hr) return "";
    const payoutBySeat = payoutsBySeat(hr);
    const payeeSeats = Object.keys(payoutBySeat).map(Number).filter((n) => payoutBySeat[n] > 0).sort((a, b) => a - b);
    const showdown = !!hr.showdownHands;
    const me = findSeat(state, mySeatNumber);
    const played = !!(me && me.inCurrentHand);
    const myPayout = payoutBySeat[mySeatNumber] || 0;

    let headlineHtml = "Hand complete";
    let detail = "";
    let iWon = false;
    let announcesWinner = false; // gold: only a card that names who won (or who tied)
    let partsNote = false;
    let sub;

    if (showdown) {
      sub = `Hand ${escapeHtml(String(state.currentHandOrdinal))} · Showdown`;
      // The headline stays neutral. Who won which pot is stated per player below, and only where the record supports it.
      const verbs = showdownVerbs(hr);
      iWon = verbs.explicitWinners.has(mySeatNumber);
      announcesWinner = verbs.explicitWinners.size > 0;
      // "No chips" is a statement about the record, so it is made only when the record is complete enough to bear it out.
      if (played && myPayout > 0) detail = `Your payout: ${fmt(myPayout)} chips${putIn(state, mySeatNumber) > 0 ? ` (you put in ${fmt(putIn(state, mySeatNumber))})` : ""}`;
      else if (played && verbs.usable) detail = "You received no chips this hand.";
      partsNote = verbs.partsDiffer;
    } else {
      sub = `Hand ${escapeHtml(String(state.currentHandOrdinal))} · Ended without a showdown`;
      const sole = soleFoldWinner(state);
      if (sole !== null) {
        announcesWinner = true;
        if (sole === mySeatNumber) {
          iWon = true;
          headlineHtml = "You won — everyone else in the hand folded";
          detail = `Your payout: ${fmt(myPayout)} chips${putIn(state, mySeatNumber) > 0 ? ` (you put in ${fmt(putIn(state, mySeatNumber))})` : ""}`;
        } else {
          const winnerName = resultName(state, sole, mySeatNumber);
          headlineHtml = `${escapeHtml(winnerName)} won — everyone else in the hand folded`;
        }
      }
    }

    const showdownLines = buildShowdownLines(state, mySeatNumber);
    // Seats already described above (a showdown line of their own, or the viewer's own payout in the headline) get no second line.
    const listed = new Set(showdown ? Object.keys(hr.showdownHands).map(Number) : []);
    if (!showdown && iWon) listed.add(mySeatNumber);
    const payoutLines = buildPayoutLines(state, mySeatNumber, listed);
    const anyPayout = payeeSeats.length > 0;

    return `<div data-slot="result" class="pk-panel poker-result-card${announcesWinner ? " ug-win" : ""}${iWon ? " poker-result-win" : ""}" role="group" aria-label="Hand result">
      <div class="pk-result-sub">${sub}</div>
      <div class="pk-result-headline">${headlineHtml}</div>
      ${detail ? `<div class="pk-result-detail">${detail}</div>` : ""}
      ${showdownLines}
      ${payoutLines}
      ${anyPayout ? `<p class="pk-note">Payout is the number of chips a player received this hand. "Put in" is the chips that player bet.</p>` : ""}
      ${partsNote ? `<p class="pk-note">Chips are paid out in separate parts. A hand can be paid from a part that a stronger hand could not take part in.</p>` : ""}
    </div>`;
  }

  // The players list (stacks, chips put in, statuses). It belongs to the information panel BELOW the green table, not to the table.
  function buildSeatsHtml(state, mySeatNumber) {
    const inProgress = handInProgress(state);
    const betting = bettingOpen(state);
    const hasHand = !!state.currentHandId;
    const rows = state.seats.map((s) => {
      const classes = ["seat-row"];
      if (s.seatNumber === mySeatNumber) classes.push("is-me");
      if (betting && s.isCurrentActor) classes.push("is-turn");
      if (hasHand && s.folded) classes.push("is-folded");
      const badges = [
        hasHand && s.isDealer ? '<span class="seat-badge">Dealer</span>' : "",
        betting && s.isCurrentActor ? '<span class="seat-badge turn">Acting</span>' : "",
        hasHand && s.allIn ? '<span class="seat-badge allin">All-in</span>' : "",
        hasHand && s.folded ? '<span class="seat-badge out">Folded</span>' : "",
        s.away && s.stack > 0 ? '<span class="seat-badge wait">Sitting out</span>' : "",
        hasHand && !s.inCurrentHand && !(s.away && s.stack > 0) ? `<span class="seat-badge wait">${s.stack > 0 ? "Joins next hand" : "Out of chips"}</span>` : "",
      ].join("");
      const left = chipsLeft(s, inProgress);
      const inPot = inProgress && s.committedThisHand > 0 ? `<span class="pk-seat-pot">${fmt(s.committedThisHand)} in the pot</span>` : "";
      return `<div class="${classes.join(" ")}" role="listitem">
        <span class="seat-name">${escapeHtml(s.displayName)}${s.seatNumber === mySeatNumber ? " (you)" : ""}</span>
        <span class="pk-seat-chips"><span class="seat-stack"><span class="pk-seat-left">${fmt(left)}</span> ${inProgress ? "chips left" : "chips"}</span> ${inPot}</span>
        ${badges ? `<span class="pk-seat-tags">${badges}</span>` : ""}
      </div>`;
    });
    return `<div role="group" aria-label="Players">
      <div class="pk-title"><span>Players</span> <span class="pk-count">${state.seats.length}</span></div>
      <div class="seat-list" role="list">${rows.join("")}</div>
    </div>`;
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // THE GREEN PLAYING TABLE. One continuous felt surface (#poker-table) holds everything needed to act, as sections told apart by
  // labels, spacing and hairline dividers (not by separate cards): whose turn it is, the pot, the community cards, the player's own
  // cards, the actions with the amount field, and the connection notice. The sections below are the part of it rebuilt on every poll;
  // the actions (which hold the editable field) and the notice are the stable parts — see ensureShell().
  // ------------------------------------------------------------------------------------------------------------------------------

  // Whose turn it is, in words (the colour is only emphasis). It stays inside the table so nobody has to scroll to learn whether to act.
  // (data-slot names a section for redraw(); data-parts marks an element whose children are redrawn one by one; data-deal holds the
  // hand those children belong to, so a new hand always gets new elements.)
  // While somebody has a turn clock running, the turn line carries an empty clock: its seconds are written into it every second by
  // paintClock(), never by a redraw, so it neither flickers nor restarts anything.
  function buildTurnHtml(turn) {
    const clock = turn.clock ? `<span class="pk-clock" aria-hidden="true"></span>` : "";
    return `<div data-slot="turn" class="pk-turn is-${turn.kind}" role="group" aria-label="Whose turn">${turnHtml(turn)}${clock}</div>`;
  }
  const handKey = (state) => escapeHtml(String(state.currentHandId || ""));

  // The croupier's hands and the deck: a picture only (the rotating dealer BUTTON is the "D" at a seat).
  function buildDealerHtml() {
    return `<div data-slot="dealer" class="pk-sec pk-dealer" aria-hidden="true"><div class="pk-dealer-art"></div></div>`;
  }

  function buildPotHtml(state) {
    if (!state.currentHandId) return "";
    const inProgress = handInProgress(state);
    return `<div data-slot="pot" class="pk-sec pk-pot">
      <div class="pk-potrow">
        <span class="pk-pot-label">${inProgress ? "Pot" : "Final pot"}</span>
        <span class="pk-pot-value">${fmt(state.pot)}</span>
        <span class="pk-pot-unit">chips</span>
      </div>
      ${inProgress ? "" : `<p class="pk-pot-note">All the chips bet this hand, already paid out.</p>`}
    </div>`;
  }

  function buildBoardHtml(state) {
    if (!state.currentHandId) return "";
    const board = state.board || [];
    const slots = [];
    for (let i = 0; i < 5; i++) slots.push(board[i] ? renderCard(board[i]) : `<div class="playing-card slot" aria-hidden="true"></div>`);
    const boardLabel = board.length ? "Community cards: " + board.map(cardName).join(", ") : "Community cards: none yet";
    return `<div data-slot="board" data-parts class="pk-sec pk-board">
      <div class="pk-board-label pk-sr-only"><span>Community cards</span> <span class="pk-count">${board.length} of 5</span></div>
      <div data-parts data-deal="${handKey(state)}" class="board-cards" role="group" aria-label="${boardLabel}">${slots.join("")}</div>
    </div>`;
  }

  function buildHandHtml(state, mySeatNumber) {
    // Poker End Table Lifecycle Slice: a closed table shows only the terminal message (in the turn line); the private cards are dropped.
    if (isClosed(state) || !state.myHoleCards) return "";
    const me = findSeat(state, mySeatNumber);
    const folded = !!(me && me.folded);
    const hr = state.handResult;
    const revealed = !!(hr && hr.showdownHands && hr.showdownHands[String(mySeatNumber)]);
    const note = folded ? `<span class="seat-badge out">Folded</span>` : revealed ? "" : `<span class="pk-private">Only you can see these</span>`;
    return `<div data-slot="hand" data-parts class="pk-sec pk-hand${folded ? " is-folded" : ""}" role="group" aria-label="Your cards">
      <div class="pk-title"><span>Your cards</span>${note}</div>
      <div data-parts data-deal="${handKey(state)}" class="hole-cards">${state.myHoleCards.map((c) => renderCard(c)).join("")}</div>
    </div>`;
  }

  const initialOf = (name) => escapeHtml((Array.from(String(name).trim())[0] || "?").toLocaleUpperCase());

  // Gold at a seat follows the same evidence as the result card: showdown winners as showdownVerbs() states them, or the one
  // unambiguous winner of a hand everyone else folded.
  function winnerSeats(state) {
    const hr = state.handResult;
    if (!hr) return new Set();
    if (hr.showdownHands) return showdownVerbs(hr).explicitWinners;
    const sole = soleFoldWinner(state);
    return new Set(sole === null ? [] : [sole]);
  }

  // One place along the curve. Its two parts (cards, then everything else) are redrawn apart, so a change of chips or turn never
  // touches a card in flight.
  function buildSpotHtml(state, number, mySeatNumber, winners) {
    const player = findSeat(state, number);
    const spot = (classes, label, cards, info) =>
      `<div data-parts class="pk-spot pk-p${Number(number)}${classes}" role="group" aria-label="${label}">` +
      `<div data-parts data-deal="${handKey(state)}" class="pk-spot-cards">${cards}</div>` +
      `<div class="pk-spot-info">${info}</div></div>`;
    if (!player) {
      return spot(" is-empty", `Seat ${number + 1}: empty`, "", `<div class="pk-spot-face"><span class="pk-spot-initial" aria-hidden="true">${number + 1}</span></div><span class="pk-spot-label" aria-hidden="true">Empty</span>`);
    }
    const hasHand = !!state.currentHandId;
    const me = number === mySeatNumber;
    const acting = bettingOpen(state) && player.isCurrentActor;
    const folded = hasHand && player.folded;
    const waiting = hasHand && !player.inCurrentHand;
    const away = !!player.away && player.stack > 0;
    const winner = winners.has(number);
    const shown = hasHand && Array.isArray(player.revealedHoleCards) ? player.revealedHoleCards : null;
    let cards = "";
    if (shown) cards = shown.map((c) => renderCard(c, "pk-peek")).join("");
    else if (hasHand && !isClosed(state) && player.inCurrentHand && !player.folded) cards = renderCard(null, "pk-tiny") + renderCard(null, "pk-tiny");

    const mark = (cls, text) => `<span class="pk-spot-mark ${cls}">${text}</span>`;
    const marks = [
      acting ? `<span class="pk-sr-only">Acting</span>` : "",
      bettingOpen(state) && player.committedThisStreet > 0 ? mark("is-bet", `<span class="pk-sr-only">Bet</span> <span>${fmt(player.committedThisStreet)}</span>`) : "",
      hasHand && player.allIn ? mark("is-allin", "All-in") : "",
      folded ? mark("is-out", "Folded") : "",
      winner ? mark("is-win", "Winner") : "",
      away ? mark("is-out", "Sitting out") : "",
      waiting && !away ? `<span class="pk-sr-only">${player.stack > 0 ? "Joins next hand" : "Out of chips"}</span>` : "",
    ].join("");
    const button = hasHand && player.isDealer ? `<span class="pk-spot-button"><span aria-hidden="true">D</span><span class="pk-sr-only">Dealer button</span></span>` : "";
    const classes = [me ? "is-me" : "", acting ? "is-turn" : "", folded ? "is-folded" : "", waiting ? "is-waiting" : "", away ? "is-away" : "", winner ? "is-winner" : ""]
      .filter(Boolean)
      .map((c) => " " + c)
      .join("");
    return spot(
      classes,
      `Seat ${number + 1}: ${escapeHtml(player.displayName)}${me ? " (you)" : ""}`,
      cards,
      `<div class="pk-spot-face"><span class="pk-spot-initial" aria-hidden="true">${initialOf(player.displayName)}</span>${button}</div>` +
        `<span class="pk-spot-name" aria-hidden="true">${escapeHtml(player.displayName)}</span>` +
        (me ? `<span class="pk-spot-you" aria-hidden="true">You</span>` : "") +
        `<span class="pk-spot-chips"><span>${fmt(chipsLeft(player, handInProgress(state)))}</span> <span class="pk-sr-only">chips</span></span>` +
        marks
    );
  }

  // Six places, always. (A seat number beyond them cannot exist any more; the guard stays so nobody is ever left off the screen.)
  function buildRingHtml(state, mySeatNumber) {
    const numbers = Array.from({ length: TABLE_SEATS }, (_, i) => i);
    (state.seats || []).forEach((s) => {
      if (Number.isInteger(s.seatNumber) && numbers.indexOf(s.seatNumber) === -1) numbers.push(s.seatNumber);
    });
    const winners = winnerSeats(state);
    const spots = numbers.map((n) => buildSpotHtml(state, n, mySeatNumber, winners)).join("");
    return `<div data-slot="ring" data-parts class="pk-sec pk-ring" role="group" aria-label="Seats at the table"><div class="pk-rail" aria-hidden="true"></div>${spots}</div>`;
  }

  // The part of the table redrawn on every successful poll. It contains nothing editable.
  function buildChromeHtml(state, mySeatNumber, turn) {
    return [buildTurnHtml(turn), buildDealerHtml(), buildPotHtml(state), buildBoardHtml(state), buildRingHtml(state, mySeatNumber), buildHandHtml(state, mySeatNumber)].join("");
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Redrawing without restarting anything. A CSS animation starts again whenever its element is new or moved, so an element is
  // replaced only when the HTML generated for it differs from the HTML it was made from, and kept elements are never moved.
  // ------------------------------------------------------------------------------------------------------------------------------

  const DRAWN = new WeakMap(); // element on screen -> the element this module generated it from, never touched afterwards

  function adopt(made) {
    const copy = made.cloneNode(true);
    (function link(onScreen, source) {
      DRAWN.set(onScreen, source);
      for (let i = 0; i < source.children.length; i++) link(onScreen.children[i], source.children[i]);
    })(copy, made);
    return copy;
  }

  function update(onScreen, next) {
    const was = DRAWN.get(onScreen);
    if (was.outerHTML === next.outerHTML) return;
    const inPlace = next.hasAttribute("data-parts") && was.getAttribute("data-deal") === next.getAttribute("data-deal") && was.children.length === next.children.length;
    if (!inPlace) {
      onScreen.replaceWith(adopt(next));
      return;
    }
    new Set([...was.getAttributeNames(), ...next.getAttributeNames()]).forEach((name) => {
      const value = next.getAttribute(name);
      if (was.getAttribute(name) === value) return;
      if (value === null) onScreen.removeAttribute(name);
      else onScreen.setAttribute(name, value);
    });
    for (let i = 0; i < next.children.length; i++) update(onScreen.children[i], next.children[i]);
    DRAWN.set(onScreen, next);
  }

  // Brings root's children to what `html` describes. Anything not drawn from here (the "Out of date" tag) is removed.
  function redraw(root, html) {
    const template = root.ownerDocument.createElement("template");
    template.innerHTML = html;
    const wanted = Array.from(template.content.children);
    const slot = (el) => el.getAttribute("data-slot") || el.outerHTML;
    const keys = new Set(wanted.map(slot));
    Array.from(root.children).forEach((el) => {
      if (!DRAWN.has(el) || !keys.has(slot(DRAWN.get(el)))) el.remove();
    });
    wanted.forEach((next, i) => {
      const here = root.children[i];
      if (here && slot(DRAWN.get(here)) === slot(next)) update(here, next);
      else root.insertBefore(adopt(next), here || null);
    });
    while (root.children.length > wanted.length) root.lastElementChild.remove();
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Dealing. The animation is in the stylesheet: .pk-deal flies a card from the deck, .pk-flip turns it face up, .pk-dN is its
  // turn in the queue. The classes are added to elements just drawn, and are not part of the generated HTML, so a later poll that
  // generates the same card leaves the element (and its animation) alone.
  // ------------------------------------------------------------------------------------------------------------------------------

  // The dealt seats by number, starting after the dealer button (the server's own dealing order).
  function dealingOrder(state) {
    const numbers = (state.seats || []).filter((s) => s.inCurrentHand).map((s) => Number(s.seatNumber)).sort((a, b) => a - b);
    const dealer = (state.seats || []).find((s) => s.isDealer);
    const at = dealer ? numbers.indexOf(dealer.seatNumber) : -1;
    return numbers.slice(at + 1).concat(numbers.slice(0, at + 1));
  }

  // `before` is what the previous successful response showed; a first render has none, so nothing already on the table is replayed.
  // Returns how many cards are in the queue when community cards are among them, else 0.
  function dealNewCards(chrome, state, before) {
    if (!state.currentHandId || isClosed(state)) return 0;
    const newHand = state.currentHandId !== before.handId;
    let turn = 0;
    let thrown = 0;
    const animate = (card, motion) => {
      if (card) card.classList.add(motion, "pk-d" + Math.min(turn, 19));
    };
    if (newHand) {
      const order = dealingOrder(state);
      for (let round = 0; round < 2; round++) {
        for (const number of order) {
          animate(chrome.querySelectorAll(`.pk-spot.pk-p${number} .playing-card`)[round], "pk-deal");
          turn++;
          thrown++;
        }
      }
      // Once the round is over, the player's own two cards turn face up.
      chrome.querySelectorAll(".hole-cards > .playing-card").forEach((card) => {
        animate(card, "pk-flip");
        turn++;
      });
    }
    const board = chrome.querySelectorAll(".board-cards > .playing-card");
    let community = 0;
    for (let i = newHand ? 0 : before.board; i < (state.board || []).length; i++) {
      animate(board[i], "pk-deal");
      turn++;
      thrown++;
      community++;
    }
    if (thrown) moveDealerHands(chrome, thrown);
    return community ? turn : 0;
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // The winner is told only once the community cards have landed. What tells it (the turn line, the gold at the seats, the result
  // card) gets .pk-reveal and a .pk-dN wait, only on an element drawn just now, so nothing already seen is taken back.
  // ------------------------------------------------------------------------------------------------------------------------------

  const DEAL_STEP_MS = 180; // one .pk-dN step in the stylesheet
  const WINNER_PARTS = ".pk-turn, .pk-spot.is-winner .pk-spot-initial, .pk-spot.is-winner .pk-spot-name, .pk-spot-mark.is-win, .poker-result-card";

  // `shown` is what was on screen before this redraw. The queue is remembered, so a result that arrives while the cards are still
  // flying waits for what is left of it.
  function holdWinner(container, state, ctx, queued, shown) {
    const now = Date.now();
    // Two steps past the queue: the last card has landed by then.
    if (queued) ctx.landing = { handId: state.currentHandId, at: now + (queued + 2) * DEAL_STEP_MS };
    const landing = ctx.landing;
    if (state.street !== "COMPLETE" || !landing || landing.handId !== state.currentHandId || landing.at <= now) return;
    const wait = Math.min(Math.ceil((landing.at - now) / DEAL_STEP_MS), 19);
    container.querySelectorAll(WINNER_PARTS).forEach((el) => {
      if (!shown.has(el)) el.classList.add("pk-reveal", "pk-d" + wait);
    });
  }

  // One small throwing motion per card. A fresh element is what starts the motion again.
  function moveDealerHands(chrome, cards) {
    const art = chrome.querySelector(".pk-dealer-art");
    if (!art) return;
    const fresh = adopt(DRAWN.get(art));
    fresh.classList.add("pk-throwing", "pk-throws-" + Math.min(cards, 17));
    art.replaceWith(fresh);
  }

  // While the table is out of date a small tag sits in the table's own top band. It is positioned out of the flow (CSS reserves the band
  // in every state), so it cannot take a line of its own, whatever the width or the size of the pot: appearing or clearing moves
  // nothing. The full notice is the last thing in the table, below the controls, and a short reminder appears right under the controls.
  function markStale(chrome) {
    if (!chrome.querySelector(".pk-stale-tag")) {
      const tag = document.createElement("span");
      tag.className = "pk-stale-tag";
      tag.textContent = "Out of date";
      chrome.appendChild(tag);
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // THE INFORMATION PANEL, outside the green table, on the ordinary page background: the hand result, the players with their stacks
  // and statuses, and the room, hand and street details.
  // ------------------------------------------------------------------------------------------------------------------------------

  function buildRoomHtml(state) {
    const live = bettingOpen(state);
    const street = state.street;
    const pills = [`<span class="status-pill">Table ${escapeHtml(state.roomCode)}</span>`];
    if (state.currentHandOrdinal) pills.push(`<span class="status-pill">Hand ${escapeHtml(String(state.currentHandOrdinal))}</span>`);
    if (isClosed(state)) {
      pills.push(`<span class="status-pill pk-street idle">Table ended</span>`);
    } else if (street && STREET_LABELS[street]) {
      pills.push(`<span class="status-pill pk-street${live ? "" : " idle"}">${STREET_LABELS[street]}</span>`);
    } else {
      pills.push(`<span class="status-pill pk-street idle">No hand in progress</span>`);
    }
    const note = !isClosed(state) && street && STREET_NOTES[street] ? `<span class="pk-street-note">${STREET_NOTES[street]}</span>` : "";
    // A tournament table's own block comes first, above the room details (nothing else for any other table).
    return `${buildTournamentHtml(state)}<div class="pk-room" role="group" aria-label="Table details">
      <div class="pk-title"><span>Table details</span></div>
      <div class="pk-status">${pills.join("")}${note}</div>
    </div>`;
  }

  // A TOURNAMENT table only (state.tournament is there for no other table): the level the blind clock is at, the blinds in play, when
  // they rise and to what, the time limit if there is one, how the table ends, and, once it is over, where this player finished.
  // The countdowns are empty spans the clock ticker fills (paintClock), exactly as the turn clock is.
  function buildTournamentHtml(state) {
    const t = state.tournament;
    if (!t) return "";
    const closed = isClosed(state);
    const pills = [`<span class="status-pill">Level ${escapeHtml(String(t.level))}</span>`, `<span class="status-pill">Blinds ${escapeHtml(String(state.smallBlind))} / ${escapeHtml(String(state.bigBlind))}</span>`];
    if (!closed && t.started && typeof t.nextLevelInMs === "number" && t.nextLevelBlinds) {
      pills.push(
        `<span class="status-pill">Next level ${escapeHtml(String(t.nextLevelBlinds.smallBlind))} / ${escapeHtml(String(t.nextLevelBlinds.bigBlind))} in <span class="pk-level-clock"></span></span>`
      );
    }
    if (!closed && t.started && typeof t.timeLeftMs === "number") {
      pills.push(`<span class="status-pill">Time left <span class="pk-limit-clock"></span></span>`);
    }
    const notes = [];
    if (closed) {
      notes.push("The tournament is over.");
      if (typeof state.myFinishPlace === "number") {
        notes.push(state.myFinishPlace === 1 ? "You won the tournament!" : `You finished in place ${state.myFinishPlace}.`);
      }
    } else {
      if (!t.started) notes.push("The clock starts with the first hand.");
      if (t.pendingBlinds) notes.push(`The blinds rise to ${t.pendingBlinds.smallBlind} / ${t.pendingBlinds.bigBlind} with the next hand.`);
      notes.push(t.advanceCount > 1 ? `The table ends when ${t.advanceCount} players are left.` : "The last player with chips wins.");
      notes.push("Players who stop playing still pay the blinds.");
    }
    return `<div class="pk-room pk-tournament" role="group" aria-label="Tournament">
      <div class="pk-title"><span>Tournament</span></div>
      <div class="pk-status">${pills.join("")}${notes.map((n) => `<span class="pk-street-note">${escapeHtml(n)}</span>`).join("")}</div>
    </div>`;
  }

  function buildInfoHtml(state, mySeatNumber) {
    return (
      buildResultHtml(state, mySeatNumber) +
      `<div data-slot="info" class="pk-panel pk-info" role="group" aria-label="Table information">${buildSeatsHtml(state, mySeatNumber)}${buildRoomHtml(state)}</div>`
    );
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Shell, connection notice, and per-container state
  // ------------------------------------------------------------------------------------------------------------------------------

  // One small record per rendered container: request ordering, whether the last poll failed, and whether an action is in flight.
  const CONTEXTS = new WeakMap();
  function getContext(container) {
    let ctx = CONTEXTS.get(container);
    if (!ctx) {
      // viewer is who the last successful response was drawn for: the buttons under the table act for that one.
      ctx = { requestSeq: 0, appliedSeq: 0, stale: false, busy: false, hasRendered: false, lastOkAt: null, announced: "", seen: null, landing: null, viewer: null, hostBusy: false, continueBusy: false, handOver: false, gameOver: false, firstDealer: null, players: [] };
      CONTEXTS.set(container, ctx);
    }
    return ctx;
  }

  // The shell is created once per container and left alone afterwards, so the editable subtree and the notice survive every poll.
  //   #poker-table  the ONE green playing surface: #poker-chrome (turn, dealer, pot, community cards, seats, the player's cards),
  //                 #poker-action-area (the actions and amount field, rebuilt only when the decision changes) and #poker-notice (the
  //                 connection notice, last, so it never moves the controls)
  //   #poker-info   outside the table: the hand result, the players, the room details (the parts that changed are redrawn)
  // Between the two come #poker-host-controls (the creator) or #poker-continue (another seat, when the host is late); the creator
  // also has #poker-room-code above the table.
  function ensureShell(container, ctx) {
    container.classList.add("pk-root");
    let live = container.querySelector("#poker-live");
    let table = container.querySelector("#poker-table");
    let chrome = container.querySelector("#poker-table > #poker-chrome");
    let area = container.querySelector("#poker-table > #poker-action-area");
    let notice = container.querySelector("#poker-table > #poker-notice");
    let info = container.querySelector("#poker-info");
    if (!live || !table || !chrome || !area || !notice || !info) {
      container.innerHTML =
        `<div id="poker-live" class="pk-sr-only" role="status" aria-live="polite"></div>` +
        `<div id="poker-table" class="pk-table felt" role="group" aria-label="Poker table">` +
        `<div id="poker-chrome"></div>` +
        `<div id="poker-action-area"></div>` +
        `<div id="poker-notice" class="pk-notice" role="alert" hidden></div>` +
        `</div>` +
        `<div id="poker-info"></div>`;
      live = container.querySelector("#poker-live");
      table = container.querySelector("#poker-table");
      chrome = container.querySelector("#poker-chrome");
      area = container.querySelector("#poker-action-area");
      notice = container.querySelector("#poker-notice");
      info = container.querySelector("#poker-info");
      ctx.stale = false;
      ctx.busy = false;
      ctx.hasRendered = false;
      ctx.lastOkAt = null;
      ctx.announced = "";
      ctx.seen = null;
      ctx.landing = null;
    }
    return { live, table, chrome, area, notice, info };
  }

  // The notice is built with DOM text (never markup): its text can include a message returned by the server.
  function setNotice(notice, title, lines) {
    if (!title) {
      if (!notice.hidden) {
        notice.hidden = true;
        notice.replaceChildren();
      }
      return;
    }
    const signature = title + "\n" + lines.join("\n");
    if (!notice.hidden && notice.dataset.signature === signature) return;
    const titleEl = document.createElement("div");
    titleEl.className = "pk-notice-title";
    titleEl.textContent = title;
    const kids = [titleEl];
    lines.forEach((line) => {
      const p = document.createElement("p");
      p.className = "pk-notice-line";
      p.textContent = line;
      kids.push(p);
    });
    notice.replaceChildren(...kids);
    notice.dataset.signature = signature;
    notice.hidden = false;
  }

  function timeLabel(date) {
    try {
      return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch (e) {
      return date.toISOString();
    }
  }

  const ACTIONS_PAUSED = "Actions are paused until the table refreshes.";

  // While the last poll failed, or while an action is in flight, no consequential button can be pressed. The amount field stays editable.
  // While the table is out of date the same fact is also said in a short line directly under the controls (the message line is the last
  // thing in the action area, so writing it moves nothing above it), and taken back when the table refreshes. Only an empty line or a
  // "Sending…" line is replaced; a failure message from an earlier action is never overwritten, here or by a press of Enter.
  function syncActionState(container, ctx) {
    syncHostControls(container, ctx);
    const area = container.querySelector("#poker-action-area");
    if (!area) return;
    const blocked = ctx.busy || ctx.stale;
    area.querySelectorAll(".action-btn").forEach((b) => {
      b.disabled = blocked;
    });
    const msg = area.querySelector("#action-msg");
    if (!msg) return;
    const kind = msg.dataset.kind || "";
    if (ctx.stale && !ctx.busy) {
      if (msg.textContent === "" || kind === "sending") {
        msg.className = "msg error";
        msg.dataset.kind = "paused";
        msg.textContent = ACTIONS_PAUSED;
      }
    } else if (!ctx.stale && kind === "paused") {
      msg.className = "msg";
      msg.dataset.kind = "";
      msg.textContent = "";
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Under the table. The creator starts hands and ends the table from there; before the first hand they may say who deals it. Without
  // this table's host key nothing is added for them. Any other seat gets one "Continue", only once the host is late.
  // ------------------------------------------------------------------------------------------------------------------------------

  const END_TABLE_QUESTION = "End this table? Players will no longer be able to join or start a new hand. This cannot be undone.";
  const END_TABLE_MID_HAND_QUESTION =
    "A hand is being played. If you end the table now, that hand is cancelled and its chips are not counted. End the table?";
  const CLOCK_WARNING = "10 seconds left to act.";
  const HAND_RUNNING_HINT = "A hand is in progress. Continue works when it ends; you can end the table at any time.";
  const WAITING_FOR_AWAY_HINT = "Not enough players are ready. The others are away until they tap I'm back.";
  const AWAY_LINE = "You're sitting out because your time ran out. Tap I'm back to be dealt into the next hand.";
  const UNREACHABLE = "Could not reach the server. Check your connection and try again.";

  function say(panel, text, isError) {
    const line = panel.querySelector(".msg");
    line.className = isError ? "msg error" : "msg";
    line.textContent = text;
  }

  // "Automatic" plus every seated player with chips, as toggle buttons. Redrawn like the table, so a button that stays keeps its focus.
  function drawDealerChoices(panel, ctx) {
    const choice = (number, label) =>
      `<button type="button" data-slot="d${number === null ? "" : Number(number)}" data-parts class="pk-choice" data-dealer="${number === null ? "" : Number(number)}" aria-pressed="${number === ctx.firstDealer}">${label}</button>`;
    redraw(
      panel.querySelector(".pk-choices"),
      choice(null, "Automatic") + ctx.players.map((p) => choice(p.seatNumber, `<span class="pk-choice-name">${escapeHtml(p.displayName)}</span>`)).join("")
    );
  }

  function renderHostControls(container, viewer, state, ctx, info) {
    let panel = container.querySelector("#poker-host-controls");
    if (!hostTokenFor(viewer) || isClosed(state)) {
      if (panel) panel.remove();
      return;
    }
    if (!panel) {
      panel = container.ownerDocument.createElement("div");
      panel.id = "poker-host-controls";
      panel.className = "pk-panel pk-host";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", "Host controls");
      panel.innerHTML =
        `<div class="pk-title"><span>You are the host</span></div>` +
        `<div class="pk-first-dealer" role="group" aria-label="Who deals first?" hidden>` +
        `<div class="pk-title"><span>Who deals first?</span></div><div class="pk-choices"></div></div>` +
        `<div class="pk-host-buttons">` +
        `<button type="button" class="pk-host-btn is-start" data-host="hand"></button>` +
        `<button type="button" class="pk-host-btn is-end" data-host="close">End Table</button>` +
        `</div>` +
        `<p class="pk-host-hint"></p>` +
        `<p class="msg" role="status"></p>`;
      panel.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.host) {
          hostCommand(container, ctx, button.dataset.host);
          return;
        }
        ctx.firstDealer = button.dataset.dealer === "" ? null : Number(button.dataset.dealer);
        drawDealerChoices(panel, ctx);
      });
      ctx.hostBusy = false;
      ctx.startLabel = null;
      ctx.firstDealer = null;
      container.insertBefore(panel, info);
    }
    ctx.handOver = !state.currentHandId || state.street === "COMPLETE";
    ctx.gameOver = !!chipHolder(state);
    // Why Continue waits: the creator sees the reason, and that the other button does not wait.
    const hint = panel.querySelector(".pk-host-hint");
    // Between hands, with chips on two or more seats but fewer than two players ready: the table is waiting for people who have gone.
    const seatList = Array.isArray(state.seats) ? state.seats : [];
    const waitingForAway =
      !!state.currentHandId && !ctx.gameOver && seatList.filter((s) => s.stack > 0).length >= 2 && seatList.filter((s) => s.stack > 0 && !s.away).length < 2;
    const hintText = !ctx.handOver ? HAND_RUNNING_HINT : waitingForAway ? WAITING_FOR_AWAY_HINT : "";
    if (hint.textContent !== hintText) hint.textContent = hintText;
    const startLabel = state.currentHandId ? "Continue" : "Start game";
    if (ctx.startLabel !== startLabel) {
      ctx.startLabel = startLabel;
      panel.querySelector('[data-host="hand"]').textContent = startLabel;
    }
    const first = !state.currentHandId;
    panel.querySelector(".pk-first-dealer").hidden = !first;
    ctx.players = first ? (state.seats || []).filter((p) => p.stack > 0).sort((a, b) => a.seatNumber - b.seatNumber) : [];
    if (!ctx.players.some((p) => p.seatNumber === ctx.firstDealer)) ctx.firstDealer = null;
    if (first) drawDealerChoices(panel, ctx);
    else panel.querySelector(".pk-choices").replaceChildren();
  }

  function renderContinue(container, viewer, state, ctx, info) {
    let panel = container.querySelector("#poker-continue");
    // The server says when (null or a wait in milliseconds until then); nothing is shown before it says 0.
    const late = !viewer.spectator && !hostTokenFor(viewer) && !isClosed(state) && state.continueAvailableInMs === 0;
    if (!late) {
      if (panel) panel.remove();
      return;
    }
    if (panel) return;
    panel = container.ownerDocument.createElement("div");
    panel.id = "poker-continue";
    panel.className = "pk-panel pk-continue";
    panel.innerHTML =
      `<p class="pk-continue-line">The host hasn't continued. Anyone at the table can deal.</p>` +
      `<button type="button" class="pk-host-btn is-start">Continue</button>` +
      `<p class="msg" role="status"></p>`;
    panel.querySelector("button").addEventListener("click", () => continueGame(container, ctx));
    ctx.continueBusy = false;
    container.insertBefore(panel, info);
  }

  // A player whose time ran out turn after turn is sitting out (the server says so: their seat is `away`). Their own screen says why and
  // gives them the one button that brings them back, the way "Continue" appears for a late host. Nobody else sees it.
  function renderAway(container, viewer, state, ctx, info) {
    let panel = container.querySelector("#poker-away");
    const me = viewer.spectator ? null : findSeat(state, viewer.seatNumber);
    if (!(me && me.away) || isClosed(state)) {
      if (panel) panel.remove();
      return;
    }
    if (panel) return;
    panel = container.ownerDocument.createElement("div");
    panel.id = "poker-away";
    panel.className = "pk-panel pk-continue";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "Sitting out");
    panel.innerHTML =
      `<p class="pk-continue-line">${AWAY_LINE}</p>` +
      `<button type="button" class="pk-host-btn is-start">I'm back</button>` +
      `<p class="msg" role="status"></p>`;
    panel.querySelector("button").addEventListener("click", () => sitBackIn(container, ctx));
    ctx.awayBusy = false;
    container.insertBefore(panel, info);
  }

  // "I'm back": the player's own seat key, nothing else. When it works the table is drawn again at once, without the panel.
  async function sitBackIn(container, ctx) {
    const panel = container.querySelector("#poker-away");
    const viewer = ctx.viewer;
    if (!panel || !viewer || viewer.spectator || ctx.awayBusy || ctx.stale) return;
    ctx.awayBusy = true;
    syncHostControls(container, ctx);
    say(panel, "", false);
    const res = await pokerApiFetch(`/api/gaming/poker/tables/${viewer.pokerTableId}/sit-in`, {
      method: "POST",
      headers: { authorization: "Bearer " + viewer.participantToken },
    });
    if (!container.contains(panel)) return;
    if (res.status === 200) {
      await renderPokerTable(container, viewer);
    } else if (res.status === 0) {
      say(panel, UNREACHABLE, true);
    } else {
      say(panel, (res.json && res.json.error) || "Failed to sit back in.", true);
    }
    ctx.awayBusy = false;
    syncHostControls(container, ctx);
  }

  // The QR of a table (every table has one), in `slot`: whoever is next to the creator scans it instead of typing the code. Without the
  // shared QR piece on the page there is none, and the code is all there is.
  function appendRoomQr(slot, roomCode) {
    if (!slot || typeof PokerShare === "undefined") return;
    const qr = PokerShare.qr(roomCode);
    if (qr) slot.appendChild(qr);
  }

  // Open or shut the creator's room code. Shut, the code (and its QR) is not on the screen at all (hidden, so a screen reader skips it too).
  function setRoomCodeOpen(panel, open) {
    panel.setAttribute("data-open", open ? "true" : "false");
    panel.querySelector(".pk-code-toggle").setAttribute("aria-expanded", open ? "true" : "false");
    panel.querySelector(".pk-code-value").hidden = !open;
    const share = panel.querySelector(".pk-share");
    if (share) share.hidden = !open;
  }

  // The creator, seated or not: the room code, large, so people can join from across the room. It is open until the game starts, then
  // shuts by itself every time a hand begins; a tap opens it again (between hands, for a player who is arriving), and the row says how
  // many chairs are free so the creator knows whether anybody can still sit.
  function renderRoomCode(container, viewer, state) {
    let panel = container.querySelector("#poker-room-code");
    if (!hostTokenFor(viewer) || isClosed(state)) {
      if (panel) panel.remove();
      return;
    }
    if (!panel) {
      panel = container.ownerDocument.createElement("div");
      panel.id = "poker-room-code";
      panel.className = "pk-panel pk-code";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", "Table code");
      panel.innerHTML =
        `<button type="button" class="pk-code-toggle" aria-expanded="true" aria-controls="poker-room-code-value">` +
        `<span class="pk-code-label">Table code</span><span class="pk-code-hint"></span><span class="pk-code-chev" aria-hidden="true"></span></button>` +
        `<div class="pk-code-value" id="poker-room-code-value"></div><div class="pk-share"></div>`;
      appendRoomQr(panel.querySelector(".pk-share"), state.roomCode);
      panel.querySelector(".pk-code-toggle").addEventListener("click", () => setRoomCodeOpen(panel, panel.getAttribute("data-open") !== "true"));
      setRoomCodeOpen(panel, true);
      container.insertBefore(panel, container.querySelector("#poker-table"));
    }
    // A hand this panel has not seen yet (the first one, a later one, or the one a new phone arrives in): shut. No hand yet: open.
    const hand = state.currentHandId || "";
    if (panel.getAttribute("data-hand") !== hand) {
      panel.setAttribute("data-hand", hand);
      setRoomCodeOpen(panel, hand === "");
    }
    const value = panel.querySelector(".pk-code-value");
    if (value.textContent !== String(state.roomCode)) value.textContent = String(state.roomCode);
    const chairs = Number.isInteger(state.maxSeats) ? Math.min(state.maxSeats, TABLE_SEATS) : TABLE_SEATS;
    const free = Math.max(0, chairs - (Array.isArray(state.seats) ? state.seats.length : 0));
    const hint = free === 0 ? "Table full" : free === 1 ? "1 free seat" : `${free} free seats`;
    const hintEl = panel.querySelector(".pk-code-hint");
    if (hintEl.textContent !== hint) hintEl.textContent = hint;
  }

  // The creator's Continue works only between hands, and not at all once one seat has every chip; it, and the choice of first dealer,
  // also wait while the table on screen is out of date. End Table never waits for any of that, only for its own request: a table
  // where somebody has stopped playing is a table that cannot be left otherwise.
  function syncHostControls(container, ctx) {
    container.querySelectorAll("#poker-host-controls button").forEach((b) => {
      b.disabled =
        b.dataset.host === "close"
          ? ctx.hostBusy
          : ctx.hostBusy || ctx.stale || !ctx.handOver || (ctx.gameOver && b.dataset.host === "hand");
    });
    container.querySelectorAll("#poker-continue button").forEach((b) => {
      b.disabled = ctx.continueBusy || ctx.stale;
    });
    container.querySelectorAll("#poker-away button").forEach((b) => {
      b.disabled = ctx.awayBusy || ctx.stale;
    });
  }

  // One POST under the table (start a hand, or end the table). Returns false when the page has left that panel meanwhile.
  async function tableCommand(container, panel, viewer, command, token, body) {
    const headers = { authorization: "Bearer " + token };
    if (body) headers["content-type"] = "application/json";
    const res = await pokerApiFetch(`/api/gaming/poker/tables/${viewer.pokerTableId}/${command}`, {
      method: "POST",
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!container.contains(panel)) return false; // draw and fetch nothing
    if (res.status === 200) {
      say(panel, "", false);
      await renderPokerTable(container, viewer);
    } else if (res.status === 0) {
      say(panel, UNREACHABLE, true);
    } else {
      say(panel, (res.json && res.json.error) || (command === "hand" ? "Failed to start hand." : "Failed to end table."), true);
    }
    return true;
  }

  async function hostCommand(container, ctx, command) {
    const panel = container.querySelector("#poker-host-controls");
    const viewer = ctx.viewer;
    const token = viewer && hostTokenFor(viewer);
    if (!panel || !token || ctx.hostBusy) return;
    if (command !== "close" && ctx.stale) return; // ending the table never depends on what is on the screen
    if (command === "close" && !global.confirm(ctx.handOver ? END_TABLE_QUESTION : END_TABLE_MID_HAND_QUESTION)) return;
    // Sent only before the first hand (the choice is dropped once a hand exists); "Automatic" sends no body at all.
    const body = command === "hand" && ctx.firstDealer !== null ? { dealerSeatNumber: ctx.firstDealer } : null;
    ctx.hostBusy = true;
    syncHostControls(container, ctx);
    say(panel, command === "hand" ? "Starting…" : "Ending table…", false);
    if (!(await tableCommand(container, panel, viewer, command, token, body))) return;
    ctx.hostBusy = false;
    syncHostControls(container, ctx);
  }

  // A seated player dealing for a late host, with their own participant token. The server decides whether it is allowed.
  async function continueGame(container, ctx) {
    const panel = container.querySelector("#poker-continue");
    const viewer = ctx.viewer;
    if (!panel || !viewer || ctx.continueBusy || ctx.stale) return;
    ctx.continueBusy = true;
    syncHostControls(container, ctx);
    say(panel, "Starting…", false);
    if (!(await tableCommand(container, panel, viewer, "hand", viewer.participantToken, null))) return;
    ctx.continueBusy = false;
    syncHostControls(container, ctx);
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Choosing a seat, before joining: the same half oval, the free places as buttons.
  // ------------------------------------------------------------------------------------------------------------------------------

  const PICKERS = new WeakMap();

  function buildPickerSpotHtml(number, player) {
    if (player) {
      return (
        `<div data-slot="p${number}" class="pk-spot pk-p${number} is-taken" role="group" aria-label="Seat ${number + 1}: ${escapeHtml(player.displayName)}">` +
        `<span class="pk-spot-initial" aria-hidden="true">${initialOf(player.displayName)}</span>` +
        `<span class="pk-spot-name" aria-hidden="true">${escapeHtml(player.displayName)}</span></div>`
      );
    }
    return (
      `<button type="button" data-slot="p${number}" class="pk-spot pk-p${number} pk-seat-pick" data-seat="${number}" aria-label="Sit in seat ${number + 1}">` +
      `<span class="pk-spot-initial" aria-hidden="true">${number + 1}</span>` +
      `<span class="pk-spot-label" aria-hidden="true">Sit</span></button>`
    );
  }

  function openPicker(container, roomCode) {
    container.classList.add("pk-root");
    container.innerHTML =
      `<div class="pk-table felt pk-picker" role="group" aria-label="Choose your seat">` +
      `<div class="pk-title"><span>Choose your seat</span></div>` +
      (holdsKeyForRoom(roomCode)
        ? `<div class="pk-code" role="group" aria-label="Table code"><div class="pk-title"><span>Table code</span></div><div class="pk-code-value"></div><div class="pk-share"></div></div>`
        : "") +
      `<div class="pk-dealer" aria-hidden="true"><div class="pk-dealer-art"></div></div>` +
      `<div class="pk-ring"></div>` +
      `<p class="pk-note pk-history-note" data-history-note role="status" hidden></p>` +
      `<button type="button" class="pk-host-btn pk-sign-in" data-sign-in="1" hidden>Sign in with your URBANO account</button>` +
      `<button type="button" class="pk-host-btn pk-sign-in" data-history-link="1" hidden>My poker history</button>` +
      `<p class="msg" role="status"></p>` +
      // At a full table that keeps history there is no free chair to tap: the account that holds one comes back with this.
      `<button type="button" class="pk-host-btn pk-sign-in" data-recover="1" hidden>Back to my seat</button>` +
      `<button type="button" class="pk-host-btn pk-retry" data-retry="1" hidden>Try again</button>` +
      `</div>`;
    const code = container.querySelector(".pk-code-value");
    if (code) code.textContent = String(roomCode);
    appendRoomQr(container.querySelector(".pk-share"), roomCode);
    const picker = { shell: container.firstElementChild, seq: 0, picked: null, choosing: false, drawn: false, options: null, recordsHistory: false };
    picker.shell.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.retry) {
        renderSeatPicker(container, picker.options);
        return;
      }
      if (button.dataset.signIn) {
        if (typeof picker.options.signIn === "function") picker.options.signIn();
        return;
      }
      if (button.dataset.historyLink) {
        if (typeof picker.options.openHistory === "function") picker.options.openHistory();
        return;
      }
      if (picker.choosing) return;
      picker.picked = Number(button.dataset.seat);
      // While the page's own join is pending (it returns a promise) a second tap chooses nothing. The page is told whether the table
      // keeps history, since only then does the join carry the account.
      const done = picker.options.onPick(picker.picked, { recordsHistory: picker.recordsHistory });
      if (done && typeof done.then === "function") {
        picker.choosing = true;
        const release = () => {
          picker.choosing = false;
        };
        done.then(release, release);
      }
    });
    PICKERS.set(container, picker);
    return picker;
  }

  // The line above the seats: who the player would sit as, or that an account is needed (every table needs one; nobody sits down
  // without it). A table that keeps history says so too. All of it is plain text (the name is the account's own, set as text).
  function paintHistoryNote(picker, info) {
    const note = picker.shell.querySelector("[data-history-note]");
    const signIn = picker.shell.querySelector("[data-sign-in]");
    const historyLink = picker.shell.querySelector("[data-history-link]");
    note.textContent = "";
    note.hidden = false;
    // The way to the player's own record of the tables they have played: only at a table that keeps one, and only when the page can take them there.
    historyLink.hidden = !info.recordsHistory || typeof picker.options.openHistory !== "function";
    if (info.recordsHistory && info.started) {
      note.textContent = "This game has already started. If you were playing, sign in and tap any free seat to come back to yours.";
    } else if (info.accountName) {
      note.append(info.recordsHistory ? "This table keeps each player's history. You will sit as " : "You will sit as ");
      const name = document.createElement("span");
      name.className = "pk-history-name";
      name.textContent = info.accountName;
      note.append(name);
    } else {
      note.textContent = info.recordsHistory
        ? "This table keeps each player's history, so you need your URBANO account to sit down."
        : "You need your URBANO account to sit down.";
    }
    signIn.hidden = !!info.accountName || typeof picker.options.signIn !== "function";
  }

  // Draws (or refreshes) the seat choice in `container`. After a join that lost its seat to somebody else, calling this again
  // shows the seat as taken and says so.
  async function renderSeatPicker(container, options) {
    let picker = PICKERS.get(container);
    if (!picker || !container.contains(picker.shell) || picker.options.roomCode !== options.roomCode) picker = openPicker(container, options.roomCode);
    picker.options = options;
    const requestId = ++picker.seq;
    const line = picker.shell.querySelector(".msg");
    const retry = picker.shell.querySelector(".pk-retry");
    const say = (text, isError) => {
      line.className = isError ? "msg error" : "msg";
      line.textContent = text;
    };
    if (!picker.drawn) say("Loading seats…", false);

    const res = await loadSeats(options.roomCode);
    // A newer call answers instead, or the page has put this choice away: draw nothing.
    if (requestId !== picker.seq || !container.contains(picker.shell)) return res;
    if (res.status !== 200 || !res.json || !Array.isArray(res.json.seats)) {
      const message = res.status === 0 ? "Could not reach the server. Check your connection and try again." : (res.json && res.json.error) || "Couldn't load the seats.";
      say(String(message), true);
      retry.hidden = false;
      return res;
    }
    // Nobody sits down without an account: say so before anybody taps a seat, and under whose name they would sit. The page may offer
    // the account's name (accountName) and a way to sign in (signIn); without them the note is only the rule. A table that keeps
    // history says so as well, and tells the player where their record is.
    picker.recordsHistory = res.json.recordsHistory === true;
    let accountName = "";
    if (typeof options.accountName === "function") {
      try {
        accountName = String((await options.accountName()) || "").trim();
      } catch (error) {
        accountName = "";
      }
      if (requestId !== picker.seq || !container.contains(picker.shell)) return res;
    }
    paintHistoryNote(picker, { recordsHistory: picker.recordsHistory, started: res.json.started === true, accountName });
    const taken = new Map(res.json.seats.map((s) => [s.seatNumber, s]));
    const count = Number.isInteger(res.json.maxSeats) ? Math.min(res.json.maxSeats, TABLE_SEATS) : TABLE_SEATS;
    const spots = Array.from({ length: count }, (_, n) => buildPickerSpotHtml(n, taken.get(n)));
    redraw(picker.shell.querySelector(".pk-ring"), `<div data-slot="rail" class="pk-rail" aria-hidden="true"></div>` + spots.join(""));
    picker.drawn = true;
    retry.hidden = true;
    if (picker.picked !== null && taken.has(picker.picked)) say("That seat was just taken. Pick another one.", true);
    const full = Array.from({ length: count }, (_, n) => n).every((n) => taken.has(n));
    // Seat names are the accounts' own at such a table, and no two accounts share one. The server decides whose seat it is.
    const mine =
      full && picker.recordsHistory && res.json.started === true && accountName
        ? res.json.seats.find((s) => s.displayName === accountName.slice(0, 40))
        : undefined;
    const recover = picker.shell.querySelector("[data-recover]");
    recover.hidden = !mine;
    if (mine) {
      recover.dataset.seat = String(mine.seatNumber);
      // The note above tells them to tap a free seat, and there is none: the button says it.
      picker.shell.querySelector("[data-history-note]").hidden = true;
    }
    if (full && !mine && picker.picked === null) say("This Poker table is full.", true);
    else if (!(picker.picked !== null && taken.has(picker.picked))) say("", false);
    picker.picked = null;
    return res;
  }

  // container is the element to render into — participant.html and
  // poker-table.html each pass their own (#poker-container /
  // #table-card) so this module owns no page-specific DOM assumptions
  // beyond "give me somewhere to render." The stable shell is created
  // once per container on first call; thereafter the parts of the chrome
  // that changed are redrawn on each successful poll and the action area
  // is rebuilt only when its own decision context changes — see renderPokerActionArea().
  // `seat` is one of the two viewers described at the top of this file.
  // ------------------------------------------------------------------------------------------------------------------------------
  // The turn clock. The server says how long the player on turn has left (turnRemainingMs, measured by its own clock, so a phone with
  // a wrong clock still agrees with the others) and acts for them when it runs out. This side only shows the seconds, and asks.
  // ------------------------------------------------------------------------------------------------------------------------------

  const CLOCK_LOW_MS = 10000;
  const ASK_AGAIN_AFTER_MS = 4000;

  function clockText(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  // Writes the seconds left into the clock in the turn line (if there is one). Called every second and after every redraw.
  function paintClock(container, ctx) {
    const el = container.querySelector("#poker-chrome .pk-clock");
    if (!el) return;
    const left = ctx.turnEndsAt === null ? null : ctx.turnEndsAt - Date.now();
    const text = left === null ? "" : clockText(left);
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle("is-low", left !== null && left <= CLOCK_LOW_MS);
  }

  // The countdowns of a tournament table (when the blinds rise, how long the time limit has left): the same idea, in the info panel.
  function paintTournamentClocks(container, ctx) {
    const paint = (selector, endsAt) => {
      const el = container.querySelector(selector);
      if (!el) return;
      const text = endsAt === null || endsAt === undefined ? "" : clockText(endsAt - Date.now());
      if (el.textContent !== text) el.textContent = text;
    };
    paint(".pk-level-clock", ctx.levelEndsAt);
    paint(".pk-limit-clock", ctx.limitEndsAt);
  }

  function anyClockRunning(ctx) {
    return ctx.turnEndsAt !== null || (typeof ctx.levelEndsAt === "number") || (typeof ctx.limitEndsAt === "number");
  }

  // One interval per table on screen, only while a clock is running; it ends itself when the table leaves the page.
  function syncClockTicker(container, ctx) {
    if (!anyClockRunning(ctx)) {
      if (ctx.ticker) clearInterval(ctx.ticker);
      ctx.ticker = null;
      return;
    }
    if (ctx.ticker) return;
    ctx.ticker = setInterval(() => {
      if (!container.querySelector("#poker-chrome")) {
        clearInterval(ctx.ticker);
        ctx.ticker = null;
        return;
      }
      paintClock(container, ctx);
      paintTournamentClocks(container, ctx);
    }, 1000);
  }

  // The time of the player on turn is up (the server says so, in the same answer that drew the table): ask it to act for them. Any seat
  // and the host ask, since the one on turn may be the one who has gone; the server decides, so an early or repeated ask is harmless.
  // When it did act, the table is drawn again at once instead of waiting for the next poll.
  function askTurnTimeout(container, seat, state, ctx) {
    if (state.turnRemainingMs !== 0 || isClosed(state) || !state.currentHandId) return;
    const token = seat.spectator ? seat.hostToken : seat.participantToken;
    if (!token || Date.now() - (ctx.timeoutAskedAt || 0) < ASK_AGAIN_AFTER_MS) return;
    ctx.timeoutAskedAt = Date.now();
    pokerApiFetch(`/api/gaming/poker/tables/${seat.pokerTableId}/turn-timeout`, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ pokerHandId: state.currentHandId }),
    })
      .then((res) => {
        if (res.status === 200 && res.json && res.json.applied && container.querySelector("#poker-chrome")) return renderPokerTable(container, seat);
      })
      .catch(() => {});
  }

  async function renderPokerTable(container, seat) {
    const ctx = getContext(container);
    const shell = ensureShell(container, ctx);
    container.classList.toggle("pk-spectator", !!seat.spectator);
    const requestId = ++ctx.requestSeq;
    const askedAt = Date.now();

    const res = await pokerApiFetch(`/api/gaming/poker/tables/${seat.pokerTableId}`, {
      headers: { authorization: "Bearer " + (seat.spectator ? seat.hostToken : seat.participantToken) },
    });

    // The page may have left the table while the request was in flight (it clears the container), or a newer response may already
    // have been applied: either way this response must not draw anything.
    if (!container.contains(shell.chrome)) return;
    if (requestId < ctx.appliedSeq) return;
    ctx.appliedSeq = requestId;

    if (res.status !== 200 || !res.json) {
      const serverMessage = res.json && res.json.error ? String(res.json.error) : "";
      if (ctx.hasRendered) {
        // Keep the last table and any typed amount; say plainly that it may be out of date; block consequential actions.
        ctx.stale = true;
        const lines = [`Showing the table as of ${timeLabel(ctx.lastOkAt)}. ${ACTIONS_PAUSED}`];
        if (serverMessage) lines.push(`The server said: ${serverMessage}`);
        setNotice(shell.notice, "Connection problem. This table may be out of date.", lines);
        markStale(shell.chrome);
        syncActionState(container, ctx);
      } else {
        setNotice(shell.notice, "Couldn't load the table.", [serverMessage || "Failed to load table."]);
      }
      return;
    }

    // The screen that is nobody's seat never draws a hand of its own or an action, whatever it was sent.
    const state = seat.spectator ? { ...res.json, myHoleCards: null, myLegalActions: null } : res.json;
    const mySeatNumber = seat.spectator ? null : seat.seatNumber;
    ctx.viewer = seat;
    ctx.stale = false;
    ctx.hasRendered = true;
    ctx.lastOkAt = new Date();
    setNotice(shell.notice, null, []);

    const turn = describeTurn(state, mySeatNumber, !!hostTokenFor(seat));
    // The clock belongs to a turn somebody is waiting on; it counts from when this request left (the answer took a moment to arrive).
    const clockRunning = typeof state.turnRemainingMs === "number" && (turn.kind === "mine" || turn.kind === "waiting");
    turn.clock = clockRunning;
    ctx.turnEndsAt = clockRunning ? askedAt + state.turnRemainingMs : null;
    const shown = new Set(container.querySelectorAll(WINNER_PARTS));
    redraw(shell.chrome, buildChromeHtml(state, mySeatNumber, turn));
    redraw(shell.info, buildInfoHtml(state, mySeatNumber));
    const before = ctx.seen && ctx.seen.tableId === seat.pokerTableId ? ctx.seen : null;
    const queued = before ? dealNewCards(shell.chrome, state, before) : 0;
    ctx.seen = { tableId: seat.pokerTableId, handId: state.currentHandId || null, board: (state.board || []).length };
    holdWinner(container, state, ctx, queued, shown);
    renderRoomCode(container, seat, state);
    renderHostControls(container, seat, state, ctx, shell.info);
    renderContinue(container, seat, state, ctx, shell.info);
    renderAway(container, seat, state, ctx, shell.info);

    // A screen reader hears the turn only when it actually changes.
    const spoken = turnPlainText(turn);
    if (spoken !== ctx.announced) {
      ctx.announced = spoken;
      shell.live.textContent = spoken;
    }

    // The player whose time is nearly up hears it once, on the live line (the seconds on screen are for the eyes).
    if (turn.kind === "mine" && clockRunning && state.turnRemainingMs > 0 && state.turnRemainingMs <= CLOCK_LOW_MS) {
      const turnKey = [state.currentHandId, state.street, state.pot].join(":");
      if (ctx.warnedKey !== turnKey) {
        ctx.warnedKey = turnKey;
        shell.live.textContent = CLOCK_WARNING;
        ctx.announced = "";
      }
    }
    // A tournament table's countdowns count from when this request left, like the turn clock.
    const tournament = state.tournament;
    ctx.levelEndsAt = tournament && typeof tournament.nextLevelInMs === "number" ? askedAt + tournament.nextLevelInMs : null;
    ctx.limitEndsAt = tournament && typeof tournament.timeLeftMs === "number" ? askedAt + tournament.timeLeftMs : null;
    paintClock(container, ctx);
    paintTournamentClocks(container, ctx);
    syncClockTicker(container, ctx);

    renderPokerActionArea(shell.area, seat, state, container, ctx);
    syncActionState(container, ctx);
    askTurnTimeout(container, seat, state, ctx);
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Action area (the editable subtree)
  // ------------------------------------------------------------------------------------------------------------------------------

  // Active Input Preservation — the editable subtree. myLegalActions
  // is already the server's own complete statement of "what this seat
  // may currently do and for how much" (canFold/canCheck/canCall/
  // callAmount/canBet/canRaise/minRaiseTo/canAllIn/maxAmount); if it is
  // byte-identical to the last render, this is unambiguously the same
  // pending decision, and leaving the input alone is not just safe but
  // correct — the same min/max still apply, so whatever the participant
  // already typed remains a legal amount. Prefixed with currentHandId
  // (mirroring how renderMathDuelActive() keys specifically on
  // activeDuel.duelId, not just answer-shape) so a brand-new Hand that
  // happens to present an identical legal-action shape (e.g. the same
  // seat as big blind in two consecutive Hands) still starts with a
  // fresh, empty amount field rather than carrying over a stale value
  // from a previous Hand's decision.
  function renderPokerActionArea(actionAreaEl, seat, state, container, ctx) {
    const la = state.myLegalActions;
    if (!la || isClosed(state)) {
      actionAreaEl.innerHTML = "";
      return;
    }

    const contextKey = `${state.currentHandId}:${JSON.stringify(la)}`;
    const existing = actionAreaEl.querySelector("[data-context]");
    if (existing && existing.dataset.context === contextKey) {
      return; // same decision still pending — leave the input/focus/value untouched
    }

    const me = findSeat(state, seat.seatNumber);
    // What an All-in actually puts in: the seat's remaining stack (maxAmount is a street TOTAL, not the chips pushed).
    const remaining = me ? Math.max(0, me.stack - me.committedThisHand) : null;
    const callIsAllIn = !!(la.canCall && remaining !== null && la.callAmount >= remaining);

    // The server decides which of these exist; the order below is the order they are offered in (and the tab order). ALL_IN is its own
    // authorized command (its amount is ignored server-side) and is never routed through the Raise field.
    const button = (action, cls, label, extra) =>
      ({ html: (wide) => `<button type="button" class="action-btn ${cls}${wide ? " pk-wide" : ""}" data-action="${action}"${extra || ""}>${label}</button>` });
    const before = [];
    const after = [];
    if (la.canFold) before.push(button("FOLD", "fold", "Fold"));
    if (la.canCheck) before.push(button("CHECK", "primary", "Check"));
    if (la.canCall) {
      before.push(button("CALL", "primary", `Call ${fmt(la.callAmount)}${callIsAllIn ? ` <span class="pk-btn-note">(all-in)</span>` : ""}`));
    }
    const wagering = [];
    if (la.canBet) wagering.push(button("BET", "aggressive", "Bet", ' data-needs-amount="1"'));
    if (la.canRaise) wagering.push(button("RAISE", "aggressive", "Raise", ' data-needs-amount="1"'));
    const allInButton = la.canAllIn ? button("ALL_IN", "allin", `All-in${remaining !== null ? " " + fmt(remaining) : ""}`) : null;

    // Bet/Raise-to labeling (§2): backend semantics verified against
    // computeLegalActions() and the min-raise test comments in
    // pokerGameplay.test.ts — both minRaiseTo and maxAmount are already
    // "total after this action" values (raise-TO, not raise-BY), so
    // "Raise to" is the truthful label, not "Raise by". canBet/canRaise
    // are mutually exclusive by construction (computeLegalActions'
    // own currentBet===0 branch never sets both), so exactly one label
    // ever applies.
    const amountLabel = la.canBet ? "Bet" : la.canRaise ? "Raise to" : null;
    const minAmount = la.minRaiseTo || 0;
    const maxAmount = la.maxAmount;
    // The amount field sits in the grid right before the Bet/Raise it feeds, so it is next to that button on screen and in tab order.
    const amountHtml = amountLabel
      ? `<div class="pk-amount">
          <div class="amount-row">
            <label for="amount-input" class="amount-label">${amountLabel}</label>
            <input type="number" id="amount-input" inputmode="numeric" step="1" min="${minAmount}" max="${maxAmount}" value="${la.minRaiseTo || la.maxAmount}" aria-describedby="amount-help amount-error" />
          </div>
          <p class="amount-help" id="amount-help"></p>
          <p class="msg error" id="amount-error" role="alert" hidden></p>
        </div>`
      : "";
    if (amountLabel) {
      after.push(...wagering);
      if (allInButton) after.push(allInButton);
    } else if (allInButton) {
      before.push(allInButton);
    }
    // A group with an odd number of buttons gives its last one the full row.
    const group = (list) => list.map((b, i) => b.html(list.length % 2 === 1 && i === list.length - 1)).join("");
    const gridHtml = group(before) + amountHtml + group(after);

    const owed = la.canCall ? `To call ${fmt(la.callAmount)}` : "Nothing to call";
    // contextKey is built from JSON.stringify(la) — full of literal
    // double-quote characters, which would prematurely terminate an
    // HTML attribute value if embedded directly in a template string
    // (data-context="${contextKey}" truncates at the first `"` inside
    // the JSON, silently corrupting the stored value and making the
    // "same decision" comparison above always false). Set via the
    // dataset API instead, after insertion, which needs no escaping.
    actionAreaEl.innerHTML = `<div class="pk-actionbar" role="group" aria-label="Your actions">
      <div class="pk-turnline"><span class="street-label">Choose an action</span><span class="pk-owed">${owed} · Pot ${fmt(state.pot)}</span></div>
      <div class="action-bar">${gridHtml}</div>
      <p class="msg" id="action-msg" role="status"></p>
    </div>`;
    actionAreaEl.firstElementChild.dataset.context = contextKey;

    const amountInput = actionAreaEl.querySelector("#amount-input");
    const helpEl = actionAreaEl.querySelector("#amount-help");
    const errorEl = actionAreaEl.querySelector("#amount-error");
    const actionMsg = actionAreaEl.querySelector("#action-msg");

    // kind marks the two lines this module may later replace or take back on its own: "sending" and "paused".
    function showActionMessage(text, isError, kind) {
      if (!actionMsg) return;
      actionMsg.className = isError ? "msg error" : "msg";
      actionMsg.dataset.kind = kind || "";
      actionMsg.textContent = text;
    }

    // The amount must be a COMPLETE whole number typed as digits, within the server's own min/max (raise-TO totals). Anything else is
    // refused with a reason — never rounded, truncated, clamped, or turned into some other wager.
    function checkAmount(raw) {
      const text = raw === null || raw === undefined ? "" : String(raw);
      if (!/^\d+$/.test(text)) return { ok: false, message: "Enter a whole number." };
      const value = Number(text);
      const verb = la.canBet ? "bet" : "raise to";
      if (!Number.isSafeInteger(value) || value > maxAmount) {
        return { ok: false, message: `The most you can ${verb} is ${fmt(maxAmount)} (all-in).` };
      }
      if (value < minAmount) return { ok: false, message: `The minimum is ${fmt(minAmount)}.` };
      return { ok: true, value };
    }

    function describeAmount(value) {
      if (la.canBet) return `You would put in ${fmt(value)} chips.`;
      const more = me ? value - me.committedThisStreet : null;
      return more !== null && more >= 0
        ? `Your total bet this round would be ${fmt(value)} (${fmt(more)} more chips).`
        : `Your total bet this round would be ${fmt(value)}.`;
    }

    // The error is an alert region. It is written only when its text changes (so typing does not repeat it), and written afresh when the
    // player explicitly tries to submit (so Enter on a bad value is announced even though focus does not move).
    function showAmountError(message, force) {
      if (force && !errorEl.hidden && errorEl.textContent === message) {
        errorEl.textContent = "";
        setTimeout(() => {
          errorEl.textContent = message;
        }, 60);
      } else if (errorEl.hidden || errorEl.textContent !== message) {
        errorEl.textContent = message;
      }
      errorEl.hidden = false;
    }
    function clearAmountError() {
      if (!errorEl.hidden) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      }
    }

    // Typing updates the help line and the invalid state; it never rewrites the value being typed.
    function syncAmountHelp() {
      if (!amountInput) return;
      const check = checkAmount(amountInput.value);
      const base = `Min ${fmt(minAmount)} · Max ${fmt(maxAmount)} (all-in).`;
      helpEl.textContent = check.ok ? `${base} ${describeAmount(check.value)}` : base;
      amountInput.setAttribute("aria-invalid", check.ok || amountInput.value === "" ? "false" : "true");
      if (check.ok) {
        clearAmountError();
      } else if (amountInput.value !== "") {
        showAmountError(check.message, false);
      }
    }

    async function submit(actionType, amount) {
      if (ctx.busy) return;
      if (ctx.stale) {
        // Nothing is sent. The reminder line is already there (syncActionState wrote it when the poll failed); this only makes sure it is,
        // and never replaces a failure message from an earlier action.
        syncActionState(container, ctx);
        return;
      }
      ctx.busy = true;
      syncActionState(container, ctx);
      showActionMessage("Sending…", false, "sending");
      const result = await sendPokerAction(seat, state.currentHandId, actionType, amount);
      // The page may have left the table while the action was in flight (it clears the container). There is then nothing to update and
      // nothing may be drawn: no refresh, no message, no change to a table that may since have been rendered for another seat.
      if (!container.contains(actionAreaEl)) return; // (ctx.busy is not touched: it may belong to a newer table in the same container)
      if (result.status !== 200) {
        showActionMessage(
          result.status === 0
            ? "Couldn't reach the table. Your action may not have been received — check the table before trying again."
            : (result.json && result.json.error) || "Action failed.",
          true
        );
        ctx.busy = false;
        syncActionState(container, ctx);
      } else {
        // #poker-action-area's own parent is always the container
        // originally passed to renderPokerTable() — the shell's parts
        // are direct children of it.
        await renderPokerTable(container, seat);
        ctx.busy = false;
        // The action was accepted, so "Sending…" is no longer true. If the refresh failed, the table is stale and syncActionState says
        // so instead; if the same decision is still on screen, the line is simply cleared.
        if (actionMsg && actionMsg.dataset.kind === "sending") {
          actionMsg.className = "msg";
          actionMsg.dataset.kind = "";
          actionMsg.textContent = "";
        }
        syncActionState(container, ctx);
      }
    }

    function submitWithAmount(actionType) {
      const check = checkAmount(amountInput ? amountInput.value : "");
      if (!check.ok) {
        showAmountError(check.message, true);
        amountInput.setAttribute("aria-invalid", "true");
        amountInput.focus();
        return;
      }
      return submit(actionType, check.value);
    }

    actionAreaEl.querySelectorAll(".action-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const actionType = btn.dataset.action;
        if (btn.dataset.needsAmount === "1" && amountInput) {
          submitWithAmount(actionType);
        } else {
          submit(actionType, null);
        }
      });
    });

    if (amountInput) {
      amountInput.addEventListener("input", syncAmountHelp);
      // Enter-to-submit (§3), matching the same safe convention already
      // established for Math Duel's own answer input: prevent default,
      // ignore IME composition, invoke whichever aggressive action is
      // currently offered. The normal button path is unchanged.
      amountInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          submitWithAmount(la.canBet ? "BET" : "RAISE");
        }
      });
      syncAmountHelp();
    }
  }

  global.PokerParticipant = {
    savePokerSeat,
    loadPokerSeat,
    clearPokerSeat,
    loadSeats,
    joinPokerTable,
    leavePokerTable,
    sendPokerAction,
    renderSeatPicker,
    renderPokerTable,
    randomIdempotencyKey,
  };
})(window);
