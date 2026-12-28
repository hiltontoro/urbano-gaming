import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

/**
 * Session shell UI contract (host.html + participant.html + session-shell.css).
 *
 * No automated check covers anything visual in this repository, so a restyle can silently regress. These tests do NOT assert how the pages
 * look. They pin the structural promises the modernization depends on, each of which was an actual defect or an actual risk:
 *   - both pages link the shared stylesheet (so they cannot drift apart again) and load the 800 weight the headings use;
 *   - the brand mark is wrapped (halo as a blurred pseudo-element) and never uses filter: drop-shadow, which traces the opaque SVG square;
 *   - `.option-btn` declares a text color (a <button> does not inherit the body color, so unselected options rendered black on #1c1c1c);
 *   - the host's lifecycle controls (Lock Lobby, Start / Next / Close / Reveal, Close Quiz, End Session, rematch) all live in ONE dock, and the
 *     shared primary-action button stays inside its bar (the scripts show and hide it only through that bar);
 *   - no stylesheet rule gives a `display` to an element the page scripts show and hide through an inline style (the inline value would win,
 *     so the rule would silently never apply and, worse, would look as if it did in a screenshot taken in one state);
 *   - every id the scripts dereference still exists as static markup;
 *   - the defects an independent adversarial review confirmed (see the "review findings" block at the end): a leaderboard that numbered rows
 *     by DOM position (ties and all-zero scores contradicted it), a stepper whose check dots sat 4px low, a pinned dock that could outgrow
 *     the screen, an un-pin rule that sent the controls to the end of the page, 1.5:1 field borders, keyboard hints with no handler, a
 *     reduced-motion override that lost the cascade, and a 1px media-query gap.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const HOST_HTML = read("public/host.html");
const PARTICIPANT_HTML = read("public/participant.html");
const SHELL_CSS = read("public/session-shell.css");

/** The inline <style> of a page (static HTML only; page scripts never run here). */
function inlineCss(html: string): string {
  const m = html.match(/<style>([\s\S]*?)<\/style>/);
  return m ? m[1] : "";
}

type Rule = { selector: string; body: string };

/** Minimal CSS rule flattener: drops comments and @keyframes, descends into @media / @supports. Enough for these hand-written sheets. */
function flattenRules(cssText: string): Rule[] {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const walk = (src: string) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf("{", i);
      if (open === -1) break;
      const prelude = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < src.length && depth > 0) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}") depth--;
        j++;
      }
      const inner = src.slice(open + 1, j - 1);
      if (/^@(media|supports)\b/.test(prelude)) walk(inner);
      else if (!prelude.startsWith("@")) rules.push({ selector: prelude, body: inner });
      i = j;
    }
  };
  walk(css);
  return rules;
}

const SHELL_RULES = flattenRules(SHELL_CSS);
const HOST_RULES = [...SHELL_RULES, ...flattenRules(inlineCss(HOST_HTML))];
const PARTICIPANT_RULES = [...SHELL_RULES, ...flattenRules(inlineCss(PARTICIPANT_HTML))];

const declares = (body: string, property: string) => new RegExp(`(^|[;\\s])${property}\\s*:`, "i").test(body);

/**
 * Ids whose `display` the page scripts write inline (el.style.display = ...). Audited from the scripts; a stylesheet `display` on any of
 * these would be overridden the moment the script runs.
 */
const HOST_TOGGLED_IDS = [
  "status-banner", "pre-create", "poker-host-panels", "session-panels", "interactionLabel", "capabilityDeclareError",
  "pokerConfigFields", "btn-save-items", "btn-new-session", "btn-change-game-session", "btn-rematch", "rematchHint", "manageContentToggle",
  "btn-lock-lobby-compact", "primaryActionBar", "turnTypeSelector", "triviaFinalResultsBanner", "quizFinalResultsBanner",
  "btn-turn-type-open-response", "btn-turn-type-trivia", "btn-turn-type-quiz", "btn-turn-type-voting", "votingCandidatesInput",
  "promptCard", "progressCard", "resultsCard", "votingResultsCard", "standingsCard", "winnerBanner", "quizCard", "pokerTableEndedBanner",
  "btn-poker-open", "btn-poker-start-hand", "btn-poker-end-table", "btn-change-game-poker", "btn-poker-new-table", "duelCard", "duelSetupState", "duelActiveState", "duelLastResult",
  "duelMultipleChoiceFields", "duelMathDuelFields", "duelPulseFields", "syncDebugPanel", "devInfoCard", "debugOutputDetails",
];
const PARTICIPANT_TOGGLED_IDS = [
  "status-banner", "join-panel", "game-panels", "poker-panels", "poker-seat-panel", "state-card", "promptCard", "quizCard", "quizCompleteCard", "duelCard",
  "submitCard", "optionsCard", "votingCard", "progressCard", "resultsCard", "votingResultsCard", "standingsCard", "continuationCard",
  "joinNextSection", "winnerBanner", "quizCompleteWinner", "questionProgressLabel", "stepper", "quizNextButton", "quizWaitingMessage",
  "poker-own-table", "btn-back-to-table-form", "btn-back-to-table-seats",
  "submittedNote", "optionsSubmittedNote", "votingSubmittedNote", "mathDuelRace", "pageSubtitle", "syncDebugPanel", "debugOutputDetails",
];

/** `.collapsed` visibility rules are the sanctioned exception: the scripts toggle the class, never an inline display, for these. */
const isCollapsedRule = (r: Rule) => /\.collapsed\b/.test(r.selector);

/** Splits a selector list at top-level commas (a comma inside :has(...) / :not(...) does not separate selectors). */
function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of selector) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** The compound selector a rule actually styles: the part after the last top-level combinator (space, >, +, ~). */
function subjectOf(selector: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1;
  }
  return selector.slice(start);
}

function displayViolations(rules: Rule[], ids: string[]): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (!declares(r.body, "display") || isCollapsedRule(r)) continue;
    for (const sel of splitSelectorList(r.selector)) {
      const subject = subjectOf(sel);
      for (const id of ids) {
        // Only a rule whose SUBJECT is the toggled element is a violation: `.dock #progressCard h2 { display: none }` styles an <h2>.
        if (new RegExp(`#${id.replace(/-/g, "\\-")}(?![\\w-])`).test(subject)) out.push(`${sel} { display } targets #${id}`);
      }
    }
  }
  return out;
}

