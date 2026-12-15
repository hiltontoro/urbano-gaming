import ts from "typescript";

/**
 * Finds the words a person reads in the script of a Competitions page: string literals, template literals and "+" chains that look like prose and sit where text goes
 * (not a selector, a URL, a comparison, a property name, a class list or a request header). Each is reported as one template with {0}, {1}… for its values, which is
 * the key of its Spanish translation in /competitionsI18n.es.js. The completeness test uses this to require that every such text goes through say() and has a translation.
 */

export interface UiText {
  /** The English template, with {n} for the n-th value. */
  template: string;
  start: number;
  end: number;
  /** The value expressions, in placeholder order. */
  values: ts.Expression[];
  /** True when it is already the first argument of say(). */
  wrapped: boolean;
}

export interface Excluded { template: string; reason: string; start: number }

const TECHNICAL_CALLS = new Set([
  "getElementById", "createElement", "createElementNS", "querySelector", "querySelectorAll", "addEventListener", "removeEventListener", "getAttribute", "removeAttribute", "hasAttribute",
  "authedFetch", "fetch", "request", "scheduleFetch", "amendFetch", "planningRequest", "encodeURIComponent", "includes", "startsWith", "endsWith", "indexOf", "matches", "closest",
  "split", "replace", "test", "match", "getItem", "setItem", "removeItem", "replaceState", "pushState", "eval",
]);
const TEXT_ATTRIBUTES = new Set(["aria-label", "placeholder", "title", "alt", "aria-description"]);
const TECHNICAL_PROPERTIES = new Set([
  "method", "cache", "headers", "credentials", "mode", "type", "className", "class", "id", "role", "href", "src", "authorization", "content-type", "timeZone", "timeZoneName",
  "year", "month", "day", "hour", "minute", "second", "weekday", "hourCycle", "behavior", "block", "inline", "rel", "target", "autocomplete", "inputmode", "key", "field",
  "dateAction", "decision", "action", "status", "state", "kind", "activityKey",
]);
const TECHNICAL_TARGETS = /\.(className|id|type|href|src|htmlFor|authorization|autocomplete|inputMode|pattern|rel|target|method|step|min|max|display|visibility|cssText)$|\.(style|dataset)(\.|\[)/;

function looksLikeProse(template: string): boolean {
  const literal = template.replace(/\{\d+\}/g, " ");
  if (!/[A-Za-z]{2,}/.test(literal)) return false;
  const t = template.replace(/\{\d+\}/g, "{}").replace(/\s+/g, " ").trim();
  if (/^(\/|#|\.|<|https?:|[a-z-]+\/[a-z-]+$)/.test(t)) return false;
  if (/^[a-z][A-Za-z0-9_-]*$/.test(t)) return false;
  if (/^[A-Z0-9_]+$/.test(t)) return false;
  if (/^[a-z0-9{}-]+( [a-z0-9{}-]+)*$/.test(t) && t.split(" ").some((word) => /^[a-z]+(-[a-z0-9{}]+)+$/.test(word))) return false; // a CSS class list
  if (/\{[^{}]*:[^{}]*\}/.test(t)) return false; // CSS rules
  if (/^[a-z-]+( [a-z-]+)*$/.test(t) && !/\b(the|a|to|of|and|is|no|not|you|your|vs|for|with)\b/.test(t)) return false;
  return /\s/.test(t) || /\s/.test(template) || /^[A-Z][a-z]+(-[a-z]+)*[.!?…:]?(\{\})?$/.test(t);
}

const isPlus = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
const isTextLiteral = (n: ts.Node) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
const unparen = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) ? unparen(n.expression) : n);

/** The pieces of a "+" chain or template: literal strings and value expressions, in order. */
function pieces(node: ts.Expression, out: Array<string | ts.Expression>): void {
  const n = unparen(node);
  if (isPlus(n) && hasLiteral(n)) { pieces(n.left, out); pieces(n.right, out); return; }
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) { out.push(n.text); return; }
  if (ts.isTemplateExpression(n)) {
    out.push(n.head.text);
    for (const span of n.templateSpans) { out.push(span.expression); out.push(span.literal.text); }
    return;
  }
  out.push(node);
}
function hasLiteral(node: ts.Expression): boolean {
  const n = unparen(node);
  if (isPlus(n)) return hasLiteral(n.left) || hasLiteral(n.right);
  return isTextLiteral(n);
}

