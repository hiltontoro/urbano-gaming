import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireCompetitionsSchemaReady, requireGamingMember } from "@/lib/gaming/competitions/httpAuth";
import { overrideMatch, type RoundContext, TournamentError } from "@/lib/gaming/competitions/tournamentRounds";
import { parseProofs } from "@/lib/gaming/competitions/overrideProof";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control":"private, no-store" } });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailableAnswer = () => json({ error:"Override unavailable." },404);
const failed = () => json({ error:"Unable to load tournament rounds." },503);

async function open(request: Request): Promise<{ response: Response } | { response?: undefined; db: SupabaseClient; actor: string }> {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return { response:unavailable };
  const credentials = getSupabaseCredentials();
  if (!credentials) return { response:failed() };
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return { response:auth.errorResponse! };
  const db = createClient(credentials.url, credentials.serviceKey, {
    auth: { persistSession:false,autoRefreshToken:false },
    global:{ fetch:(input,init) => fetch(input,{...init,cache:"no-store"}) },
  });
  return { db, actor:auth.gamingMemberId };
}

/** URBANO only. Without parameters: the drawn tournaments. With competition, override and file: one stored proof file, as a download. */
export async function GET(request: Request) {
  const session = await open(request);
  if (session.response) return session.response;
  const { db, actor } = session;
  const query = new URL(request.url).searchParams;
  const competition = query.get("competition");
  if (competition === null) {
    const list = await db.rpc("list_tournaments_for_override",{ p_actor:actor });
    if (list.error) return failed();
    return list.data === null ? unavailableAnswer() : json({ competitions:list.data });
  }
  const override = query.get("override"), ordinal = Number(query.get("file"));
  if (!UUID.test(competition) || !override || !UUID.test(override) || ![1,2,3].includes(ordinal)) return unavailableAnswer();
  const read = await db.rpc("tournament_override_proof",{ p_actor:actor,p_id:competition,p_override:override,p_ordinal:ordinal });
  if (read.error) return failed();
  if (!read.data) return unavailableAnswer();
  const file = read.data as { name:string; type:string; data:string };
  return new NextResponse(Buffer.from(file.data,"base64"), { status:200, headers: {
    "Content-Type":file.type,
    "Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "X-Content-Type-Options":"nosniff",
    "Cache-Control":"private, no-store",
  } });
}

/**
 * URBANO only. { competitionId, matchId, score?, matchDate?, reason, preview: true } says which later matches would be emptied and saves nothing.
 * Without `preview` it saves, and then needs `proof` (1 to 3 files) and `confirmVoid` naming exactly the matches the preview listed.
 */
export async function POST(request: Request) {
  const session = await open(request);
  if (session.response) return session.response;
  const { db, actor } = session;
  const body = await request.json().catch(() => null) as Record<string,unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error:"Invalid request." },400);
  const competitionId = body.competitionId, matchId = body.matchId;
  if (typeof competitionId !== "string" || !UUID.test(competitionId) || typeof matchId !== "string") return unavailableAnswer();
  const scope = { p_id:competitionId, p_actor:actor };
  try {
    const read = await db.rpc("tournament_round_context",scope);
    if (read.error) return failed();
    const ctx = read.data as RoundContext | null;
    if (!ctx || !ctx.admin) return unavailableAnswer();
    const preview = body.preview === true;
    const proofs = preview ? [] : parseProofs(body.proof);
    const { season, entry } = overrideMatch(ctx,actor,matchId,body,proofs.map(p => p.name));
    if (preview) return json({ status:"PREVIEW", voided:entry.voided });
    const confirmed = Array.isArray(body.confirmVoid) ? body.confirmVoid : [];
    if (confirmed.length !== entry.voided.length || !entry.voided.every(m => confirmed.includes(m.id)))
      return json({ error:"Later matches would be played again. Review them and confirm.", voided:entry.voided },409);
    const saved = await db.rpc("save_tournament_override",{...scope,p_token:ctx.token,p_override:entry.id,p_snapshot:season,p_proofs:proofs});
    if (saved.error) return failed();
    return saved.data === true ? json({ status:"OVERRIDDEN", voided:entry.voided }) : json({ error:"Tournament changed. Refresh before retrying." },409);
  } catch (err) {
    return err instanceof TournamentError ? json({ error:err.message },409) : failed();
  }
}
