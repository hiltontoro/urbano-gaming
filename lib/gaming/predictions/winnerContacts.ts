import { createClient } from "@supabase/supabase-js";

/**
 * The sign-in email of each Gaming Member that is asked for, so that a prize winner can be contacted.
 *
 * Read with the service role and only for the Admin Portal, whose route lets nobody but its owner through. No other route may call
 * this: the Score admin surface identifies a winner by display name alone. A member whose email cannot be read is simply absent.
 */
export async function readMemberEmails(
  credentials: { url: string; serviceKey: string },
  gamingMemberIds: string[]
): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  if (gamingMemberIds.length === 0) return emails;

  const client = createClient(credentials.url, credentials.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const BATCH = 100;
  const members: Array<{ gaming_member_id: string; auth_user_id: string }> = [];
  for (let start = 0; start < gamingMemberIds.length; start += BATCH) {
    const { data, error } = await client
      .from("gaming_members")
      .select("gaming_member_id, auth_user_id")
      .in("gaming_member_id", gamingMemberIds.slice(start, start + BATCH));
    if (error) throw error;
    members.push(...(data ?? []));
  }

  const AT_ONCE = 5;
  for (let start = 0; start < members.length; start += AT_ONCE) {
    await Promise.all(
      members.slice(start, start + AT_ONCE).map(async (member) => {
        const { data, error } = await client.auth.admin.getUserById(member.auth_user_id);
        if (!error && data.user?.email) emails.set(member.gaming_member_id, data.user.email);
      })
    );
  }
  return emails;
}
