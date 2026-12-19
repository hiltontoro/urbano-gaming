import { NextResponse } from 'next/server';
import { badgeIdentity, badgeHeaders, badgeError, FINCA8, FINCA8_AUTHORIZATION } from '@/lib/gaming/badges/badgeAccess';
export const dynamic = 'force-dynamic';
/** One authorized self grant; no client-selected recipient, badge, role or source. */
export async function POST(request: Request) {
  const access = await badgeIdentity(request);
  if (access.response) return access.response;
  const { client, user } = access;
  const owner = process.env.GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID?.trim();
  if (!owner) return badgeError(503, 'Badge assignment unavailable');
  if (user.id !== owner) return badgeError(403, 'Badge assignment not authorized');
  try {
    const body = (await request.text()).trim();
    if (body && body !== '{}') return badgeError(400, 'This action accepts no assignment fields');
    const result = await client.from('gaming_member_badge_awards').upsert({
      auth_user_id: user.id, badge_key: FINCA8, granted_by_auth_user_id: user.id,
      grant_source: 'founder_individual_exception', grant_authorization_key: FINCA8_AUTHORIZATION,
    }, { onConflict: 'grant_authorization_key', ignoreDuplicates: true });
    if (result.error) return badgeError(503, 'Badge assignment could not be confirmed');
    const own = await client.from('gaming_member_badge_awards').select('badge_key').eq('auth_user_id', user.id).eq('badge_key', FINCA8).maybeSingle();
    if (own.error) return badgeError(503, 'Badge assignment could not be confirmed');
    if (!own.data) return badgeError(409, 'The authorized assignment has already been used');
    return NextResponse.json({ awarded: true, id: FINCA8 }, { headers: badgeHeaders });
  } catch { return badgeError(503, 'Badge assignment could not be confirmed'); }
}
