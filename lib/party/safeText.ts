/**
 * Text that Party Rooms and minigames keep must be safe to store as JSON in
 * Postgres and to show anywhere. Shared by every game, owned by none.
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A lone surrogate half cannot be stored as JSON text in Postgres (jsonb
 * rejects it), so it is refused here, as a plain validation error, before
 * it can ever reach the database as a server error.
 */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Marks that show nothing by themselves: soft hyphen, zero-width spaces and
 * joiners, direction overrides, byte-order mark, blank "filler" letters and the
 * empty Braille cell. Left in, they make a blank slip or a second "Ana".
 */
const HIDDEN_MARKS =
  /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]/g;

/** A zero-width joiner is kept only where it glues emoji into one picture. */
const STRAY_JOINER =
  /(?<![\p{Extended_Pictographic}\ufe0f\u{1f3fb}-\u{1f3ff}])\u200d|\u200d(?!\p{Extended_Pictographic})/gu;

const SOMETHING_VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}\p{M}]/u;

/**
 * The text as people will see it: composed the same way however it was typed,
 * hidden marks gone, whitespace runs collapsed. Empty when nothing is visible.
 */
export function visibleText(raw: string): string {
  const text = raw
    .normalize("NFC")
    .replace(HIDDEN_MARKS, "")
    .replace(STRAY_JOINER, "")
    .replace(/\s+/g, " ")
    .trim();
  return SOMETHING_VISIBLE.test(text) ? text : "";
}

/** True when the text is safe to keep: no control characters, no lone surrogates. */
export function hasUnsafeCharacters(text: string): boolean {
  return CONTROL_CHARACTERS.test(text) || LONE_SURROGATE.test(text);
}
