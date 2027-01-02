// Which names may be chosen. Two rules, applied where a person types a name:
//  - an account username (new or changed) is written like an Instagram one, is not one of URBANO's own words and holds no bad word;
//  - a name typed for a room or a game holds no bad word, and is otherwise free.
// Names already stored are never checked: nobody is renamed or locked out by these rules. A room that knows the account
// (the Sala, the session rooms, a poker table) also lets it in under its own name.
import { displayNameKey, withoutUnseen } from "./displayName";

export const USERNAME_MAX_LENGTH = 30;

// 3 to 30 letters without accents (and no ñ), digits, dots and underscores; no dot first, last or twice in a row; at least one letter or digit.
const USERNAME = /^(?!\.)(?!.*\.\.)(?!.*\.$)(?=.*[A-Za-z0-9])[A-Za-z0-9._]{3,30}$/;

// Far longer than any name a page accepts. Only this much of a text is read, so that a huge one costs little.
const READ_AT_MOST = 200;

// Characters that can draw a name in another order than it was sent, so that it shows a word it does not hold. The
// right-to-left override, embedding and isolate do it by themselves. The left-to-right and «first strong» ones, which some
// apps put around a copied name, only do it next to right-to-left text (letters, Arabic digits or the right-to-left mark).
const TURNS_TEXT = /[\u202B\u202E\u2067]/;
const WRAPS_TEXT = /[\u202A\u202D\u2066\u2068]/;
const RIGHT_TO_LEFT_TEXT = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

// Characters taken out when a name is read that a screen may still draw, as a gap or a box: control characters, the empty
// Braille cell, the Korean filler letters, the Mongolian vowel separator and the annotation marks.
// eslint-disable-next-line no-control-regex
const MAY_SHOW = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u115F\u1160\u180E\u2800\u3164\uFFA0\uFFF9-\uFFFB]/g;

// --- The word lists. The Founder reviews and edits them; keep every entry lowercase and without accents (ñ stays). ---

// Blocked even inside a longer word: none of them is part of an ordinary word or surname.
const BLOCKED_INSIDE = [
  "mierd", "pendej", "hijueput", "jueput", "hueputa", "gueputa", "malparid", "gonorre", "carepich", "chingad", "chingar", "chingue",
  "mamaverg", "chupaverg", "vergaz", "pedofil", "zoofil", "violador", "hitler",
  "fuck", "bitch", "nigger", "nigga", "faggot", "porn", "whore", "asshole", "dickhead", "bullshit", "shithead", "cocksuck", "suckmydick",
];

// Blocked even when written as several words.
const BLOCKED_PHRASES = [
  "hijodeput", "hijueput", "hijoput", "hijaput", "hijoeput", "hijadeput", "hijosdeput", "hijasdeput", "putamadre", "lagranput", "chingatu",
  "conchatumadre", "conchasumadre", "putomadre", "hijodeperra", "hijueperra",
];

// Blocked only as a whole word (or with an s): "puta" is, "computadora" is not; "verga" is, "Vergara" is not; "maricon" is,
// "Mari Contreras" written together is not. A plural that needs more than an s is listed on its own, so that "Alves" is nobody's "alv".
const BLOCKED_WORDS = new Set([
  "puta", "puto", "putona", "puton", "putones", "putita", "putito", "putilla", "putazo", "pvta", "pvto",
  "verga", "vrg", "pija", "picha", "pichula", "mamahuevo", "mamaguevo",
  "culo", "culito", "culero", "culera", "culon", "culones", "culona", "culiao", "culiado", "culiada", "kulo", "kulero",
  "cerote", "mamon", "mamones", "mamona", "mamada", "mamalo", "mamala", "chupame", "chupala", "chupalo",
  "coño", "coger", "joder", "jodete", "jodido", "jodida", "cagada", "chucha", "chinga", "chingon", "chingones", "chingona",
  "zorra", "perra", "marica", "maricon", "maricones", "maricona", "mariconazo", "mariconada", "joto",
  "cabron", "cabrones", "cabrona", "polla", "cojon", "cojones", "pene", "vagina", "teta",
  "huevon", "huevones", "huevona", "guevon", "guevones", "guevona", "pelotudo", "pelotuda", "nazi", "kkk", "hdp", "ptm", "alv", "vtv",
  "shit", "cunt", "cock", "ass", "asses", "slut", "penis", "penises", "pussy", "pussies", "wanker", "twat", "retard", "retarded", "rapist",
  "bigdick", "dumbass", "fck", "fuk",
  "vergon", "vergones", "vergudo", "verguita", "vergota", "pijudo", "pijazo", "pijita", "culazo", "culear", "culiar",
  "chimar", "chimado", "chimada", "mampo", "webon", "wevon", "weon", "guebon", "kabron", "marikon", "putero", "zorrita", "tetona",
  "dick", "bastard", "tits", "boobs", "dildo", "fag", "niga", "phuck", "fukk", "biatch",
  // insults written as one word
  "alaverga", "vetealaverga", "chupapija", "chupapolla", "chupaculo", "chupamiverga", "chupamelapija", "comeverga", "comepija",
  "mamapija", "lameculos", "carepija", "careverga", "caraculo", "soyelputo", "eresputo", "putoelquelolea",
]);

