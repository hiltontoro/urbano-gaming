import path from "node:path";

/**
 * public/competitionsI18n.es.js holds the Spanish sentences of the Competitions pages and nothing else: competitionsI18n.test.ts parses it as plain JSON, so it
 * cannot hold code. The checks that look for organizer WORDS outside the organizer page skip this one file (the translation of a button's label is not a button);
 * their checks for routes and controls still read it.
 */
export const SPANISH_DATA_FILE = path.join("public", "competitionsI18n.es.js");