describe("shared stylesheet", () => {
  it("exists, and both pages link it before their own inline rules", () => {
    expect(SHELL_CSS.length).toBeGreaterThan(1000);
    for (const [name, html] of [["host.html", HOST_HTML], ["participant.html", PARTICIPANT_HTML]] as const) {
      const link = html.indexOf('<link rel="stylesheet" href="/session-shell.css">');
      const style = html.indexOf("<style>");
      expect(link, `${name} must link /session-shell.css`).toBeGreaterThan(-1);
      expect(link, `${name}: the shared sheet must come before the page's own <style>`).toBeLessThan(style);
    }
  });

  it("loads the Montserrat 800 weight the headings use (the 700 cut would silently stand in for it)", () => {
    for (const html of [HOST_HTML, PARTICIPANT_HTML]) {
      const href = html.match(/fonts\.googleapis\.com\/css2\?[^"]+/)?.[0] ?? "";
      expect(href).toContain("Montserrat:wght@400;600;700;800");
    }
  });

  it("keeps the mobile viewport and declares the page language and theme color", () => {
    for (const html of [HOST_HTML, PARTICIPANT_HTML]) {
      expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1" />');
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('<meta name="theme-color" content="#0a0a0a" />');
    }
  });

  it("honors prefers-reduced-motion for every one-shot pulse it defines", () => {
    expect(SHELL_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(SHELL_CSS).toMatch(/prefers-reduced-motion[\s\S]*exp-reveal-pulse[\s\S]*exp-celebrate/);
  });

  it("keeps the Poker win pulse's reduced-motion override above the later inline rule (two classes beat one)", () => {
    const reduced = SHELL_CSS.slice(SHELL_CSS.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".poker-result-card.poker-result-win");
    expect(reduced).not.toMatch(/(^|[\s,])\.poker-result-win\s*[,{]/);
  });
});

describe("brand header", () => {
  it("wraps the mark so its halo is a pseudo-element, in both pages", () => {
    for (const html of [HOST_HTML, PARTICIPANT_HTML]) {
      expect(html).toContain('<span class="brand-mark-wrap"><img class="brand-mark" src="/urbano-mark.svg" alt="" /></span>');
    }
    expect(SHELL_CSS).toMatch(/\.brand-mark-wrap::before/);
  });

  it("never draws the halo with filter: drop-shadow (the SVG is an opaque square; the filter traces a purple rectangle)", () => {
    for (const css of [SHELL_CSS, inlineCss(HOST_HTML), inlineCss(PARTICIPANT_HTML)]) {
      const declarationsOnly = css.replace(/\/\*[\s\S]*?\*\//g, ""); // comments may (and do) explain why the filter is banned
      expect(declarationsOnly).not.toMatch(/drop-shadow/);
    }
  });

  it("keeps the wordmark ivory, never gold (Brandbook: la letra nunca es dorada)", () => {
    const word = SHELL_RULES.find((r) => r.selector === ".brand-word");
    expect(word).toBeDefined();
    expect(word!.body).toMatch(/color:\s*var\(--ink\)/);
  });
});

describe("answer options (participant)", () => {
  it("declares a label color on .option-btn: a <button> does not inherit the body color, so it rendered black on #1c1c1c", () => {
    const rule = SHELL_RULES.find((r) => r.selector === ".option-btn");
    expect(rule, ".option-btn rule").toBeDefined();
    expect(declares(rule!.body, "color")).toBe(true);
    expect(rule!.body).toMatch(/color:\s*var\(--ink\)/);
  });

  it("keeps the selected-option badge legible (its own text-fill override, since a disabled option sets -webkit-text-fill-color)", () => {
    const rule = SHELL_RULES.find((r) => r.selector === ".option-btn.selected .option-index-badge");
    expect(rule).toBeDefined();
    expect(rule!.body).toMatch(/-webkit-text-fill-color:\s*var\(--charcoal\)/);
  });

  it("marks correct and wrong picks with something other than color (decoration only, as pseudo-elements: the lists are DOM-pinned)", () => {
    expect(SHELL_RULES.some((r) => r.selector === ".option-btn.is-correct::after" && /content:/.test(r.body))).toBe(true);
    expect(SHELL_RULES.some((r) => r.selector === ".option-btn.is-wrong-selected::after" && /content:/.test(r.body))).toBe(true);
  });
});

describe("host controls dock", () => {
  const doc = new JSDOM(HOST_HTML).window.document; // no scripts run: static markup only
  const dock = doc.getElementById("hostDock");

  it("exists once and is labelled for assistive technology", () => {
    expect(dock).not.toBeNull();
    expect(doc.querySelectorAll("#hostDock").length).toBe(1);
    expect(dock!.getAttribute("aria-label")).toBe("Host controls");
  });

  it.each([
    "btn-lock-lobby-compact",
    "primaryActionBar",
    "btn-primary-action",
    "btn-close-quiz",
    "quizCard",
    "btn-complete",
    "btn-new-session",
    "btn-rematch",
    "btn-change-game-session",
    "rematchHint",
    "stepper",
    "interactionLabel",
    "progressCard",
    "turnTypeSelector",
    "duelDock",
    "btn-start-duel",
    "duelSetupHint",
    "btn-resolve-duel",
    "duelExceptionalControls",
  ])("holds #%s, so the lifecycle controls share one place", (id) => {
    const el = doc.getElementById(id);
    expect(el, `#${id}`).not.toBeNull();
    expect(dock!.contains(el), `#${id} must be inside #hostDock`).toBe(true);
  });

  it("keeps #btn-primary-action inside #primaryActionBar (the scripts show and hide it only through that bar)", () => {
    const bar = doc.getElementById("primaryActionBar")!;
    expect(bar.contains(doc.getElementById("btn-primary-action"))).toBe(true);
  });

  it("starts the Lock Lobby button hidden, exactly as before (the scripts own its visibility)", () => {
    const lock = doc.getElementById("btn-lock-lobby-compact")!;
    expect(lock.getAttribute("style")).toBe("display:none;");
    expect(lock.getAttribute("onclick")).toBe("lockLobby()");
  });

  it("keeps the participants and standings cards out of the dock (they are context, not controls)", () => {
    expect(dock!.contains(doc.getElementById("participantList"))).toBe(false);
    expect(dock!.contains(doc.getElementById("standingsCard"))).toBe(false);
  });

  it("puts the four start forms in the dock's scroll wrapper so a tall form cannot grow the pinned dock", () => {
    const wrapper = dock!.querySelector(".dock-forms");
    expect(wrapper).not.toBeNull();
    for (const id of ["openResponseStartForm", "triviaStartForm", "quizStartForm", "votingStartForm"]) {
      expect(wrapper!.contains(doc.getElementById(id)), `#${id}`).toBe(true);
    }
  });
});

describe("scripts keep working: every id they dereference is still static markup", () => {
  // An id is declared in markup (id="x") or by a script that builds the node itself (node.id = "x"), as the render-safe Duel views do.
  const idsOf = (html: string) => new Set([...html.matchAll(/\bid="([^"]+)"|\.id = "([^"]+)"/g)].map((m) => m[1] ?? m[2]));
  const targetsOf = (html: string) => new Set([...html.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]));

  it.each([
    ["host.html", HOST_HTML],
    ["participant.html", PARTICIPANT_HTML],
  ])("%s", (_name, html) => {
    const ids = idsOf(html);
    const missing = [...targetsOf(html)].filter((t) => !ids.has(t));
    expect(missing).toEqual([]);
  });
});

describe("stylesheets never take over an inline display toggle", () => {
  it("host: no rule gives `display` to an id the scripts show/hide inline", () => {
    expect(displayViolations(HOST_RULES, HOST_TOGGLED_IDS)).toEqual([]);
  });

  it("participant: no rule gives `display` to an id the scripts show/hide inline", () => {
    expect(displayViolations(PARTICIPANT_RULES, PARTICIPANT_TOGGLED_IDS)).toEqual([]);
  });

  /**
   * The one sanctioned forced display. The released Poker block (POKER-PLAYER-TABLE-UI, owned and pinned by pokerParticipantUi.test.ts)
   * keeps its own [hidden] nodes hidden inside .pk-root. It cannot defeat an inline hide: no page script writes an inline display on
   * anything inside .pk-root (they toggle #poker-panels, the container's parent) and the Poker module sets no inline style at all.
   */
  const SANCTIONED_FORCED_DISPLAY = [".pk-root [hidden]"];

  it("no stylesheet forces a display with !important (it would defeat the scripts' inline hide), except the Poker block's own [hidden] rule", () => {
    for (const rules of [SHELL_RULES, HOST_RULES, PARTICIPANT_RULES]) {
      const forced = rules.filter((r) => /display\s*:[^;]*!important/i.test(r.body)).map((r) => r.selector);
      expect(forced.filter((selector) => !SANCTIONED_FORCED_DISPLAY.includes(selector))).toEqual([]);
    }
    // the exception stays exactly that: one rule, hiding only, in the participant page's Poker block; never in the shared sheet or the host
    for (const rules of [SHELL_RULES, HOST_RULES]) {
      expect(rules.filter((r) => SANCTIONED_FORCED_DISPLAY.includes(r.selector))).toEqual([]);
    }
    const sanctioned = PARTICIPANT_RULES.filter((r) => SANCTIONED_FORCED_DISPLAY.includes(r.selector));
    expect(sanctioned.length).toBe(1);
    expect(sanctioned[0].body.replace(/\s+/g, " ").trim()).toBe("display: none !important;");
  });

  it("the sanctioned .collapsed rules stay exact: the scripts toggle the class and quiz.test.ts pins the Quiz one", () => {
    const collapsed = flattenRules(inlineCss(HOST_HTML)).filter(isCollapsedRule).map((r) => `${r.selector} { ${r.body.trim()} }`);
    for (const id of ["openResponseStartForm", "triviaStartForm", "votingStartForm", "quizStartForm", "authoringWorkspaceBody"]) {
      expect(collapsed).toContain(`#${id}.collapsed { display: none; }`);
    }
  });
});

/** WCAG relative luminance / contrast, for the one place a color decision must not regress silently. */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const HOST_INLINE_RULES = flattenRules(inlineCss(HOST_HTML));

describe("review findings: leaderboard", () => {
  it("never numbers rows or crowns the first row (CSS sees DOM position only; ties, all-zero scores and 'no winner' would contradict it)", () => {
    const declarations = SHELL_RULES.map((r) => `${r.selector} { ${r.body} }`).join("\n");
    expect(declarations).not.toMatch(/counter-(increment|reset)\s*:/);
    expect(declarations).not.toMatch(/counter\(/);
    expect(SHELL_RULES.filter((r) => /standing/.test(r.selector) && /:first-child/.test(r.selector))).toEqual([]);
    expect(SHELL_RULES.filter((r) => /standing-row::before/.test(r.selector))).toEqual([]);
  });
});

describe("review findings: stepper", () => {
  it("aligns the check-mark dot with the empty dots (an inline-flex dot holding a glyph was baseline-aligned 4px lower)", () => {
    const dot = SHELL_RULES.find((r) => r.selector === ".step-dot");
    expect(dot).toBeDefined();
    expect(dot!.body).toMatch(/vertical-align:\s*top/);
  });

  it("never hides the current phase label in the host dock (it used to vanish below 980px, leaving six unlabeled dots)", () => {
    const hidden = HOST_INLINE_RULES.filter((r) => /\.step-label/.test(r.selector) && /display\s*:\s*none/.test(r.body));
    expect(hidden).toEqual([]);
  });

  it("labels the stepper as a group in both pages", () => {
    for (const html of [HOST_HTML, PARTICIPANT_HTML]) {
      expect(html).toContain('<div id="stepper" class="stepper');
      expect(html).toMatch(/<div id="stepper"[^>]*role="group"[^>]*aria-label="Session progress"/);
    }
  });
});

describe("review findings: the pinned host dock", () => {
  const pinned = HOST_INLINE_RULES.find((r) => r.selector === ".host-dock" && /position:\s*sticky/.test(r.body));

  it("is capped and scrolls inside, so a long roster can never push the primary action off screen", () => {
    expect(pinned, "pinned .host-dock rule").toBeDefined();
    expect(pinned!.body).toMatch(/max-height:\s*72vh/);
    expect(pinned!.body).toMatch(/overflow-y:\s*auto/);
  });

  it("bounds the open Quiz's one-row-per-participant list inside the dock", () => {
    const list = HOST_INLINE_RULES.find((r) => r.selector === ".host-dock #quizParticipantProgress");
    expect(list).toBeDefined();
    expect(list!.body).toMatch(/max-height:/);
    expect(list!.body).toMatch(/overflow-y:\s*auto/);
  });

  it("when un-pinned for a tall start form (or a short viewport) it keeps its place near the top instead of falling to the end of the page", () => {
    const unpinned = HOST_INLINE_RULES.filter((r) => r.selector.startsWith(".host-dock") && /position:\s*static/.test(r.body));
    expect(unpinned.length).toBeGreaterThanOrEqual(2);
    for (const r of unpinned) {
      expect(r.body, r.selector).toMatch(/order:\s*1\b/);
      expect(r.body, r.selector).toMatch(/max-height:\s*none/);
    }
  });

  it("uses the exact complement of the desktop query (no 1px gap at fractional widths), and unpins on short viewports", () => {
    const css = inlineCss(HOST_HTML);
    expect(css).toContain("@media (min-width: 980px)");
    expect(css).toContain("@media not all and (min-width: 980px)");
    expect(css).not.toMatch(/max-width:\s*979px/);
    expect(css).toMatch(/@media \(max-width: 979\.98px\) and \(max-height: 500px\)/);
  });

  it("gives the start-form scroll wrapper room for the 4px focus ring (2px outline + 2px offset)", () => {
    const wrapper = HOST_INLINE_RULES.find((r) => r.selector === ".dock-forms");
    expect(wrapper).toBeDefined();
    const padding = Number(wrapper!.body.match(/padding:\s*(\d+)px/)?.[1] ?? 0);
    expect(padding).toBeGreaterThanOrEqual(4);
  });

  it("explains a Trivia-only session with nothing queued (the lone disabled pill is collapsed, so the hint is the only explanation)", () => {
    const hint = HOST_INLINE_RULES.find((r) => r.selector === "#triviaNextQuestionHint:empty::before");
    expect(hint).toBeDefined();
    expect(hint!.body).toMatch(/content:\s*"Add questions/);
  });
});

describe("review findings: reading order", () => {
  it("puts the controls before the long authoring form in the DOM (keyboard and screen-reader users reach Lock Lobby without tabbing through it)", () => {
    const rail = HOST_HTML.indexOf('class="host-rail"');
    const main = HOST_HTML.indexOf('class="host-main"');
    const authoring = HOST_HTML.indexOf('id="authoringWorkspaceBody"');
    expect(rail).toBeGreaterThan(-1);
    expect(rail).toBeLessThan(main);
    expect(HOST_HTML.indexOf('id="hostDock"')).toBeLessThan(authoring);
  });

  it("orders the post-session buttons in the markup (rematch, new session, end, change game) instead of CSS order hacks", () => {
    const at = (id: string) => HOST_HTML.indexOf(`id="${id}"`);
    expect(at("btn-rematch")).toBeLessThan(at("btn-new-session"));
    expect(at("btn-new-session")).toBeLessThan(at("btn-complete"));
    expect(at("btn-complete")).toBeLessThan(at("btn-change-game-session"));
    expect(HOST_INLINE_RULES.filter((r) => /#btn-(rematch|new-session)/.test(r.selector) && /\border:/.test(r.body))).toEqual([]);
  });

  it("does not turn the host logo into a link (a stray tap must not drop a host out of a live game)", () => {
    expect(HOST_HTML).toMatch(/<div class="brand-identity">/);
    expect(HOST_HTML).not.toMatch(/<a class="brand-identity"/);
  });
});

describe("review findings: fields", () => {
  it("draws text-field boundaries at >= 3:1 on the card, field and dock surfaces (WCAG 1.4.11: the border is the only cue once the placeholder is gone)", () => {
    const token = SHELL_CSS.match(/--field-border:\s*(#[0-9a-fA-F]{6})/)?.[1];
    expect(token, "--field-border token").toBeDefined();
    for (const surface of ["#161616", "#1c1c1c", "#171717"]) expect(contrast(token!, surface), surface).toBeGreaterThanOrEqual(3);
    const field = SHELL_RULES.find((r) => /input:not\(\[type="radio"\]\)/.test(r.selector));
    expect(field!.body).toMatch(/border:\s*1px solid var\(--field-border\)/);
  });

  it("promises no keyboard action it does not perform (there is no <form> and no Enter handler on the join fields)", () => {
    expect(PARTICIPANT_HTML).not.toMatch(/enterkeyhint/);
  });

  it("keeps the 16px floor on the page-level fields that override the shell base (iOS zooms the page below 16px)", () => {
    for (const sel of [".item-filter-input", ".import-card textarea"]) {
      const rule = HOST_INLINE_RULES.find((r) => r.selector === sel);
      expect(rule, sel).toBeDefined();
      expect(Number(rule!.body.match(/font-size:\s*(\d+)px/)?.[1]), sel).toBeGreaterThanOrEqual(16);
    }
  });
});

/**
 * Integration with the released Poker table UI (dd2ddc6). The shell was written before the Poker block existed on this line of work, so
 * these pin the three promises the integration depends on. How the Poker block itself is styled stays pinned by pokerParticipantUi.test.ts.
 */
describe("integration with the released Poker table UI", () => {
  const PARTICIPANT_INLINE_RULES = flattenRules(inlineCss(PARTICIPANT_HTML));

  it("keeps the Poker block once, and never brings back the pre-redesign felt rule", () => {
    expect(PARTICIPANT_HTML.split("POKER-PLAYER-TABLE-UI:BEGIN").length - 1).toBe(1);
    expect(PARTICIPANT_HTML.split("POKER-PLAYER-TABLE-UI:END").length - 1).toBe(1);
    expect(PARTICIPANT_INLINE_RULES.filter((r) => /\.felt\b/.test(r.selector))).toEqual([]);
  });

  // The shell keeps its button transition and press feedback OUT of the Poker table with this exclusion; it styles nothing inside it.
  const POKER_EXCLUSION = ":where(:not(.pk-root *))";

  it("does not let the shared sheet style the Poker container or its classes (the block is self-contained under .pk-root)", () => {
    // Two sanctioned mentions: the reduced-motion override for the old Poker win pulse (the redesign animates nothing, so it is inert), and the
    // exclusion above, which removes shell behaviour from the Poker table instead of styling it.
    const allowed = new Set([".poker-result-card.poker-result-win"]);
    const touching = SHELL_RULES.flatMap((r) => splitSelectorList(r.selector))
      .map((s) => s.split(POKER_EXCLUSION).join(""))
      .filter((s) => /\.pk-|#poker-|\.poker-/.test(s) && !allowed.has(s));
    expect(touching).toEqual([]);
  });

  it("keeps the shell's button transition and press feedback out of the Poker table (the released Poker block animates nothing)", () => {
    const bare = SHELL_RULES.find((r) => r.selector === "button");
    expect(bare, "bare button rule").toBeDefined();
    expect(declares(bare!.body, "transition")).toBe(false);
    const withTransition = SHELL_RULES.find((r) => r.selector === `button${POKER_EXCLUSION}`);
    expect(withTransition, "button transition rule").toBeDefined();
    expect(declares(withTransition!.body, "transition")).toBe(true);
    const press = SHELL_RULES.find((r) => r.selector === `button${POKER_EXCLUSION}:not(:disabled):active`);
    expect(press, "button press rule").toBeDefined();
    expect(press!.body).toMatch(/transform:\s*scale\(/);
    // nothing else can hand a Poker <button> a transition: any other rule that targets a bare `button` may only switch transitions OFF
    const stray = SHELL_RULES.filter(
      (r) => declares(r.body, "transition") && !/transition:\s*none/.test(r.body) && /(^|[\s,>+~])button(?![\w-])/.test(r.selector) && !r.selector.includes(POKER_EXCLUSION),
    ).map((r) => r.selector);
    expect(stray).toEqual([]);
  });

  it("defines the Experience Layer pulses once, in the shared sheet (the pages no longer carry their own copy)", () => {
    for (const name of ["expRevealPulse", "expWinnerPulse"]) {
      expect(SHELL_CSS.split(`@keyframes ${name}`).length - 1, name).toBe(1);
      expect(inlineCss(HOST_HTML), `host.html ${name}`).not.toContain(`@keyframes ${name}`);
      expect(inlineCss(PARTICIPANT_HTML), `participant.html ${name}`).not.toContain(`@keyframes ${name}`);
    }
  });
});

describe("shared glow (/glow.css, one format for every experience)", () => {
  const GLOW_CSS = read("public/glow.css");

  it("is linked by both pages before the shared sheet, which takes its colors from it", () => {
    for (const [name, html] of [["host.html", HOST_HTML], ["participant.html", PARTICIPANT_HTML]] as const) {
      const glow = html.indexOf('<link rel="stylesheet" href="/glow.css">');
      expect(glow, `${name} must link /glow.css`).toBeGreaterThan(-1);
      expect(glow, name).toBeLessThan(html.indexOf('<link rel="stylesheet" href="/session-shell.css">'));
    }
  });

  it("defines every glow variable the shared sheet uses", () => {
    const used = [...new Set(SHELL_CSS.match(/--ug-[a-z-]+/g) ?? [])].sort();
    expect(used.length).toBe(6);
    for (const name of used) expect(GLOW_CSS, name).toContain(`${name}:`);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Poker: a seat is chosen before joining, a room link opens the table it names, and the person who opened the table can play.
// The pages are loaded whole, with the real table module; only the network is made up.
// ---------------------------------------------------------------------------------------------------------------------------------

type Reply = { status: number; json: unknown };
type Respond = (url: string, method: string) => Reply;

const pokerWindows: Array<{ close(): void }> = [];
afterEach(() => {
  while (pokerWindows.length) pokerWindows.pop()!.close();
});
const settle = () => new Promise((r) => setTimeout(r, 20));

/** jsdom's "not implemented" (navigation, scrolling) is expected here; any other page error must be seen. */
function pageConsole() {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) console.error(error);
  });
  return virtualConsole;
}

async function loadWhole(file: string, respond: Respond, o: { query?: string; session?: Record<string, string>; local?: Record<string, string>; scripts?: string[]; account?: object } = {}) {
  const calls: Array<{ url: string; method: string; body: any; auth: string | undefined }> = [];
  const dom = new JSDOM(read(`public/${file}`), {
    url: `http://localhost/${file}${o.query ?? ""}`,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: pageConsole(),
    beforeParse(window) {
      const w = window as any;
      w.scrollTo = () => {};
      if (o.account) w.UrbanoAuth = o.account; // urbanoAuth.js is not fetched here; this stands in for it
      for (const [k, v] of Object.entries(o.session ?? {})) w.sessionStorage.setItem(k, v);
      for (const [k, v] of Object.entries(o.local ?? {})) w.localStorage.setItem(k, v);
      w.fetch = async (url: string, init: any = {}) => {
        const method = init.method ?? "GET";
        calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers?.authorization });
        const reply = respond(String(url), method);
        return { status: reply.status, json: async () => reply.json };
      };
      for (const script of o.scripts ?? ["sessionSync.js", "pokerParticipant.js"]) w.eval(read(`public/${script}`));
    },
  });
  pokerWindows.push(dom.window);
  await settle();
  const w = dom.window as any;
  const byId = (id: string) => w.document.getElementById(id) as HTMLElement & { value: string; disabled: boolean };
  return { w, byId, calls, posts: () => calls.filter((c) => c.method === "POST"), display: (id: string) => byId(id).style.display };
}

const player = (seatNumber: number, displayName: string) => ({ seatNumber, displayName, isDealer: false, inCurrentHand: false, stack: 1000, committedThisHand: 0, committedThisStreet: 0, folded: false, allIn: false, isCurrentActor: false, revealedHoleCards: null });
const idleTable = (seats: ReturnType<typeof player>[], o: object = {}) => ({ pokerTableId: "t1", roomCode: "ABC234", maxSeats: 5, closedAt: null, startingStack: 1000, smallBlind: 5, bigBlind: 10, seats, currentHandId: null, currentHandOrdinal: null, street: null, board: [], pot: 0, myHoleCards: null, myLegalActions: null, handResult: null, ...o });
const SEAT = { pokerSeatId: "s1", pokerTableId: "t1", seatNumber: 2, displayName: "Maya", participantToken: "tok", stack: 1000 };
const roomAt = (runtimeId: string, runtimeType = "POKER_TABLE"): Reply => ({ status: 200, json: { roomCode: "ABC234", runtimeType, runtimeId } });

describe("participant.html: the seat is chosen before joining", () => {
  function joinServer() {
    const taken = [{ seatNumber: 1, displayName: "Sam" }];
    const joins: Array<() => Reply> = [];
    const respond: Respond = (url, method) => {
      if (url === "/api/rooms/ABC234") return roomAt("t1");
      if (url.endsWith("/ABC234/seats")) return { status: 200, json: { maxSeats: 5, seats: taken } };
      if (method === "POST" && url.endsWith("/ABC234/join")) return joins.shift()!();
      if (url === "/api/gaming/poker/tables/t1") return { status: 200, json: idleTable([player(1, "Sam"), player(2, "Maya")]) };
      return { status: 404, json: { error: "not in this test" } };
    };
    return { taken, joins, respond };
  }
  async function typeAndJoin(page: Awaited<ReturnType<typeof loadWhole>>) {
    page.byId("p-roomCode").value = "abc234";
    page.byId("p-displayName").value = "Maya";
    await page.w.joinSession();
    await settle();
  }
  const tap = async (page: Awaited<ReturnType<typeof loadWhole>>, seat: number) => {
    (page.w.document.querySelector(`#poker-seat-picker button[data-seat="${seat}"]`) as HTMLButtonElement).click();
    await settle();
  };

  it("joins nobody until a free seat is tapped; a seat taken meanwhile redraws the choice", async () => {
    const server = joinServer();
    const page = await loadWhole("participant.html", server.respond, { account: account("Maya") });
    await typeAndJoin(page);
    expect([page.display("join-panel"), page.display("poker-seat-panel"), page.posts().length]).toEqual(["none", "block", 0]);

    server.joins.push(() => {
      server.taken.push({ seatNumber: 0, displayName: "Alex" });
      return { status: 409, json: { error: "That seat is already taken." } };
    });
    await tap(page, 0);
    expect(page.posts()[0].body).toEqual({ displayName: "Maya", seatNumber: 0 });
    expect(page.display("poker-seat-panel")).toBe("block");
    expect(page.display("status-banner")).toBe("none");
    expect(page.byId("poker-seat-picker").querySelector(".msg")!.textContent).toBe("That seat was just taken. Pick another one.");
    expect(page.byId("poker-seat-picker").querySelector('button[data-seat="0"]')).toBeNull();

    server.joins.push(() => ({ status: 201, json: SEAT }));
    await tap(page, 2);
    expect(page.posts()[1].body).toEqual({ displayName: "Maya", seatNumber: 2 });
    expect(page.posts().map((call) => call.auth)).toEqual(["Bearer account-token", "Bearer account-token"]); // every join is the account's
    expect([page.display("poker-seat-panel"), page.display("poker-panels")]).toEqual(["none", "block"]);
    expect(page.byId("poker-seat-picker").innerHTML).toBe("");
    expect(JSON.parse(page.w.sessionStorage.getItem("urbano_poker_seat"))).toEqual(SEAT);
    expect(page.byId("poker-container").querySelector("#poker-chrome .pk-ring")).not.toBeNull();
  });

  it("nobody sits down without the account: a chair is sent once, with it, and a refusal is never sent again", async () => {
    const refused = () => ({ status: 400, json: { error: "That name is not allowed. Choose another.", code: "NAME_NOT_ALLOWED" } });
    // signed in: one join, carrying the account (the server seats it under the account's own name)
    const own = joinServer();
    const signedIn = await loadWhole("participant.html", own.respond, { account: account("Maya") });
    await typeAndJoin(signedIn);
    own.joins.push(() => ({ status: 201, json: SEAT }));
    await tap(signedIn, 0);
    expect(signedIn.posts().map((call) => call.auth)).toEqual(["Bearer account-token"]);
    expect(signedIn.display("poker-panels")).toBe("block");

    // whatever the refusal, it is the answer: nothing is sent a second time
    for (const [refusal, shown] of [[refused, "join-panel"], [() => ({ status: 409, json: { error: "That seat is already taken." } }), "poker-seat-panel"]] as const) {
      const other = joinServer();
      const page = await loadWhole("participant.html", other.respond, { account: account("Maya") });
      await typeAndJoin(page);
      other.joins.push(refusal);
      await tap(page, 0);
      expect([page.posts().length, page.display(shown)]).toEqual([1, "block"]);
    }

    // signed out (or an account that cannot be read): the chair asks for the account and sends nothing at all
    for (const noAccount of [account(null), undefined]) {
      const guest = joinServer();
      const page = await loadWhole("participant.html", guest.respond, noAccount ? { account: noAccount } : {});
      await typeAndJoin(page);
      guest.joins.push(() => ({ status: 201, json: SEAT }));
      await tap(page, 0);
      expect(page.posts()).toHaveLength(0);
      expect(page.display("status-banner")).toBe("block");
      expect(page.byId("status-banner").textContent).toBe("Sign in with your URBANO account to sit at this table.");
      expect(page.w.sessionStorage.getItem("urbano_poker_seat")).toBeNull();
      expect(page.display("poker-seat-panel")).toBe("block"); // the chairs stay, to be tapped again after signing in
    }
  });

  it("«My poker history» opens the profile in a tab of its own, and the player keeps the seat choice they were looking at", async () => {
    const server = joinServer();
    const history: Respond = (url, method) => (url.endsWith("/ABC234/seats") ? { status: 200, json: { maxSeats: 5, seats: server.taken, recordsHistory: true } } : server.respond(url, method));
    const page = await loadWhole("participant.html", history, { account: account("Maya") });
    await typeAndJoin(page);
    const link = page.w.document.querySelector("#poker-seat-picker [data-history-link]") as HTMLButtonElement;
    expect(link.hidden).toBe(false);

    // The browser lets a new tab through only when it is asked for by the tap itself, so the page asks synchronously from the click.
    const asked: unknown[][] = [];
    page.w.open = (...args: unknown[]) => {
      asked.push(args);
      return null;
    };
    link.click();
    expect(asked).toEqual([["/profile.html#poker", "_blank", "noopener"]]);

    // This tab is where it was: still the seat choice, nothing joined, nothing left behind.
    expect([page.display("poker-seat-panel"), page.display("join-panel"), page.posts().length]).toEqual(["block", "none", 0]);
    expect(page.w.document.querySelector("#poker-seat-picker button[data-seat]")).not.toBeNull();
    expect(page.w.location.pathname).toBe("/participant.html");
  });

  it("a refused name goes back to the form with what was typed; Join a different room puts the choice away", async () => {
    const server = joinServer();
    const page = await loadWhole("participant.html", server.respond, { account: account("Maya") });
    await typeAndJoin(page);
    server.joins.push(() => ({ status: 409, json: { error: "This display name is already seated at this table." } }));
    await tap(page, 0);
    expect([page.display("join-panel"), page.display("poker-seat-panel")]).toEqual(["block", "none"]);
    expect([page.byId("p-roomCode").value, page.byId("p-displayName").value]).toEqual(["abc234", "Maya"]);
    expect(page.byId("status-banner").textContent).toBe("That name is already seated at this table — try a different one.");

    await typeAndJoin(page);
    expect(page.display("poker-seat-panel")).toBe("block");
    page.byId("btn-leave-seats").click();
    expect([page.display("join-panel"), page.display("poker-seat-panel")]).toEqual(["block", "none"]);
    expect(page.byId("poker-seat-picker").innerHTML).toBe("");
    expect(page.byId("p-roomCode").value).toBe("");
    expect(page.posts()).toHaveLength(1);
  });

  const held = { urbano_gaming_active_runtime_type: "POKER_TABLE", urbano_poker_seat: JSON.stringify(SEAT) };
  const linkServer = (runtimeId: string, runtimeType?: string): Respond => (url) => {
    if (url === "/api/rooms/XYZ789") return roomAt(runtimeId, runtimeType);
    if (url === "/api/gaming/poker/tables/t1") return { status: 200, json: idleTable([player(2, "Maya")]) };
    return { status: 404, json: { error: "not in this test" } };
  };

  it("a room link to the table already held keeps the seat", async () => {
    const page = await loadWhole("participant.html", linkServer("t1"), { query: "?code=XYZ789", session: held });
    expect([page.display("join-panel"), page.display("poker-panels")]).toEqual(["none", "block"]);
    expect(page.byId("poker-container").querySelector("#poker-chrome")).not.toBeNull();
  });

  it("a room link to another table offers that one, and keeps the old seat stored until the person joins", async () => {
    const page = await loadWhole("participant.html", linkServer("t2"), { query: "?code=XYZ789", session: held });
    expect([page.display("join-panel"), page.display("poker-panels")]).toEqual(["block", "none"]);
    expect(page.byId("p-roomCode").value).toBe("XYZ789");
    expect(page.w.sessionStorage.getItem("urbano_poker_seat")).toBe(held.urbano_poker_seat);
    expect(page.calls.some((c) => c.url === "/api/gaming/poker/tables/t1")).toBe(false);
  });

  it("a room link to a table leaves an earlier session's screen too", async () => {
    const session = { urbano_gaming_active_runtime_type: "SESSION", urbano_gaming_dev_harness_participant: JSON.stringify({ sessionId: "s1", participantId: "p", participantToken: "x", displayName: "Maya" }) };
    const page = await loadWhole("participant.html", linkServer("t2"), { query: "?code=XYZ789", session });
    expect([page.display("join-panel"), page.display("game-panels")]).toEqual(["block", "none"]);
    expect(page.calls.some((c) => /\/api\/sessions\//.test(c.url))).toBe(false);
  });

  it("a room link that cannot be checked leaves the seat as it is", async () => {
    const page = await loadWhole("participant.html", (url) => (url === "/api/gaming/poker/tables/t1" ? { status: 200, json: idleTable([player(2, "Maya")]) } : { status: 500, json: {} }), { query: "?code=XYZ789", session: held });
    expect(page.display("poker-panels")).toBe("block");
    expect(page.byId("poker-container").querySelector("#poker-chrome")).not.toBeNull();
  });
});

describe("poker-table.html: the seat is chosen before joining", () => {
  it("this page has no sign-in: the server's account refusal sends the player back to the form, with the way to the main page", async () => {
    const words = "Sign in with your URBANO Gaming account to sit at this table.";
    const page = await loadWhole("poker-table.html", (url, method) => {
      if (url.endsWith("/ABC234/seats")) return { status: 200, json: { maxSeats: 5, seats: [] } };
      if (method === "POST") return { status: 401, json: { code: "POKER_ACCOUNT_REQUIRED", error: words } };
      return { status: 200, json: idleTable([player(2, "Maya")]) };
    });
    page.byId("join-room-code").value = "abc234";
    page.byId("join-display-name").value = "Maya";
    page.byId("btn-join").click();
    await settle();
    (page.w.document.querySelector('#seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect([page.display("join-card"), page.display("seat-card"), page.display("table-card")]).toEqual(["block", "none", "none"]);
    expect(page.byId("join-msg").textContent).toBe(words);
    const link = page.byId("poker-history-entry");
    expect(link.style.display).toBe("");
    expect(link.querySelector("a")!.getAttribute("href")).toBe("/participant.html");
  });

  it("shows the seats on Join, joins on the tap, and draws the table", async () => {
    const page = await loadWhole("poker-table.html", (url, method) => {
      if (url.endsWith("/ABC234/seats")) return { status: 200, json: { maxSeats: 5, seats: [] } };
      if (method === "POST") return { status: 201, json: SEAT };
      return { status: 200, json: idleTable([player(2, "Maya")]) };
    });
    page.byId("join-room-code").value = "abc234";
    page.byId("join-display-name").value = "Maya";
    page.byId("btn-join").click();
    await settle();
    expect([page.display("join-card"), page.display("seat-card"), page.posts().length]).toEqual(["none", "block", 0]);
    (page.w.document.querySelector('#seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.posts().map((c) => c.body)).toEqual([{ displayName: "Maya", seatNumber: 2 }]);
    expect([page.display("seat-card"), page.display("table-card")]).toEqual(["none", "block"]);
    expect(page.byId("table-card").querySelector("#poker-chrome .pk-ring")).not.toBeNull();
  });
});

/** A stand-in for public/urbanoAuth.js: signed in as `name`, or signed out. */
const account = (name: string | null) => ({
  attachSignInButton() {},
  getState: async () => (name ? { status: "authenticated", displayName: name } : { status: "guest", displayName: null }),
  getAccessToken: async () => (name ? "account-token" : null),
  onIdentityChange: async () => {},
  onIdentityReset: async () => {},
});
const HOST_KEY = (playing: boolean) => ({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h", playing });
const kept = (w: any, name: string) => JSON.parse(w.sessionStorage.getItem(name));

describe("host.html: the creator's way to the table screen", () => {
  const stored = { urbano_gaming_active_host_runtime_type: "POKER_TABLE", urbano_gaming_host_poker: JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h" }) };
  const seats = [player(0, "Maya"), player(3, "Sam")];
  const tableServer = (o: object = {}): Respond => () => ({ status: 200, json: idleTable(seats, o) });
  const firstCells = (rows: NodeListOf<Element>) => Array.from(rows).map((r) => r.children[0].textContent);

  it("offers the table screen while the table is open, and seats read 1 to 5", async () => {
    const open = await loadWhole("host.html", tableServer(), { session: stored, scripts: ["sessionSync.js"] });
    expect(open.display("btn-poker-open")).toBe("block");
    expect(firstCells(open.w.document.querySelectorAll("#pokerSeatsBody tr"))).toEqual(["1", "4"]);
    const closed = await loadWhole("host.html", tableServer({ closedAt: "x" }), { session: { ...stored, urbano_poker_host: JSON.stringify(HOST_KEY(true)) }, scripts: ["sessionSync.js"] });
    expect(closed.display("btn-poker-open")).toBe("none");
    expect(closed.w.sessionStorage.getItem("urbano_poker_host")).toBeNull();
    const alone = await loadWhole("poker-host.html", tableServer(), { local: { urbano_poker_host: JSON.stringify({ pokerTableId: "t1", roomCode: "ABC234", hostToken: "h" }) }, scripts: [] });
    expect(firstCells(alone.w.document.querySelectorAll("#seats-body tr"))).toEqual(["1", "4"]);
  });

  it("keeps this table's key in the tab and goes to the table screen, without cards for a creator who only hosts", () => {
    const start = HOST_HTML.indexOf("function openPokerTable(");
    const source = HOST_HTML.slice(start, HOST_HTML.indexOf("\n}\n", start) + 3);
    for (const [playing, url] of [[true, "/participant.html?code=ABC234"], [false, "/participant.html?code=ABC234&view=host"]] as const) {
      const saved: Record<string, string> = {};
      const visited: string[] = [];
      const context = vm.createContext({
        pokerHostState: HOST_KEY(playing),
        sessionStorage: { setItem: (k: string, v: string) => void (saved[k] = v), getItem: (k: string) => saved[k] ?? null },
        window: { location: { assign: (to: string) => void visited.push(to) } },
        encodeURIComponent,
      });
      vm.runInContext(`${source}\nopenPokerTable();`, context);
      expect(Object.keys(saved)).toEqual(["urbano_poker_host"]);
      expect(JSON.parse(saved.urbano_poker_host)).toEqual(HOST_KEY(playing));
      expect(visited).toEqual([url]);
    }
  });

  it("never undoes a 'playing' already recorded for this table, nor ignores a chair the tab holds for it", () => {
    const start = HOST_HTML.indexOf("function openPokerTable(");
    const source = HOST_HTML.slice(start, HOST_HTML.indexOf("\n}\n", start) + 3);
    const chair = (pokerTableId: string) => JSON.stringify({ ...SEAT, pokerTableId });
    const cases: Array<[Record<string, string>, boolean]> = [
      [{ urbano_poker_host: JSON.stringify(HOST_KEY(true)) }, true],
      [{ urbano_poker_seat: chair("t1") }, true],
      [{ urbano_poker_host_seat: chair("t1") }, true],
      [{ urbano_poker_seat: chair("t9"), urbano_poker_host_seat: chair("t9") }, false],
      [{ urbano_poker_host: JSON.stringify({ ...HOST_KEY(true), pokerTableId: "t9" }) }, false],
      [{ urbano_poker_host: "{", urbano_poker_seat: "{" }, false],
    ];
    for (const [held, playing] of cases) {
      const saved: Record<string, string> = { ...held };
      const visited: string[] = [];
      const context = vm.createContext({
        pokerHostState: HOST_KEY(false),
        sessionStorage: { setItem: (k: string, v: string) => void (saved[k] = v), getItem: (k: string) => saved[k] ?? null },
        window: { location: { assign: (to: string) => void visited.push(to) } },
        encodeURIComponent,
      });
      vm.runInContext(`${source}\nopenPokerTable();`, context);
      expect(JSON.parse(saved.urbano_poker_host), JSON.stringify(held)).toEqual(HOST_KEY(playing));
      expect(visited).toEqual([playing ? "/participant.html?code=ABC234" : "/participant.html?code=ABC234&view=host"]);
    }
  });

  it("asks whether the creator plays, yes unless unchecked, and creating goes straight to the table", async () => {
    const respond: Respond = (_url, method) => (method === "POST" ? { status: 201, json: { pokerTableId: "t1", roomCode: "ABC234", hostToken: "h" } } : { status: 200, json: idleTable([]) });
    for (const playing of [true, false]) {
      const page = await loadWhole("host.html", respond, { query: "?experience=poker", scripts: ["sessionSync.js"] });
      const box = page.byId("cfg-poker-playing") as unknown as HTMLInputElement;
      expect(box.checked).toBe(true);
      box.checked = playing;
      await page.w.createSelectedGame();
      expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(playing));
      expect(page.posts()[0].body).toEqual({ startingStack: 1000, smallBlind: 5, bigBlind: 10 });
    }
  });

  const rooms = [
    { kind: "SESSION", id: "s9", roomCode: "QQQ222", experience: "trivia" },
    { kind: "POKER_TABLE", id: "t1", roomCode: "<img src=x>", experience: "poker" },
  ];
  const onPoker = (respond: Respond, name: string | null = "Maya") => loadWhole("host.html", respond, { query: "?experience=poker", scripts: ["sessionSync.js"], account: account(name) });
  const openMine = async (page: Awaited<ReturnType<typeof loadWhole>>) => {
    (page.w.document.querySelector("#poker-my-tables-list button") as HTMLButtonElement).click();
    await settle();
  };

  it("lists the signed-in account's open Poker tables and takes one over, chair included", async () => {
    for (const seat of [SEAT, null]) {
      const page = await onPoker((url, method) => {
        if (url === "/api/gaming/my-rooms") return { status: 200, json: { available: true, rooms } };
        if (method === "POST" && url === "/api/gaming/poker/tables/t1/resume") return { status: 200, json: { pokerTableId: "t1", roomCode: "ABC234", hostToken: "h", seat } };
        return { status: 200, json: idleTable([]) };
      });
      const list = page.byId("poker-my-tables-list");
      expect(page.byId("poker-my-tables").hidden).toBe(false);
      expect(Array.from(list.querySelectorAll("span")).map((e) => e.textContent)).toEqual(["Room <img src=x>"]);
      expect(list.querySelector("img")).toBeNull();
      expect(page.calls.find((c) => c.url === "/api/gaming/my-rooms")!.auth).toBe("Bearer account-token");

      await openMine(page);
      expect(page.posts().map((c) => [c.url, c.auth])).toEqual([["/api/gaming/poker/tables/t1/resume", "Bearer account-token"]]);
      expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(seat !== null));
      expect(kept(page.w, "urbano_poker_seat")).toEqual(seat);
      expect(page.byId("output").textContent).not.toContain("tok");
    }
  });

  it("shows no list signed out, or with no open table", async () => {
    const out = await onPoker(() => ({ status: 200, json: { available: true, rooms } }), null);
    expect(out.byId("poker-my-tables").hidden).toBe(true);
    expect(out.calls.some((c) => c.url === "/api/gaming/my-rooms")).toBe(false);
    const none = await onPoker(() => ({ status: 200, json: { available: true, rooms: [rooms[0]] } }));
    expect(none.byId("poker-my-tables").hidden).toBe(true);
  });

  it("says when a listed table is gone, and lists what is left", async () => {
    let open = [rooms[1]];
    const page = await onPoker((_url, method) => {
      if (method !== "POST") return { status: 200, json: { available: true, rooms: open } };
      open = [];
      return { status: 404, json: { error: "You have no open table with that id." } };
    });
    await openMine(page);
    expect(page.byId("status-banner").textContent).toBe("You have no open table with that id.");
    expect(page.byId("poker-my-tables").hidden).toBe(true);
    expect(page.w.sessionStorage.getItem("urbano_poker_host")).toBeNull();
  });

  it("changes the role wording for Poker only", async () => {
    const page = await loadWhole("host.html", () => ({ status: 404, json: {} }), { query: "?experience=poker", scripts: ["sessionSync.js"] });
    const role = () => [page.w.document.querySelector(".identity-role-badge").getAttribute("aria-label"), page.w.document.querySelector(".subtitle").textContent];
    expect(role()).toEqual(["Host — runs the table and can play at it", "Runs the table and can play at it."]);
    page.w.selectGame("trivia");
    expect(role()).toEqual(["Host — drives the session forward, does not participate", "Drives the session forward; does not participate."]);
  });
});

describe("participant.html: the creator uses the same table screen", () => {
  const key = (playing: boolean) => ({ urbano_poker_host: JSON.stringify(HOST_KEY(playing)) });
  const server = (o: object = {}): Respond => (url, method) => {
    if (url === "/api/rooms/ABC234") return roomAt("t1");
    if (url.endsWith("/ABC234/seats")) return { status: 200, json: { maxSeats: 5, seats: [] } };
    if (method === "POST" && url.endsWith("/ABC234/join")) return { status: 201, json: SEAT };
    if (url === "/api/gaming/poker/tables/t1") return { status: 200, json: idleTable([player(2, "Maya"), player(3, "Sam")], o) };
    return { status: 404, json: { error: "not in this test" } };
  };
  const container = (page: Awaited<ReturnType<typeof loadWhole>>) => page.byId("poker-container");

  it("view=host shows the table with the host key, the room code large and the creator's buttons", async () => {
    for (const playing of [false, true]) {
      const page = await loadWhole("participant.html", server(), { query: "?code=ABC234&view=host", session: key(playing) });
      expect([page.display("join-panel"), page.display("poker-panels")]).toEqual(["none", "block"]);
      expect(page.calls.find((c) => c.url === "/api/gaming/poker/tables/t1")!.auth).toBe("Bearer h");
      expect(container(page).querySelector("#poker-room-code .pk-code-value")!.textContent).toBe("ABC234");
      expect(container(page).querySelector("#poker-host-controls")).not.toBeNull();
      expect(container(page).querySelector(".hole-cards")).toBeNull();
      expect(page.w.location.search).toBe("");
      expect(page.w.sessionStorage.getItem("urbano_gaming_active_runtime_type")).toBe("POKER_HOST");
      expect(page.posts()).toHaveLength(0);
    }
  });

  it("a reload stays on the creator's screen, and without the key goes back to the form", async () => {
    const hosting = { urbano_gaming_active_runtime_type: "POKER_HOST" };
    const page = await loadWhole("participant.html", server(), { session: { ...hosting, ...key(false) } });
    expect(page.display("poker-panels")).toBe("block");
    expect(container(page).querySelector("#poker-room-code")).not.toBeNull();
    const lost = await loadWhole("participant.html", server(), { session: hosting });
    expect([lost.display("join-panel"), lost.display("poker-panels")]).toEqual(["block", "none"]);
  });

  it("ignores view=host in a tab without that room's key", async () => {
    const other = { urbano_poker_host: JSON.stringify({ pokerTableId: "t9", roomCode: "XYZ789", hostToken: "other", playing: false }) };
    for (const session of [{}, other] as Record<string, string>[]) {
      const page = await loadWhole("participant.html", server(), { query: "?code=ABC234&view=host", session });
      expect([page.display("join-panel"), page.display("poker-panels")]).toEqual(["", "none"]); // the form as the page opens
      expect(page.byId("p-roomCode").value).toBe("ABC234");
      expect(page.calls.some((c) => c.url.startsWith("/api/gaming/poker/"))).toBe(false);
    }
  });

  it("a playing creator goes straight to the chairs and joins with the table's key", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234", session: key(true), account: account("Maya") });
    expect([page.display("join-panel"), page.display("poker-seat-panel"), page.posts().length]).toEqual(["none", "block", 0]);
    (page.w.document.querySelector('#poker-seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.posts()[0].body).toEqual({ displayName: "Maya", seatNumber: 2, hostToken: "h" });
    expect(page.display("poker-panels")).toBe("block");
    expect(container(page).querySelector("#poker-host-controls")).not.toBeNull();
    expect(container(page).querySelector("#poker-room-code .pk-code-value")!.textContent).toBe("ABC234");
    expect(kept(page.w, "urbano_poker_host_seat")).toEqual(SEAT);
  });

  it("the creator's room link with an account goes straight to the chairs, and the join carries the key and the account", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234", session: key(true), account: account("Maya") });
    expect([page.display("join-panel"), page.display("poker-seat-panel"), page.posts().length]).toEqual(["none", "block", 0]);
    (page.w.document.querySelector('#poker-seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.posts()[0].body).toEqual({ displayName: "Maya", seatNumber: 2, hostToken: "h" });
    expect(page.posts()[0].auth).toBe("Bearer account-token");
  });

  it("the creator's room link without an account waits on the form with the code filled in", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234", session: key(true), account: account(null) });
    expect([page.display("join-panel"), page.byId("p-roomCode").value, page.posts().length]).toEqual(["block", "ABC234", 0]);
  });

  it("the creator without an account is asked for one before taking a chair, and the key is not sent anywhere", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234", session: key(true), account: account(null) });
    page.byId("p-displayName").value = "Maya";
    await page.w.joinSession();
    await settle();
    (page.w.document.querySelector('#poker-seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(page.byId("status-banner").textContent).toBe("Sign in with your URBANO account to sit at this table.");
    expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(true)); // the key stays for when they come back signed in
  });

  it("leaving the room keeps the creator's way back: the code alone returns them to their chair", async () => {
    const page = await loadWhole("participant.html", server(), { session: { ...key(true), urbano_gaming_active_runtime_type: "POKER_TABLE", urbano_poker_seat: JSON.stringify(SEAT) } });
    page.w.clearRuntimeState();
    expect(page.w.sessionStorage.getItem("urbano_poker_seat")).toBeNull();
    expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(true));
    page.byId("p-roomCode").value = "abc234";
    await page.w.joinSession();
    await settle();
    expect(page.display("poker-panels")).toBe("block");
    expect(kept(page.w, "urbano_poker_seat")).toEqual(SEAT);
    expect(page.posts()).toHaveLength(0);
  });

  const sitButton = "btn-sit-at-table";

  it("offers a chair from the screen with nobody's cards, and a creator who takes one plays from then on", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234&view=host", session: key(false), account: account("Maya") });
    expect(page.display(sitButton)).toBe("");
    page.byId(sitButton).click();
    await settle();
    expect([page.display("poker-panels"), page.display("poker-seat-panel"), page.posts().length]).toEqual(["none", "block", 0]);
    expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(false)); // nothing is recorded before there is a chair
    (page.w.document.querySelector('#poker-seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.posts()[0].body).toEqual({ displayName: "Maya", seatNumber: 2, hostToken: "h" });
    expect([page.display("poker-panels"), page.display(sitButton)]).toEqual(["block", "none"]);
    expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(true));
    expect(kept(page.w, "urbano_poker_host_seat")).toEqual(SEAT);
  });

  it("without an account name, the chair is reached through the form; leaving the chairs keeps them hosting only", async () => {
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234&view=host", session: key(false) });
    page.byId(sitButton).click();
    await settle();
    expect([page.display("join-panel"), page.byId("p-roomCode").value]).toEqual(["block", "ABC234"]);
    page.byId("p-displayName").value = "Maya";
    await page.w.joinSession();
    await settle();
    expect(page.display("poker-seat-panel")).toBe("block");
    page.byId("btn-leave-seats").click();
    page.byId("p-roomCode").value = "abc234";
    await page.w.joinSession();
    await settle();
    expect([page.display("poker-panels"), page.display(sitButton)]).toEqual(["block", ""]);
    expect(container(page).querySelector("#poker-room-code")).not.toBeNull();
    expect(page.posts()).toHaveLength(0);
  });

  it("goes back to the chair this tab already has, and offers none once the table has ended", async () => {
    const session = { ...key(false), urbano_poker_seat: JSON.stringify(SEAT) };
    const page = await loadWhole("participant.html", server(), { query: "?code=ABC234&view=host", session });
    page.byId(sitButton).click();
    await settle();
    expect([page.display("poker-panels"), page.display(sitButton), page.posts().length]).toEqual(["block", "none", 0]);
    expect(container(page).querySelector(".hole-cards, .pk-spot.is-me")).not.toBeNull(); // their chair, not the screen with nobody's cards
    const ended = await loadWhole("participant.html", server({ closedAt: "x" }), { query: "?code=ABC234&view=host", session: key(false) });
    expect(ended.display(sitButton)).toBe("none");
  });

  const toTableSeats = "btn-back-to-table-seats";
  const toTableForm = "btn-back-to-table-form";
  const fullTable: Respond = (url, method) =>
    url.endsWith("/ABC234/seats") ? { status: 200, json: { maxSeats: 5, seats: [0, 1, 2, 3, 4].map((n) => ({ seatNumber: n, displayName: `P${n}` })) } } : server()(url, method);
  const storedIn = (w: any): Record<string, string> => Object.fromEntries(Array.from({ length: w.sessionStorage.length }, (_, i) => w.sessionStorage.key(i) as string).map((k) => [k, w.sessionStorage.getItem(k)]));
  async function expectAtOwnScreen(page: Awaited<ReturnType<typeof loadWhole>>) {
    await settle();
    expect([page.display("join-panel"), page.display("poker-seat-panel"), page.display("poker-panels")]).toEqual(["none", "none", "block"]);
    expect(container(page).querySelector("#poker-room-code .pk-code-value")!.textContent).toBe("ABC234");
    expect(container(page).querySelector(".hole-cards")).toBeNull();
    expect(kept(page.w, "urbano_poker_host")).toEqual(HOST_KEY(true));
    const again = await loadWhole("participant.html", fullTable, { session: storedIn(page.w) });
    expect([again.display("join-panel"), again.display("poker-panels")]).toEqual(["none", "block"]);
    expect(container(again).querySelector("#poker-room-code")).not.toBeNull();
  }

  it("a playing creator who finds every chair taken gets back to the table, and a reload stays there", async () => {
    const page = await loadWhole("participant.html", fullTable, { query: "?code=ABC234", session: key(true), account: account("Maya") });
    expect([page.display("poker-seat-panel"), page.display(toTableSeats)]).toEqual(["block", ""]);
    // a reload on the chairs comes back to the chairs, not to a blank form
    const reloaded = await loadWhole("participant.html", fullTable, { session: storedIn(page.w), account: account("Maya") });
    expect([reloaded.display("poker-seat-panel"), reloaded.display(toTableSeats)]).toEqual(["block", ""]);
    page.byId(toTableSeats).click();
    await expectAtOwnScreen(page);
    expect(page.posts()).toHaveLength(0);
  });

  it("the join form that stands in for the chairs offers the same way back", async () => {
    const page = await loadWhole("participant.html", fullTable, { query: "?code=ABC234", session: key(true) });
    expect([page.display("join-panel"), page.display(toTableForm), page.byId("p-roomCode").value]).toEqual(["block", "", "ABC234"]);
    page.byId(toTableForm).click();
    await expectAtOwnScreen(page);
  });

  it("chairs reached by typing the room code again are kept by a reload too", async () => {
    const page = await loadWhole("participant.html", fullTable, { session: key(true) });
    expect(page.display(toTableForm)).toBe("none");
    page.byId("p-roomCode").value = "abc234";
    page.byId("p-displayName").value = "Maya";
    await page.w.joinSession();
    await settle();
    expect([page.display("poker-seat-panel"), page.display(toTableSeats)]).toEqual(["block", ""]);
    expect(page.w.sessionStorage.getItem("urbano_gaming_active_runtime_type")).toBe("POKER_SEAT_CHOICE");
    page.byId("btn-leave-seats").click();
    expect(page.display(toTableForm)).toBe("none"); // they chose to leave
  });

  it("a guest is offered no way back to a table that is not theirs", async () => {
    const page = await loadWhole("participant.html", fullTable);
    page.byId("p-roomCode").value = "abc234";
    page.byId("p-displayName").value = "Maya";
    await page.w.joinSession();
    await settle();
    expect([page.display("poker-seat-panel"), page.display(toTableSeats), page.display(toTableForm)]).toEqual(["block", "none", "none"]);
    expect(page.byId("poker-seat-picker").querySelector(".pk-code-value")).toBeNull();
    expect(page.w.sessionStorage.getItem("urbano_gaming_active_runtime_type")).toBeNull();
  });

  it.each<[string, string]>([
    ["This display name is already seated at this table.", ""],
    ["This poker table already has the maximum number of seats filled.", "none"],
  ])("after a refusal (%s) the pointer to Host shows only for a taken name", async (error, shown) => {
    const refusing: Respond = (url, method) => (method === "POST" ? { status: 409, json: { error } } : server()(url, method));
    const page = await loadWhole("participant.html", refusing, { account: account("Sam") });
    expect(page.display("poker-own-table")).toBe("none");
    page.byId("p-roomCode").value = "abc234";
    page.byId("p-displayName").value = "Sam";
    await page.w.joinSession();
    await settle();
    (page.w.document.querySelector('#poker-seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect(page.display("poker-own-table")).toBe(shown);
    const link = page.byId("poker-own-table").querySelector("a")!;
    expect([link.getAttribute("href"), link.textContent]).toEqual(["/host.html?experience=poker", "Is this your table? Open it from Host"]);
    page.w.renderNotice(null);
    expect(page.display("poker-own-table")).toBe("none");
  });

  it("the standalone page points to Host after a taken name too", async () => {
    const refusing: Respond = (url, method) => (method === "POST" ? { status: 409, json: { error: "This display name is already seated at this table." } } : server()(url, method));
    const page = await loadWhole("poker-table.html", refusing);
    page.byId("join-room-code").value = "abc234";
    page.byId("join-display-name").value = "Sam";
    page.byId("btn-join").click();
    await settle();
    (page.w.document.querySelector('#seat-picker button[data-seat="2"]') as HTMLButtonElement).click();
    await settle();
    expect([page.display("join-card"), page.display("poker-own-table")]).toEqual(["block", ""]);
    expect(page.byId("poker-own-table").querySelector("a")!.getAttribute("href")).toBe("/host.html?experience=poker");
  });

  it("drops the creator's key once the table has ended", async () => {
    const session = { ...key(true), urbano_gaming_active_runtime_type: "POKER_TABLE", urbano_poker_seat: JSON.stringify(SEAT) };
    const page = await loadWhole("participant.html", server({ closedAt: "x" }), { session });
    expect(container(page).querySelector(".pk-turn.is-closed")).not.toBeNull();
    expect(page.w.sessionStorage.getItem("urbano_poker_host")).toBeNull();
    expect(page.w.sessionStorage.getItem("urbano_poker_host_seat")).toBeNull();
  });
});