// Ordinary words the rules below would trip on.
const ALLOWED = new Set(["penne", "therapist", "therapists", "agapornis"]);

// Ordinary first names that a number turns into a word ("Naz10" is not "nazi"): after these, a number stays a number.
const NAMES_WITH_A_NUMBER = /^((?:naz|mia|jo|dona|ela|thea|tua|penn)[._ ]?)\d{2,}$/i;

// URBANO's own words (usernames only): a name made of one of them, alone or with the words around it below, would pass for the house.
export const HOUSE_WORDS = [
  "urbano", "tecnomovi", "admin", "administrador", "administradora", "administrator", "soporte", "support", "moderador", "moderadora",
  "moderator", "oficial", "official", "staff", "sistema",
];
export const AROUND_A_HOUSE_WORD = ["gaming", "games", "hn", "honduras", "app", "team", "equipo", "tecnico", "ayuda", "help", "premios", "sorteos", "mod"];
// A vowel written more than once is still that vowel ("urbanoo"), so the patterns allow it. The name itself is not shortened
// first: that also joined the end of one word to the start of the next, and «urbano_oficial» was no longer read as two words.
const stretched = (words: string[]) => words.map((word) => word.replace(/[aeiou]/g, "$&+")).join("|");
const HOUSE_NAME = new RegExp(`^(?:(?:${stretched(HOUSE_WORDS)})(?:e+s|s)?|${stretched(AROUND_A_HOUSE_WORD)})+$`);
const HOUSE_WORD = new RegExp(stretched(HOUSE_WORDS));

// --- Reading a name the way a person would. ---

// Digits and signs used to write a letter.
const LOOKALIKE: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

/** Those signs become letters where they stand among letters, or alone. A bare number stays a number: "455" is not a word. */
const undisguise = (key: string) =>
  key.replace(/[a-zñ0-9@$!]+/g, (run) => (run.length === 1 || /[a-zñ@$]/.test(run) ? run.replace(/[013457@$!]/g, (sign) => LOOKALIKE[sign]) : run));

/** The words of a text, read two ways: with look-alike signs as letters, and with them as mere separators. */
function readings(text: string): string[][] {
  const key = displayNameKey(text).replace(/ç/g, "c");
  return [undisguise(key), key].map((each) => each.split(/[^a-zñ]+/).filter(Boolean));
}

/** A capital after a small letter may start a word ("ElPuto"). */
const splitCapitals = (text: string) => text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");

/** The name, and the name without the digits put after a word to hide how it ends ("put07" holds "put0"). */
function variants(name: string): string[] {
  const out = [name.slice(0, READ_AT_MOST)];
  while (out.length <= 4 && /\d$/.test(out[out.length - 1])) out.push(out[out.length - 1].slice(0, -1));
  return out;
}

/** Each word, and each run of single letters put together ("p u t a"). */
function separateWords(words: string[]): string[] {
  const out: string[] = [];
  let spelled = "";
  for (const word of words) {
    if (word.length === 1) { spelled += word; continue; }
    if (spelled) out.push(spelled);
    spelled = "";
    out.push(word);
  }
  if (spelled) out.push(spelled);
  return out;
}

/** "puuuta", "pputa" and "putaa" are "puta", "perrra" is "perra" (never "pera"), and "xputax" is "puta" in a frame. */
const spellings = (word: string) => ALLOWED.has(word) ? [] : [
  word,
  word.replace(/(.)\1+/g, "$1"),
  word.replace(/(.)\1{2,}/g, "$1$1"),
  word.replace(/([aiu])\1+/g, "$1").replace(/([eo])\1+$/, "$1"),
  word.replace(/^x+|x+$/g, ""),
];

const isListedWord = (word: string) => BLOCKED_WORDS.has(word) || (word.endsWith("s") && BLOCKED_WORDS.has(word.slice(0, -1)));

// The little words put in front to slip past a whole-word list: "elputo" is "el puto".
const LEADS = ["el", "la", "los", "las", "soy", "tu", "mi", "mr", "the", "don"];
const isBlockedWord = (word: string) =>
  isListedWord(word) || LEADS.some((lead) => word.startsWith(lead) && word.length >= lead.length + 3 && isListedWord(word.slice(lead.length)));

