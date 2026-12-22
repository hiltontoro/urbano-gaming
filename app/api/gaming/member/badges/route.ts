import { NextResponse } from 'next/server';
import { earlyMemberEligibility } from '@/lib/gaming/badges/earlyMember';
import { badgeIdentity, badgeHeaders, badgeError, FINCA8, FINCA8_AUTHORIZATION } from '@/lib/gaming/badges/badgeAccess';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const access = await badgeIdentity(request);
  if (access.response) return access.response;
  const { client, user } = access;
  try {
    const campaign = earlyMemberEligibility(user.created_at, process.env.URBANO_EARLY_MEMBER_CUTOFF_AT);
    const { data, error } = await client.from('gaming_member_badge_awards').select('badge_key').eq('auth_user_id', user.id);
    if (error) return badgeError(503, 'Badge verification unavailable');
    const badges = campaign.eligible ? [{ id: 'urbano-early-member', name: 'Early Member' }] : [];
    const hasFinca8 = (data || []).some(row => row.badge_key === FINCA8);
    if (hasFinca8) badges.push({ id: FINCA8, name: 'Golazo Finca Ocho · Legacy Edition' });
    let canClaimFinca8 = false;
    const owner = process.env.GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID?.trim();
    if (owner && user.id === owner && !hasFinca8) {
      const used = await client.from('gaming_member_badge_awards').select('grant_authorization_key').eq('grant_authorization_key', FINCA8_AUTHORIZATION).maybeSingle();
      if (used.error) return badgeError(503, 'Badge verification unavailable');
      canClaimFinca8 = !used.data;
    }
    return NextResponse.json({ badges, canClaimFinca8, campaign: { enrollmentOpen: campaign.enrollmentOpen, closesAt: campaign.closesAt } }, { headers: badgeHeaders });
  } catch { return badgeError(503, 'Badge verification unavailable'); }
}
