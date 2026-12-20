import type { User } from "@supabase/supabase-js";

/** Auth confirmation may be administrative. Quick entry never treats it as proof of email possession. */
export function hasVerifiedEmail(user: Pick<User, "email" | "email_confirmed_at" | "app_metadata">): boolean {
  if (!user.email) return false;
  if (user.app_metadata?.urbano_quick_entry === true) {
    return user.app_metadata.urbano_verified_email === user.email.toLowerCase();
  }
  return typeof user.email_confirmed_at === "string" && !!user.email_confirmed_at;
}
