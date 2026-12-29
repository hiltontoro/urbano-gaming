import { NextResponse } from "next/server";

import { buildPredictionsRepo, statusForPredictionsError } from "@/lib/gaming/predictions/httpAuth";

import { SupabaseCanjeRepository } from "./db/supabaseCanjeRepository";
import type { CanjeDeps } from "./service";
import { CanjeError } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" };

export function buildCanjeDeps(credentials: { url: string; serviceKey: string }): CanjeDeps {
  return { canjes: new SupabaseCanjeRepository(credentials.url, credentials.serviceKey), predictions: buildPredictionsRepo(credentials) };
}

export function canjeFailure(action: string, err: unknown): NextResponse {
  if (err instanceof CanjeError) return NextResponse.json({ error: err.message }, { status: err.status, headers: NO_STORE });
  const status = statusForPredictionsError(err);
  if (status) return NextResponse.json({ error: (err as Error).message }, { status, headers: NO_STORE });
  console.error(action + " failed:", err);
  return NextResponse.json({ error: "No se pudo completar. Inténtalo de nuevo." }, { status: 500, headers: NO_STORE });
}

export const unconfigured = () => NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500, headers: NO_STORE });

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (body && typeof body === "object") return body as Record<string, unknown>;
  } catch {
    /* said below */
  }
  throw new CanjeError(400, "Request body must be valid JSON.");
}