function calleeName(call: ts.CallExpression): string {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : "";
}

/** null when the text sits where a person reads it; otherwise why it does not. */
function technicalReason(top: ts.Expression, src: ts.SourceFile): string | null {
  let node: ts.Node = top;
  let parent: ts.Node = node.parent;
  // Look through wrappers that only choose or group: the position of the whole choice is what matters.
  while (
    ts.isParenthesizedExpression(parent) ||
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    (ts.isBinaryExpression(parent) && (parent.operatorToken.kind === ts.SyntaxKind.BarBarToken || parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken))
  ) {
    node = parent;
    parent = node.parent;
  }
  if (ts.isExpressionStatement(parent)) return "statement";
  if (ts.isCaseClause(parent)) return "case";
  if (ts.isElementAccessExpression(parent)) return "index";
  if (ts.isNewExpression(parent)) return "constructor";
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) return "comparison";
    if (op === ts.SyntaxKind.EqualsToken && parent.right === node && TECHNICAL_TARGETS.test(parent.left.getText(src))) return "technical assignment";
  }
  if (ts.isPropertyAssignment(parent)) {
    if (parent.name === node) return "property name";
    const name = parent.name.getText(src).replace(/^["']|["']$/g, "");
    if (TECHNICAL_PROPERTIES.has(name)) return "property " + name;
  }
  if (ts.isCallExpression(parent)) {
    if (parent.expression === node) return "callee";
    const name = calleeName(parent);
    if (/\.classList\./.test(parent.expression.getText(src))) return "class list";
    if (name === "setAttribute") {
      const attribute = parent.arguments[0];
      return parent.arguments[1] === node && attribute && ts.isStringLiteral(attribute) && TEXT_ATTRIBUTES.has(attribute.text) ? null : "attribute";
    }
    if (TECHNICAL_CALLS.has(name)) return "call " + name;
  }
  return null;
}

export function scanUiText(code: string): { texts: UiText[]; excluded: Excluded[] } {
  const src = ts.createSourceFile("page.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const texts: UiText[] = [];
  const excluded: Excluded[] = [];
  const visit = (node: ts.Node): void => {
    // Already translated: say("…", values). The template is the key; its values are still scanned.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "say" && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
      const [first, ...rest] = node.arguments;
      texts.push({ template: (first as ts.StringLiteralLike).text, start: node.getStart(src), end: node.getEnd(), values: rest.slice(), wrapped: true });
      rest.forEach(visit);
      return;
    }
    const expression = node as ts.Expression;
    if ((isTextLiteral(node) || (isPlus(node) && hasLiteral(expression))) && !(isPlus(node.parent) && hasLiteral(node.parent as ts.Expression))) {
      // The top of its chain (a parenthesised part of a chain is handled by the chain).
      if (!(ts.isParenthesizedExpression(node.parent) && isPlus(node.parent.parent) && isPlus(node))) {
        const parts: Array<string | ts.Expression> = [];
        pieces(expression, parts);
        const values = parts.filter((part): part is ts.Expression => typeof part !== "string");
        let index = 0;
        const template = parts.map((part) => (typeof part === "string" ? part : `{${index++}}`)).join("");
        const isMarkup = /^\s*</.test(template);
        if (!isMarkup && looksLikeProse(template)) {
          const reason = technicalReason(expression, src);
          if (reason === null) texts.push({ template, start: expression.getStart(src), end: expression.getEnd(), values, wrapped: false });
          else excluded.push({ template, reason, start: expression.getStart(src) });
        } else if (!isMarkup && /[A-Za-z]{2,}/.test(template) && technicalReason(expression, src) === null) {
          excluded.push({ template, reason: "not prose", start: expression.getStart(src) });
        }
        if (isMarkup) return; // markup shells are translated on the DOM they build
        values.forEach(visit);
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return { texts, excluded };
}
