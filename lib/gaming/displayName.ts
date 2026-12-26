// Characters that are not seen, or are blank without being a space: control characters, the soft hyphen, direction marks,
// invisible fillers, the joiner and variation marks, tags. The database leaves out the same list.
const UNSEEN = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

// Characters that turn around the order the following text is drawn in: with them a name can be made to look like another.
const REORDERING = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * A name as it is stored: without the characters that turn text around (some apps wrap a copied name in them, so they are
 * taken out rather than refused) and with any run of spaces, tabs or line breaks as one space. The byte-order mark is not
 * seen but counts as a space for JavaScript, so it is taken out first rather than turned into one.
 */
export function cleanDisplayName(name: string): string {
  return name.replace(REORDERING, "").replace(/\uFEFF/g, "").replace(/\s+/g, " ").trim();
}

/** The text without the characters nobody sees. */
export const withoutUnseen = (text: string): string => text.replace(UNSEEN, "");

/** Is there anything to see in this name? */
export function isShowableName(name: string): boolean {
  return displayNameKey(name) !== "";
}

/**
 * The comparable form of a visible name: two names with the same key belong to one account only. Capital letters, accents on
 * vowels, extra spaces and characters nobody sees do not make a different name (ñ does). A name whose key is empty shows
 * nothing and is not accepted. Mirrors public.gaming_display_name_key in the database, which is what enforces it.
 */
export function displayNameKey(name: string): string {
  return name
    .replace(UNSEEN, "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[áàäâãéèëêíìïîóòöôõúùüû]/g, (letter) => letter.normalize("NFD")[0]);
}

/** Does this database error say that the name belongs to another account? */
export function isDisplayNameTaken(error: { code?: string; message?: string; details?: string | null } | null | undefined): boolean {
  return error?.code === "23505" && /DISPLAY_NAME_TAKEN|gaming_members_display_name_key_unique/.test(`${error.message ?? ""} ${error.details ?? ""}`);
}
