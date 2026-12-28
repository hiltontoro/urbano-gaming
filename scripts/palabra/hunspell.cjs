// The forms a Hunspell dictionary describes: each entry with its suffixes and prefixes. Only what the Spanish files
// in es_HN/ use: UTF-8 flags, SFX and PFX rules with conditions, cross products and one level of continuation.
"use strict";

function parseAffixes(text) {
  const affixes = { SFX: new Map(), PFX: new Map() };
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(/\s+/);
    const [type, flag] = parts;
    if (type !== "SFX" && type !== "PFX") continue;
    const table = affixes[type];
    if (!table.has(flag)) {
      // the first line of a flag is its header: "SFX A Y 12"
      table.set(flag, { cross: parts[2] === "Y", rules: [] });
      continue;
    }
    const [add, more = ""] = parts[3].split("/");
    const condition = parts[4] || ".";
    table.get(flag).rules.push({
      strip: parts[2] === "0" ? "" : parts[2],
      add: add === "0" ? "" : add,
      more: Array.from(more),
      test: condition === "." ? null : new RegExp(type === "SFX" ? condition + "$" : "^" + condition, "u"),
    });
  }
  return affixes;
}

function suffixed(word, rule) {
  if (!word.endsWith(rule.strip) || (rule.test && !rule.test.test(word))) return null;
  return word.slice(0, word.length - rule.strip.length) + rule.add;
}

function prefixed(word, rule) {
  if (!word.startsWith(rule.strip) || (rule.test && !rule.test.test(word))) return null;
  return rule.add + word.slice(rule.strip.length);
}

/** Every form of every entry, as a Set. Entries with a capital (names, initials) are left out. */
function expand(affText, dicText) {
  const { SFX, PFX } = parseAffixes(affText);
  const forms = new Set();
  // the first line of a .dic is its entry count
  for (const line of dicText.split(/\r?\n/).slice(1)) {
    const [word, flagText = ""] = line.trim().split(/\s+/)[0].split("/");
    if (!word || word !== word.toLowerCase()) continue;
    const flags = Array.from(flagText);
    forms.add(word);
    const crossable = [word];
    for (const flag of flags) {
      const group = SFX.get(flag);
      if (!group) continue;
      for (const rule of group.rules) {
        const form = suffixed(word, rule);
        if (form === null) continue;
        forms.add(form);
        if (group.cross) crossable.push(form);
        for (const next of rule.more) {
          for (const second of SFX.get(next)?.rules ?? []) {
            const twice = suffixed(form, second);
            if (twice !== null) forms.add(twice);
          }
        }
      }
    }
    for (const flag of flags) {
      const group = PFX.get(flag);
      if (!group) continue;
      for (const rule of group.rules) {
        for (const base of group.cross ? crossable : [word]) {
          const form = prefixed(base, rule);
          if (form !== null) forms.add(form);
        }
      }
    }
  }
  return forms;
}

module.exports = { expand };
