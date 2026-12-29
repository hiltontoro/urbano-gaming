import { generateHostToken as generateParticipantToken } from "../../session/hostToken";
import { hasBlockedWord, isKeptName, isOwnName } from "../nameRules";
import type { PokerRepository } from "./db/pokerRepository";
import type { JoinPokerTableResult, PokerMemberIdentity } from "./types";
import {
  PokerTableNotFoundError,
  PokerEmptyDisplayNameError,
  PokerDisplayNameTooLongError,
  PokerInvalidSeatError,
  PokerAccountRequiredError,
  PokerProfileIncompleteError,
  PokerDisplayNameTakenError,
  PokerTableStartedError,
  PokerNameNotAllowedError,
  PokerNotAssignedToTableError,
} from "./types";
import { isPokerSeatNumber } from "./pokerRules";

/**
 * JOIN_POKER_TABLE command handler. Mirrors joinSession.ts's own
 * validation/normalization/token-generation exactly, including its
 * "no idempotent-return path" behavior — a genuine retry with the same
 * display name is rejected as PokerDisplayNameTakenError by the
 * repository's uniqueness enforcement, not silently deduplicated.
 *
 * seatNumber (0 to 5) is the chair the player picked; omitted, the
 * repository gives the lowest free one.
 *
 * hostToken is what the creator of the table sends to have the chair marked
 * as theirs, so RESUME can give it back on another phone. Anything but this
 * table's own host token is ignored.
 *
 * TABLES WITH HISTORY. Such a table seats only signed-in members, so the seat can be kept against the member's account:
 * resolveMember is asked who is calling (the route reads the request) and ONLY for a table with history — an ordinary table
 * never looks anybody up. The seat then carries the member's own display name, never the typed one: a person cannot sit under
 * another person's name in a record that outlives the night. A member who already holds a seat at the table gets that same
 * seat back (another phone, a page that was lost), with the same token, so a member never holds two. Once the first hand is
 * dealt a new member can no longer sit down (the finishing places only mean something among the same people).
 *
 * ORDINARY TABLE, SAME ACCOUNT BACK. A seat at an ordinary table is never tied to an account, and the key of the seat lives only in the
 * tab that took it. A signed-in person who closes the tab and comes back finds their own name already seated, and the name field is
 * locked to the account's, so they could not get in at all. When the name that is refused is the caller's own account name (and only
 * then: a guest is still refused, and nobody is looked up unless the name is refused anyway), they are seated as "Name 2", "Name 3" …
 * like at a table with history. The seat still carries no account.
 */

const MAX_DISPLAY_NAME_LENGTH = 40;

function validateAndTrimDisplayName(displayName: string): string {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) throw new PokerEmptyDisplayNameError();
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) throw new PokerDisplayNameTooLongError();
  return trimmed;
}

const MAX_NAME_ATTEMPTS = 6;

/** "Name 2", cut so the whole stays within the seat-name limit. */
function numberedName(name: string, n: number): string {
  const suffix = ` ${n}`;
  return `${name.slice(0, MAX_DISPLAY_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`;
}

function normalizeDisplayName(trimmedDisplayName: string): string {
  return trimmedDisplayName.toLowerCase();
}

function normalizeRoomCode(roomCode: string): string {
  return roomCode.trim().toUpperCase();
}

async function isAccountsKeptName(name: string, resolveMember?: () => Promise<PokerMemberIdentity>): Promise<boolean> {
  const identity = resolveMember ? await resolveMember() : undefined;
  return identity?.status === "member" && isKeptName(name, identity.displayName);
}

/** Is the caller an account whose own name is the one being refused? Asked only AFTER an ordinary table has refused the name. */
async function isAccountsOwnName(name: string, resolveMember?: () => Promise<PokerMemberIdentity>): Promise<boolean> {
  const identity = resolveMember ? await resolveMember() : undefined;
  return identity?.status === "member" && isOwnName(name, identity.displayName);
}

