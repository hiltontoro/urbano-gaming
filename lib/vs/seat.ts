import type { VsSeat, VsSide } from "./types";

/** The part every game's room view has in common. */
export interface VsRoomView {
  code: string;
  status: string;
  you: VsSide;
  players: ReadonlyArray<{ side: VsSide; displayName: string }>;
  match: { number: number } | null;
}

export function seatOf(view: VsRoomView): VsSeat {
  return {
    code: view.code,
    side: view.you,
    finished: view.status === "FINISHED",
    matchNumber: view.match?.number ?? null,
    rivalName: view.players.find((player) => player.side !== view.you)?.displayName ?? null,
  };
}
