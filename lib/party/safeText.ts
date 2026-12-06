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

/** True when the text is safe to keep: no control characters, no lone surrogates. */
export function hasUnsafeCharacters(text: string): boolean {
  return CONTROL_CHARACTERS.test(text) || LONE_SURROGATE.test(text);
}
