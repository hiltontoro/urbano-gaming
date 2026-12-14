import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { scanUiText } from "./helpers/uiText";

/**
 * Spanish on the Competitions pages (Founder decision 2026-12-11: everything in Competitions can be read in Spanish).
 *
 * The English sentence is the key. This file proves that every sentence those pages put on screen goes through say() or is part of their own markup, and that
 * each one has a Spanish entry with the same {n} values; then that the pages actually come out in Spanish, and in English when Spanish is not chosen or the
 * dictionary does not load. A single lowercase word chosen by a condition is not recognised as a sentence by the scanner, so it cannot be caught here.
 */

const PAGES = ["public/competitions.html", "public/competitions-admin.html", "public/become-a-host.html", "public/host-applications-admin.html", "public/competitions-override.html"];
const SCRIPTS = ["public/competitionsEntries.js", "public/competitionCaptainResults.js", "public/competitionsLifecycle.js"];
const ATTRIBUTES = ["placeholder", "aria-label", "title", "alt"];

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const normal = (value: string) => value.replace(/\s+/g, " ").trim();
const hasWords = (value: string) => /[A-Za-z]{2,}/.test(value);
const slots = (value: string) => (value.match(/\{\d+\}/g) ?? []).sort().join();
const inlineScripts = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

function dictionary(): Record<string, string> {
  const dom = new JSDOM("<!doctype html>", { runScripts: "outside-only", url: "http://localhost/" });
  dom.window.eval(read("public/competitionsI18n.es.js"));
  dom.window.eval(read("public/competitionsI18n.js"));
  return (dom.window as any).CompetitionsI18n.dictionary();
}

/** Every text node and readable attribute of a parsed piece of markup. */
function markupTexts(root: Element): string[] {
  const out: string[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = (node.parentNode as Element).nodeName;
    if (parent !== "SCRIPT" && parent !== "STYLE") out.push(node.nodeValue ?? "");
  }
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value) out.push(value);
    }
  }
  return out.map(normal).filter((text) => hasWords(text));
}

