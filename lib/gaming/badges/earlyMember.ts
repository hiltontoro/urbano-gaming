/** A commemorative account badge, not authority, XP, currency or a Lifestyle card. */
export function earlyMemberEligibility(createdAt: string, closesAt: string | undefined, now = Date.now()) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created) || created > now) throw new Error('Invalid verified account creation time');
  const cutoff = closesAt ? Date.parse(closesAt) : null;
  if (cutoff !== null && !Number.isFinite(cutoff)) throw new Error('Invalid Early Member campaign cutoff');
  return { eligible: cutoff === null || created < cutoff, enrollmentOpen: cutoff === null || now < cutoff, closesAt: cutoff === null ? null : new Date(cutoff).toISOString() };
}
