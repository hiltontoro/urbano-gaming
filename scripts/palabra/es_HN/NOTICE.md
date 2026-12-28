# Spanish (Honduras) spelling dictionary

`es_HN.aff` and `es_HN.dic` are the RLA-ES dictionary, first developed by Santiago Bosio, unmodified, as distributed
with LibreOffice (github.com/LibreOffice/dictionaries, folder `es`, commit 762abe74008b94b2ff06db6f4024b59a8254c467).

Its authors offer it under your choice of GNU GPL 3 or later, GNU LGPL 3 or later, or Mozilla Public License 1.1 or
later (their `README_hunspell_es.txt`, same folder upstream). It is used here under the **MPL 1.1 or later**:
https://www.mozilla.org/MPL/1.1/

URBANO Palabra uses it only to know which words to accept as a try: `scripts/buildPalabraWords.cjs` writes its
five-letter forms into `lib/palabra/allowed.json`, and those forms are under the same licence.
