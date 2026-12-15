import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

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
  "btn-poker-start-hand", "btn-poker-end-table", "btn-change-game-poker", "btn-poker-new-table", "duelCard", "duelSetupState", "duelActiveState", "duelLastResult",
  "duelMultipleChoiceFields", "duelMathDuelFields", "duelPulseFields", "syncDebugPanel", "devInfoCard", "debugOutputDetails",
];
const PARTICIPANT_TOGGLED_IDS = [
  "status-banner", "join-panel", "game-panels", "poker-panels", "state-card", "promptCard", "quizCard", "quizCompleteCard", "duelCard",
  "submitCard", "optionsCard", "votingCard", "progressCard", "resultsCard", "votingResultsCard", "standingsCard", "continuationCard",
  "joinNextSection", "winnerBanner", "quizCompleteWinner", "questionProgressLabel", "stepper", "quizNextButton", "quizWaitingMessage",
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