/**
 * A word, or a whole name read as one word ("pu.ta", "mier.da"): only an exact match or a phrase counts, never a part of it,
 * because joining neighbours would otherwise find bad words that nobody wrote.
 */
const isBlockedWhole = (word: string) =>
  isBlockedWord(word) || BLOCKED_INSIDE.some((stem) => ["", "a", "o", "as", "os"].some((ending) => word === stem + ending)) ||
  BLOCKED_PHRASES.some((phrase) => word.includes(phrase));

/** The word lists against one reading of a name. */
function holdsBlockedWord(name: string): boolean {
  // Read as it is shown: unseen characters out first (JavaScript counts one of them as a space), then no space around it and
  // each run of space as one, so that nothing can split a word or push it out of what is read.
  const shown = withoutUnseen(name).trim().replace(/\s{2,}/g, " ").slice(0, READ_AT_MOST);
  return variants(shown.replace(NAMES_WITH_A_NUMBER, "$1")).some((variant) =>
    // Capitals read as the start of a word: every rule applies.
    readings(splitCapitals(variant)).some((words) =>
      separateWords(words).flatMap(spellings).some((word) => isBlockedWord(word) || BLOCKED_INSIDE.some((stem) => word.includes(stem))) ||
      spellings(words.join("")).some(isBlockedWhole)) ||
    // Capitals read as noise ("PuTa_Juan"): whole words only, or "PorNelson" would be one word with "porn" inside.
    readings(variant).some((words) => separateWords(words).flatMap(spellings).some(isBlockedWhole)));
}

/** Does this name hold a bad word, plain or thinly disguised? One that could be drawn turned around counts too. No list catches everything. */
export function hasBlockedWord(name: string): boolean {
  if (TURNS_TEXT.test(name) || (WRAPS_TEXT.test(name) && RIGHT_TO_LEFT_TEXT.test(name))) return true;
  // Whether such a character leaves a gap or nothing depends on the screen, so a name that holds one is read both ways.
  const gapped = name.replace(MAY_SHOW, " ");
  return holdsBlockedWord(name) || (gapped !== name && holdsBlockedWord(gapped));
}

function isReserved(name: string): boolean {
  return variants(name).some((variant) =>
    [...readings(splitCapitals(variant)), ...readings(variant)].some((words) => {
      const joined = words.join("");
      return HOUSE_NAME.test(joined) && HOUSE_WORD.test(joined);
    }));
}

/**
 * A permanent team's name follows the same rules as a username about what it says (Founder, 2027-01-02): no bad word, and not one of
 * URBANO's own words. It is written freely: spaces, accents and ñ are fine.
 */
export function isTeamNameRefused(name: string): boolean {
  return hasBlockedWord(name) || isReserved(name);
}

export type UsernameProblem = "DISPLAY_NAME_FORMAT" | "NAME_NOT_ALLOWED";

/** What an API says about each problem; the pages show their own words, chosen by the code. */
export const NAME_PROBLEM_MESSAGE: Record<UsernameProblem, string> = {
  DISPLAY_NAME_FORMAT: "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row.",
  NAME_NOT_ALLOWED: "That name is not allowed. Choose another.",
};

/** What stops this being chosen as an account username, if anything. Expects the cleaned name (see cleanDisplayName). */
export function usernameProblem(name: string): UsernameProblem | null {
  if (!USERNAME.test(name)) return "DISPLAY_NAME_FORMAT";
  return isReserved(name) || hasBlockedWord(name) ? "NAME_NOT_ALLOWED" : null;
}

/**
 * May an account use this name in a room although the filter refuses it? Only when it is the name the account already has and
 * that stored name is itself refused. A clean stored name opens nothing: capitals split words, so «Vergara» must not let
 * «VergaRa» in. (The Sala fills in at most 40 characters of a name.)
 */
export function isKeptName(sent: unknown, own: string | null | undefined): boolean {
  if (typeof sent !== "string" || typeof own !== "string") return false;
  const key = displayNameKey(sent);
  if (key === "" || (key !== displayNameKey(own) && key !== displayNameKey(own.slice(0, 40)))) return false;
  return hasBlockedWord(own);
}

/**
 * Is this the very name the account already has? Read the way every name is read (capitals, accents on vowels and extra spaces do
 * not make another one; the Sala fills in at most 40 characters). At an ordinary Poker table an account whose own name is already
 * seated there (a closed tab loses the key of the seat) is not a second guest but the same person coming back.
 */
export function isOwnName(sent: unknown, own: string | null | undefined): boolean {
  if (typeof sent !== "string" || typeof own !== "string") return false;
  const key = displayNameKey(sent);
  return key !== "" && (key === displayNameKey(own) || key === displayNameKey(own.slice(0, 40)));
}
