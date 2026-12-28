// Prints, of the words in the file given (one per line), the ones macOS does not know in Spanish.
// Used by scripts/buildPalabraWords.cjs; macOS only.
ObjC.import("AppKit");
function run(argv) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null).js;
  const checker = $.NSSpellChecker.sharedSpellChecker;
  const unknown = [];
  for (const word of text.split("\n")) {
    if (!word) continue;
    const range = checker.checkSpellingOfStringStartingAtLanguageWrapInSpellDocumentWithTagWordCount(word, 0, "es", false, 0, null);
    if (Number(range.length) > 0) unknown.push(word);
  }
  return unknown.join("\n");
}
