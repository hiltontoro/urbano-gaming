import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient, User } from '@supabase/supabase-js';
export const badgeHeaders = { 'Cache-Control': 'no-store, max-age=0', Vary: 'Authorization' };
export const FINCA8 = 'finca8-golazo-2026';
// Nonsecret single-use authorization reference, not an access credential.
export const FINCA8_AUTHORIZATION = 'finca8-owner-20261217';
export function badgeError(status: number, error: string) { return NextResponse.json({ error }, { status, headers: badgeHeaders }); }
type Access = { response: NextResponse; client?: never; user?: never } | { response?: never; client: SupabaseClient; user: User };
export async function badgeIdentity(request: Request): Promise<Access> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  if (!bearer) return { response: badgeError(401, 'Authentication required') };
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { response: badgeError(503, 'Badge verification unavailable') };
  try {
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) } });
    const { data, error } = await client.auth.getUser(bearer[1]);
    const user = data?.user;
    if (error || !user || user.is_anonymous || (!user.email_confirmed_at && !user.phone_confirmed_at)) return { response: badgeError(401, 'Verified account required') };
    return { client, user };
  } catch { return { response: badgeError(503, 'Badge verification unavailable') }; }
}
