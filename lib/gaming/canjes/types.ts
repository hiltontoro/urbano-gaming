/**
 * THE REDEMPTION PORTAL of a business (a venue): its employees sign in with their own account, mark the prizes of THAT business as
 * delivered and change what it offers on a match. URBANO alone gives and removes that access. Every rule is enforced by storage
 * (migration 20261231220000); what is checked here as well only makes the answer quicker and clearer.
 */

export interface StaffRecord {
  staffId: string;
  venueId: string;
  gamingMemberId: string;
  grantedAt: string;
}

export type RedeemRefusal = "RAFFLE_ENTRY" | "OWN_PRIZE" | "SUPERSEDED" | "FULFILLED" | "HELD";

export interface CanjeRedemption {
  outcome: "REDEEMED" | "ALREADY_REDEEMED" | "REFUSED";
  redeemedAt: string | null;
  refusal: RedeemRefusal | null;
}

export class CanjeError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "CanjeError";
  }
}

/** The refusals storage can raise, each with what the person is told. */
export const CANJE_REFUSALS: Record<string, [number, string]> = {
  CANJE_NOT_ALLOWED: [403, "Esta cuenta no tiene acceso a ese comercio."],
  CANJE_VENUE_NOT_FOUND: [404, "Ese comercio no existe."],
  CANJE_ACCOUNT_NOT_FOUND: [404, "No hay una cuenta URBANO confirmada con ese correo."],
  CANJE_MATCH_NOT_FOUND: [404, "El comercio no está en ese partido."],
  CANJE_MATCH_CLOSED: [409, "Los premios de ese partido ya no se pueden cambiar."],
  CANJE_PRIZES_INVALID: [400, "Escribe los premios desde el nivel 1, sin saltar niveles (máximo 80 letras cada uno)."],
  OFFER_FROZEN: [409, "Ya hay participaciones: los premios de este partido quedaron fijos."],
};

export const REDEEM_REFUSAL_TEXT: Record<RedeemRefusal, string> = {
  RAFFLE_ENTRY: "Es una entrada al sorteo, no un premio para entregar.",
  OWN_PRIZE: "No puedes entregarte tu propio premio. Pídeselo a otra persona del comercio.",
  SUPERSEDED: "El resultado se corrigió y este premio ya no vale. Consulta con URBANO.",
  FULFILLED: "Este premio ya se entregó antes. Consulta con URBANO.",
  HELD: "Este premio está en revisión. Consulta con URBANO.",
};