/** What the sources of one page or script would show that has no Spanish, as readable problems. */
function problemsIn(file: string, source: string, es: Record<string, string>): string[] {
  const problems: string[] = [];
  const need = (key: string, where: string) => {
    if (!Object.prototype.hasOwnProperty.call(es, key)) problems.push(`${file}: no Spanish for ${where} ${JSON.stringify(key)}`);
    else if (slots(es[key]) !== slots(key)) problems.push(`${file}: the values of ${JSON.stringify(key)} differ in ${JSON.stringify(es[key])}`);
  };
  if (file.endsWith(".html")) {
    const doc = new JSDOM(source).window.document;
    markupTexts(doc.body).forEach((text) => need(text, "page text"));
    need(normal(doc.title), "the title");
  }
  for (const code of file.endsWith(".html") ? inlineScripts(source) : [source]) {
    for (const text of scanUiText(code).texts) {
      if (text.wrapped) need(text.template, "say()");
      else problems.push(`${file}: a sentence that does not go through say(): ${JSON.stringify(text.template)}`);
    }
    // Markup the script writes itself is translated on the DOM it becomes, so its words must be whole sentences with no value inside them.
    const tree = ts.createSourceFile("page.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (node: ts.Node): void => {
      let markup: string | null = null;
      if (ts.isStringLiteralLike(node)) markup = node.text;
      else if (ts.isTemplateExpression(node)) markup = node.head.text + node.templateSpans.map((span) => "\u0001" + span.literal.text).join("");
      if (markup !== null && markup.trim().startsWith("<")) {
        const doc = new JSDOM("<!doctype html><body><table><tbody></tbody></table></body>").window.document;
        const holder = /^\s*<tr[\s>]/.test(markup) ? doc.querySelector("tbody")! : doc.body.appendChild(doc.createElement("div"));
        holder.innerHTML = markup.trim();
        for (const text of markupTexts(holder)) {
          if (!text.includes("\u0001")) need(text, "markup");
          else if (hasWords(text.replace(/\u0001/g, ""))) problems.push(`${file}: words and a value in the same markup text: ${JSON.stringify(text)}`);
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return problems;
}

describe("the Spanish file is data only", () => {
  it("is one plain JSON object after its comment lines, so it can hold no code; it names no route, and every server shape has its sentence", () => {
    const source = read("public/competitionsI18n.es.js");
    const prefix = "window.CompetitionsI18nEs = ";
    const at = source.indexOf(prefix);
    expect(source.slice(0, at)).toMatch(/^(\/\/[^\n]*\n)+$/);
    expect(source.endsWith(";\n")).toBe(true);
    const data = JSON.parse(source.slice(at + prefix.length, -2)) as { text: Record<string, unknown>; server: string[]; fields: Record<string, unknown> };
    expect(Object.keys(data).sort()).toEqual(["fields", "server", "text"]);
    for (const value of [...Object.values(data.text), ...Object.values(data.fields)]) expect(typeof value).toBe("string");
    expect(data.server.length).toBeGreaterThan(0);
    for (const shape of data.server) expect(typeof data.text[shape], shape).toBe("string");
    expect(source).not.toContain("/api/");
  });
});

describe("every word of the Competitions pages has Spanish", () => {
  const es = dictionary();

  it.each([...PAGES, ...SCRIPTS])("%s: each sentence goes through say() or its own markup, and each has a translation with the same values", (file) => {
    expect(problemsIn(file, read(file), es)).toEqual([]);
  });

  it("these checks can fail: a new sentence, an unwrapped one, a markup one and a changed value are all reported", () => {
    const page = read("public/competitions.html");
    const added = page.replace("function say(source) {", 'document.title = "An unwrapped new sentence here";\nsay("A wrapped sentence nobody translated");\nel(`<p>A markup sentence nobody translated</p>`);\nfunction say(source) {');
    const found = problemsIn("public/competitions.html", added, es).join("\n");
    expect(found).toContain('does not go through say(): "An unwrapped new sentence here"');
    expect(found).toContain('no Spanish for say() "A wrapped sentence nobody translated"');
    expect(found).toContain('no Spanish for markup "A markup sentence nobody translated"');
    const changed = { ...es, "{0} of {1} matches completed": "{0} partidos jugados" };
    expect(problemsIn("public/competitionCaptainResults.js", read("public/competitionCaptainResults.js"), changed).join("\n")).toContain("the values of");
  });
});

/** A window with the two language scripts evaluated over a page's static markup, as the browser loads them. */
function staticPage(file: string, language: "es" | "en" | null) {
  const dom = new JSDOM(read(file).replace(/<script[\s\S]*?<\/script>/g, ""), { runScripts: "outside-only", url: "http://localhost/" });
  if (language) dom.window.localStorage.setItem("urbano.lang", language);
  dom.window.eval(read("public/urbanoI18n.js"));
  dom.window.eval(read("public/competitionsI18n.es.js"));
  dom.window.eval(read("public/competitionsI18n.js"));
  return dom.window;
}

describe("the pages come out in the chosen language", () => {
  it.each(PAGES)("%s loads the language scripts before the sign-in module and offers ES and EN", (file) => {
    const html = read(file);
    const at = (src: string) => html.indexOf(`<script src="${src}"></script>`);
    expect(at("/urbanoI18n.js")).toBeGreaterThan(-1);
    expect(at("/competitionsI18n.es.js")).toBeGreaterThan(at("/urbanoI18n.js"));
    expect(at("/competitionsI18n.js")).toBeGreaterThan(at("/competitionsI18n.es.js"));
    expect(at("/urbanoAuth.js")).toBeGreaterThan(at("/competitionsI18n.js"));
    const doc = new JSDOM(html).window.document;
    expect(Array.from(doc.querySelectorAll("[data-lang]")).map((b) => b.getAttribute("data-lang"))).toEqual(["es", "en"]);
  });

  it("Spanish is the default: title, headings, labels and placeholders are translated; choosing English leaves the page as written", () => {
    const spanish = staticPage("public/competitions-admin.html", null);
    expect(spanish.document.title).toBe("Administración de competencias — URBANO Gaming");
    expect(spanish.document.body.textContent).toContain("Competencias — Administración del organizador");
    expect(spanish.document.body.textContent).not.toContain("Organizer Admin");
    expect(spanish.document.documentElement.getAttribute("lang")).toBe("es");

    const english = staticPage("public/competitions-admin.html", "en");
    expect(english.document.title).toBe("Competitions Admin — URBANO Gaming");
    expect(english.document.body.textContent).toContain("Competitions — Organizer Admin");
  });

  it("say() words come out in Spanish with their values; names and unknown text are never touched", () => {
    const i18n = (staticPage("public/competitions.html", "es") as any).CompetitionsI18n;
    expect(i18n.t("{0} of {1} matches completed", [2, 3])).toBe("2 de 3 partidos jugados");
    expect(i18n.t("Champion: {0}", ["The Score <b>"])).toBe("Campeón: The Score <b>");
    expect(i18n.t("A sentence with no translation {0}", ["x"])).toBe("A sentence with no translation x");
    expect(i18n.locale()).toBe("es-HN");
  });

  it("server messages: exact sentences and known shapes are translated, anything else is shown as received", () => {
    const i18n = (staticPage("public/competitions.html", "es") as any).CompetitionsI18n;
    expect(i18n.serverMessage("Competition not found.")).toBe("No se encontró la competencia.");
    expect(i18n.serverMessage("The host application is not valid: contact_phone.")).toBe("La postulación no es válida: el teléfono.");
    expect(i18n.serverMessage("The recorded draw could not be verified: a digest is malformed.")).toBe("No se pudo verificar el sorteo registrado: una huella está mal formada.");
    expect(i18n.serverMessage("Something the dictionary has never seen.")).toBe("Something the dictionary has never seen.");
    expect((staticPage("public/competitions.html", "en") as any).CompetitionsI18n.serverMessage("Competition not found.")).toBe("Competition not found.");
  });

  it("markup the page builds is translated on its empty shell, so a name put in afterwards stays as it is", () => {
    const window = staticPage("public/competitions.html", "es") as any;
    const node = window.document.createElement("div");
    node.innerHTML = '<p>Your proposed team <strong></strong> was not accepted.</p><input placeholder="e.g. draft-1">';
    window.CompetitionsI18n.translate(node);
    node.querySelector("strong").textContent = "Pending"; // a team may be called like a word of the page
    expect(node.querySelector("p").textContent).toBe("Tu equipo propuesto Pending no fue aceptado.");
    expect(node.querySelector("input").getAttribute("placeholder")).toBe("p. ej. borrador-1");
  });
});
