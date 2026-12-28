// Builds URBANO Palabra's two word files from the lists in scripts/palabra/:
//   lib/palabra/answers.json  the words the word of the day is picked from, with their accents
//   lib/palabra/allowed.json  every word accepted as a guess, without accents (ñ is its own letter)
// The guesses are every five-letter form in the es_HN dictionary (see its NOTICE.md), plus the answers and the other
// listed words, their plurals and feminines, and the verbs conjugated, for what the dictionary lacks. Spelling of the
// listed and conjugated ones is checked with the Spanish checker of macOS, so what the conjugator invents is dropped.
// macOS only.
//
//   node scripts/buildPalabraWords.cjs
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { expand } = require("./palabra/hunspell.cjs");

const ROOT = path.join(__dirname, "..");
const SOURCES = path.join(__dirname, "palabra");

/** Lowercase without accents or dieresis; ñ stays. */
function plain(word) {
  return word.toLowerCase().replace(/ñ/g, "\u0001").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\u0001/g, "ñ");
}
const fits = (word) => /^[a-zñ]{5}$/.test(plain(word));

function read(name) {
  return fs
    .readFileSync(path.join(SOURCES, name), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.normalize("NFC").toLowerCase());
}

function plural(word) {
  if (/[aeiouáéó]$/.test(word)) return word + "s";
  if (word.endsWith("z")) return word.slice(0, -1) + "ces";
  // limón → limones: the written accent goes when a syllable is added
  return word.replace(/[áéíóú](?=[ns]$)/, (vowel) => plain(vowel)) + "es";
}

function inflect(word) {
  const forms = [word, plural(word)];
  if (word.endsWith("o")) forms.push(word.slice(0, -1) + "a", word.slice(0, -1) + "as");
  return forms;
}

const ENDINGS = {
  ar: "o as a amos an é aste ó aron aba abas aban aré arás ará aría e es emos en ad ado ada ados adas ando ar".split(" "),
  er: "o es e emos en í iste ió imos ía ías ían eré erá a as amos an ed ido ida idos idas er".split(" "),
  ir: "o es e imos en í iste ió ía ías ían iré irá a as amos an id ido ida idos idas ir".split(" "),
};
// How a voseo speaker says it; the spell checker does not know these, and they are always built on the plain stem.
const VOSEO = { ar: ["ás", "á", "és"], er: ["és", "é", "ás"], ir: ["ís", "í", "ás"] };

/** The stem and the ways it changes: e→ie, o→ue, e→i, u→ue (jugar), o→u (dormir), and -uir adds y. */
function stems(stem, infinitive) {
  const change = (from, to) => stem.replace(new RegExp(from + "(?=[^aeiou]*[aeiou]?$)"), to);
  const out = new Set([stem, change("e", "ie"), change("o", "ue"), change("e", "i"), change("u", "ue"), change("o", "u")]);
  if (infinitive.endsWith("uir")) out.add(stem + "y");
  return [...out];
}

/** The spelling that keeps the sound before this ending: toqué, llegué, crucé; venzo, cojo, sigo, nazco. */
function respell(stem, type, ending) {
  const out = [stem];
  if (type === "ar" && /^[eé]/.test(ending)) out.push(stem.replace(/c$/, "qu").replace(/g$/, "gu").replace(/z$/, "c"));
  if (type !== "ar" && /^[ao]/.test(ending)) out.push(stem.replace(/c$/, "z"), stem.replace(/c$/, "zc"), stem.replace(/gu$/, "g"), stem.replace(/g$/, "j"));
  return out;
}

function conjugate(infinitive) {
  const bare = plain(infinitive);
  const type = bare.slice(-2);
  if (!ENDINGS[type]) return { checked: [], voseo: [] };
  const stem = infinitive.slice(0, -2);
  const checked = new Set();
  for (const variant of stems(stem, infinitive)) {
    for (const ending of ENDINGS[type]) {
      for (const spelled of respell(variant, type, ending)) {
        checked.add(spelled + ending);
        // leyó, cayeron: the i of the ending turns into y after a vowel
        if (/[aeou]$/.test(spelled) && /^i[óe]/.test(ending)) checked.add(spelled + "y" + ending.slice(1));
      }
    }
  }
  return { checked: [...checked], voseo: VOSEO[type].map((ending) => respell(stem, type, ending).at(-1) + ending) };
}

function unknownWords(words) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "palabra-")), "words.txt");
  fs.writeFileSync(file, words.join("\n"));
  const out = execFileSync("osascript", ["-l", "JavaScript", path.join(SOURCES, "spellcheck.jxa.js"), file], { maxBuffer: 1 << 26 });
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  return new Set(out.toString("utf8").split("\n").filter(Boolean));
}

function main() {
  const listed = read("answers.txt");
  const verbs = [
    ...new Set(read("verbs.txt").concat(fs.readdirSync(SOURCES).filter((name) => /^words.*\.txt$/.test(name)).flatMap(read).filter((w) => /[aei]r$/.test(plain(w)) && w.length > 3))),
  ];

  const candidates = new Set();
  const others = fs.readdirSync(SOURCES).filter((name) => /^words.*\.txt$/.test(name)).sort().flatMap(read);
  for (const word of [...listed, ...others]) for (const form of inflect(word)) if (fits(form)) candidates.add(form);
  for (const word of read("forms.txt")) if (fits(word)) candidates.add(word);
  const voseo = [];
  const badVerbs = unknownWords(verbs);
  for (const verb of verbs) {
    if (badVerbs.has(verb)) continue;
    const forms = conjugate(verb);
    for (const form of forms.checked) if (fits(form)) candidates.add(form);
    voseo.push(...forms.voseo.filter(fits));
  }

  const unknown = unknownWords([...candidates]);
  const answers = [];
  const seen = new Set();
  const dropped = [];
  for (const word of listed) {
    if (!fits(word) || unknown.has(word)) dropped.push(word);
    else if (!seen.has(plain(word))) {
      seen.add(plain(word));
      answers.push(word);
    }
  }
  const readDictionary = (name) => fs.readFileSync(path.join(SOURCES, "es_HN", name), "utf8");
  const dictionary = [...expand(readDictionary("es_HN.aff"), readDictionary("es_HN.dic"))].filter(fits);
  const allowed = [...new Set([...candidates].filter((w) => !unknown.has(w)).concat(voseo, dictionary).map(plain))].sort();

  const out = path.join(ROOT, "lib", "palabra");
  fs.mkdirSync(out, { recursive: true });
  const write = (name, list) => fs.writeFileSync(path.join(out, name), JSON.stringify(list) + "\n");
  write("answers.json", answers);
  write("allowed.json", allowed);
  console.log("answers:", answers.length, "allowed:", allowed.length);
  const known = new Set(dictionary.map(plain));
  console.log("answers the dictionary does not have:", answers.filter((w) => !known.has(plain(w))).join(" ") || "none");
  console.log("left out of the answers (not five letters, or unknown to the checker):", dropped.join(" ") || "none");
  console.log("words ending like a verb that the checker does not know:", badVerbs.size);
}

module.exports = { plain, plural, inflect, conjugate };
if (require.main === module) main();