export async function joinTable(
  repo: PokerRepository,
  roomCode: string,
  displayName: string | undefined,
  seatNumber?: number,
  hostToken?: string,
  resolveMember?: () => Promise<PokerMemberIdentity>
): Promise<JoinPokerTableResult> {
  // First, as ever: a typed name is checked before the table is even looked up. At a table with history it is then replaced
  // by the member's own name, so a caller may leave it out; an ordinary table without one is refused once it has been found.
  if (displayName !== undefined) validateAndTrimDisplayName(displayName);
  if (seatNumber !== undefined && !isPokerSeatNumber(seatNumber)) {
    throw new PokerInvalidSeatError();
  }
  const normalizedRoomCode = normalizeRoomCode(roomCode);

  const table = await repo.getActiveTableByRoomCode(normalizedRoomCode);
  if (!table) {
    throw new PokerTableNotFoundError();
  }

  let seatName = displayName ?? "";
  let gamingMemberId: string | undefined;
  if (table.recordsHistory) {
    const identity: PokerMemberIdentity = resolveMember ? await resolveMember() : { status: "guest" };
    if (identity.status === "profile_incomplete") throw new PokerProfileIncompleteError();
    if (identity.status !== "member") throw new PokerAccountRequiredError();
    gamingMemberId = identity.gamingMemberId;
    const allowed = table.tournament?.allowedMemberIds;
    if (allowed && !allowed.includes(gamingMemberId)) throw new PokerNotAssignedToTableError();
    // The member's own name, cut to what a seat can hold: a long profile name must not lock the member out of the table.
    seatName = identity.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH);

    // Once the first hand is dealt the players are fixed: the places a record gives out (1st … last) only mean something among
    // the same people. A member who already sits here may still come back to the seat (another phone, a lost page).
    if ((await repo.getMostRecentHandForTable(table.pokerTableId)) !== null) {
      const seated = await repo.listSeatsForTable(table.pokerTableId);
      if (!seated.some((s) => s.gamingMemberId === gamingMemberId)) throw new PokerTableStartedError();
    }
  }

  const trimmedDisplayName = validateAndTrimDisplayName(seatName);
  // An ordinary table looks the account up only for a name it would refuse: an account keeps the one it already has.
  if (!table.recordsHistory && hasBlockedWord(trimmedDisplayName) && !(await isAccountsKeptName(trimmedDisplayName, resolveMember))) {
    throw new PokerNameNotAllowedError();
  }
  const participantToken = generateParticipantToken();
  const isHost = hostToken === table.hostToken;

  // Two different members can carry the same profile name, and a seat name is unique at its table. At a table with history the
  // second one is seated as "Name 2", "Name 3" …, because a refusal there would lock a real member out of an event they entered.
  // An ordinary table keeps its refusal: a guest simply picks another name.
  //
  // An ordinary table never ties a seat to an account, so one whose own name is already seated has lost the key of that seat (the key
  // lives only in the tab that took it, and closing the tab drops it). It is the same person coming back, not a second guest with the
  // same name: asked only now, when the name is refused anyway, it is seated as "Name 2" too. The old seat stays as it was.
  let nameAttempts = gamingMemberId === undefined ? 1 : MAX_NAME_ATTEMPTS;
  let seat: Awaited<ReturnType<PokerRepository["joinTable"]>> | undefined;
  for (let attempt = 1; attempt <= nameAttempts; attempt++) {
    const name = attempt === 1 ? trimmedDisplayName : numberedName(trimmedDisplayName, attempt);
    try {
      seat = await repo.joinTable({
        pokerTableId: table.pokerTableId,
        displayName: name,
        normalizedDisplayName: normalizeDisplayName(name),
        participantToken,
        seatNumber,
        isHost,
        ...(gamingMemberId === undefined ? {} : { gamingMemberId }),
      });
      break;
    } catch (err) {
      if (!(err instanceof PokerDisplayNameTakenError)) throw err;
      if (nameAttempts === 1 && (await isAccountsOwnName(trimmedDisplayName, resolveMember))) nameAttempts = MAX_NAME_ATTEMPTS;
      if (attempt >= nameAttempts) throw err;
    }
  }
  if (!seat) throw new PokerDisplayNameTakenError();

  return {
    pokerSeatId: seat.pokerSeatId,
    pokerTableId: seat.pokerTableId,
    seatNumber: seat.seatNumber,
    displayName: seat.displayName,
    participantToken: seat.participantToken,
    stack: seat.stack,
    // The repository answers with the member's existing seat, token and all, when there is one; a fresh seat carries the token made here.
    ...(table.recordsHistory ? { recovered: seat.participantToken !== participantToken } : {}),
  };
}
