import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireCompetitionsSchemaReady, requireGamingMember } from "@/lib/gaming/competitions/httpAuth";
import { type RoundContext, roundView, transition, TournamentError } from "@/lib/gaming/competitions/tournamentRounds";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control":"private, no-store" } });
type Params = { params: { competitionId:string } };

async function handle(request:Request, {params}:Params, write:boolean) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return unavailable;
  const credentials = getSupabaseCredentials();
  const error = () => json({ error:"Unable to load tournament rounds." },503);
  if (!credentials) return error();
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return auth.errorResponse;
  const scope = { p_id:params.competitionId, p_actor:auth.gamingMemberId };
  const id = new URL(request.url).searchParams.get("match");
  const missing = () => json({error:"Rounds unavailable."},404);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(scope.p_id)) return missing();
  const db = createClient(credentials.url, credentials.serviceKey, {
    auth: { persistSession:false,autoRefreshToken:false },
    global:{ fetch:(input,init) => fetch(input,{...init,cache:"no-store"}) },
  });
  try {
    const read = await db.rpc("tournament_round_context",scope);
    if (read.error) return error();
    const ctx = read.data as RoundContext | null;
    if (!ctx) return missing();
    if (!write) {
      const view = roundView(ctx,scope.p_actor,id);
      return view ? json(view) : missing();
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({error:"Invalid request."},400);
    const update = transition(ctx,scope.p_actor,id,body);
    const saved = await db.rpc("save_tournament_round",{...scope,p_token:ctx.token,p_action:update.action,p_snapshot:update.season});
    if (saved.error) return error();
    return saved.data === true ? json({status:update.status}) : json({error:"Tournament changed. Refresh before retrying."},409);
  } catch (err) {
    return err instanceof TournamentError ? json({error:err.message},409) : error();
  }
}
export function GET(request:Request, params:Params) { return handle(request,params,false); }
export function POST(request:Request, params:Params) { return handle(request,params,true); }
