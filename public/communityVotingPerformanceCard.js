/*
 * The CARD of a performance — a karaoke night, a talent show. A typographic image: the public name and, if the person wants, the song or the act, drawn here
 * in the station's browser and sent through the SAME capture, consent, approval and erasure path as a photograph (a card is the contest's "image" for a person
 * who sings instead of posing). Nothing is uploaded from this module: it returns the two JPEG renditions and the page sends them.
 *
 * Pure on purpose: the canvas factory and the text measurer are injected, so every rule below (what a name and a title may be, how text wraps and shrinks,
 * that nothing leaves the card, that both renditions stay under the server's limits) is provable without a browser.
 *
 * Known limits, stated so nobody has to discover them: the name and the song are PIXELS, so a screen reader hears only what the page says around the image,
 * the song cannot be searched, and the card is not erased differently from a photograph (the image is erased with the retention plan; the public name, which
 * the platform keeps with the result, is not).
 */
const CommunityVotingPerformanceCard = (() => {
  "use strict";

  const WIDTH = 1200;
  const HEIGHT = 1600; // 3:4, portrait, like a phone held upright
  const THUMB_WIDTH = 360;
  const THUMB_HEIGHT = 480; // 360 x 480: the same long side (480) the photograph thumbnail has
  const NAME_MIN = 2;
  const NAME_MAX = 40; // the server's rule for a public name
  const TITLE_MAX = 60;
  /** What this module asks of its encoder. The server accepts up to 1 500 000 B (full) and 150 000 B (thumbnail); the page asks for less, like it does for a photograph. */
  const BYTE_LIMITS = Object.freeze({ full: 1400000, thumb: 140000 });
  const FONT_STACK = "Montserrat, Arial, sans-serif"; // the page loads Montserrat; Arial is what a device without it draws
  /**
   * The two faces the card draws with (800: the brand and the name; 600: the song). A browser loads a web font only when something asks for it, and canvas text that
   * names a font not loaded yet is drawn in Arial — so the page asks for these, with the card's own text, before it draws (document.fonts.load(face, text)).
   */
  const FONT_FACES = Object.freeze(["800 64px Montserrat", "600 40px Montserrat"]);
  const PALETTE = Object.freeze({ bg: "#0a0a0a", ink: "#f5f1e8", highlight: "#b57cff", frame: "#7c3aed", glow: "rgba(124,58,237,0.55)", glowEdge: "rgba(124,58,237,0)" });
  const NAME_SIZES = Object.freeze([150, 132, 116, 102, 90, 80, 72, 64]);
  const TITLE_SIZES = Object.freeze([72, 64, 58, 52, 46, 42, 38]);
  const MAX_LINES = 3;
  const TEXT_WIDTH = 960; // inside the frame, with margins on both sides
  const BLOCK_CENTRE = 880;
  const TOP_LIMIT = 330; // below the brand band
  const BOTTOM_LIMIT = 1450; // above the frame
  const QUALITIES = Object.freeze([0.92, 0.85, 0.75, 0.65, 0.55, 0.45]);

  const chars = (s) => Array.from(s);
  // eslint-disable-next-line no-control-regex
  const hasControl = (s) => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s);

  /**
   * What the station accepts for a card. The name follows the server's rule for a public name (trimmed, 2 to 40 characters, no control characters); the title
   * is optional (up to 60 characters, no control characters). The answer carries the exact strings that will be drawn and, per field, the sentence to show.
   */
  function validate(input) {
    const rawName = input && typeof input.name === "string" ? input.name : "";
    const rawTitle = input && typeof input.title === "string" ? input.title : "";
    const name = rawName.trim();
    const title = rawTitle.trim();
    const errors = {};
    const nameLength = chars(name).length; // characters, as the database counts them: one emoji is ONE, though the string says two
    if (nameLength < NAME_MIN || nameLength > NAME_MAX || hasControl(name)) errors.name = "El nombre tiene de 2 a 40 letras.";
    if (chars(title).length > TITLE_MAX || hasControl(title)) errors.title = "La canción o el número puede tener hasta 60 letras.";
    return { ok: Object.keys(errors).length === 0, name, title, errors };
  }

  /** Splits one word that is wider than a line into pieces that each fit (by character, never in the middle of a character). */
  function breakWord(word, px, weight, maxWidth, measure) {
    const pieces = [];
    let piece = "";
    for (const ch of chars(word)) {
      if (piece && measure(piece + ch, px, weight) > maxWidth) {
        pieces.push(piece);
        piece = ch;
      } else piece += ch;
    }
    if (piece) pieces.push(piece);
    return pieces;
  }

  /** The lines a text takes at one font size: words stay whole unless one alone is wider than the card. */
  function wrap(text, px, weight, maxWidth, measure) {
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate, px, weight) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) {
        lines.push(line);
        line = "";
      }
      if (measure(word, px, weight) <= maxWidth) {
        line = word;
        continue;
      }
      const pieces = breakWord(word, px, weight, maxWidth, measure);
      for (let i = 0; i < pieces.length - 1; i += 1) lines.push(pieces[i]);
      line = pieces.length ? pieces[pieces.length - 1] : "";
    }
    if (line) lines.push(line);
    return lines;
  }

  /** The largest font size at which the text fits in `maxLines`; if none does, the smallest one with the last line cut short by an ellipsis that fits. */
  function fit(text, sizes, weight, maxWidth, maxLines, measure) {
    for (const px of sizes) {
      const lines = wrap(text, px, weight, maxWidth, measure);
      if (lines.length <= maxLines) return { fontPx: px, lines, truncated: false };
    }
    const px = sizes[sizes.length - 1];
    const lines = wrap(text, px, weight, maxWidth, measure).slice(0, maxLines);
    let last = chars(lines[maxLines - 1] || "");
    while (last.length && measure(`${last.join("")}…`, px, weight) > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.join("")}…`;
    return { fontPx: px, lines, truncated: true };
  }

  /**
   * Where everything goes, in the card's own 1200 x 1600 units. `measure(text, fontPx, weight)` is the width the text would have; nothing else about the
   * device matters. The text block (the name, a rule, the song) is centred between the brand band and the frame and never leaves them.
   */
  function cardLayout(input) {
    const v = validate(input);
    if (!v.ok) throw Object.assign(new Error("CARD_INVALID"), { errors: v.errors });
    const measure = input.measure;
    const name = fit(v.name, NAME_SIZES, 800, TEXT_WIDTH, MAX_LINES, measure);
    const title = v.title ? fit(v.title, TITLE_SIZES, 600, TEXT_WIDTH, MAX_LINES, measure) : null;
    const nameLine = Math.round(name.fontPx * 1.2);
    const titleLine = title ? Math.round(title.fontPx * 1.28) : 0;
    const nameHeight = name.lines.length * nameLine;
    const titleHeight = title ? title.lines.length * titleLine : 0;
    const gap = title ? 110 : 0; // the rule sits in the middle of it
    const total = nameHeight + gap + titleHeight;
    const top = Math.max(TOP_LIMIT, Math.min(BLOCK_CENTRE - total / 2, BOTTOM_LIMIT - total));
    return {
      width: WIDTH,
      height: HEIGHT,
      brand: { text: "URBANO GAMING", y: 190, fontPx: 46, weight: 800 },
      name: { lines: name.lines, fontPx: name.fontPx, weight: 800, lineHeight: nameLine, top, truncated: name.truncated },
      rule: title ? { y: top + nameHeight + gap / 2, width: 180, height: 8 } : null,
      title: title ? { lines: title.lines, fontPx: title.fontPx, weight: 600, lineHeight: titleLine, top: top + nameHeight + gap, truncated: title.truncated } : null,
      bottom: top + total,
    };
  }

  function roundedRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function lines(ctx, block, color) {
    ctx.font = `${block.weight} ${block.fontPx}px ${FONT_STACK}`;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    block.lines.forEach((line, i) => ctx.fillText(line, WIDTH / 2, block.top + (i + 0.5) * block.lineHeight));
  }

  /** Draws the card. `scale` is 1 for the full rendition and THUMB_WIDTH / WIDTH for the thumbnail: the same composition, smaller. */
  function drawCard(ctx, layout, scale) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const glow = ctx.createRadialGradient(WIDTH / 2, 0, 0, WIDTH / 2, 0, 980);
    glow.addColorStop(0, PALETTE.glow);
    glow.addColorStop(1, PALETTE.glowEdge);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.lineWidth = 6;
    ctx.strokeStyle = PALETTE.frame;
    roundedRect(ctx, 40, 40, WIDTH - 80, HEIGHT - 80, 40);
    ctx.stroke();
    ctx.font = `${layout.brand.weight} ${layout.brand.fontPx}px ${FONT_STACK}`;
    ctx.fillStyle = PALETTE.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layout.brand.text, WIDTH / 2, layout.brand.y);
    lines(ctx, layout.name, PALETTE.ink);
    if (layout.rule) {
      ctx.fillStyle = PALETTE.frame;
      ctx.fillRect((WIDTH - layout.rule.width) / 2, layout.rule.y - layout.rule.height / 2, layout.rule.width, layout.rule.height);
    }
    if (layout.title) lines(ctx, layout.title, PALETTE.highlight);
    ctx.restore();
  }

  /** The bytes a base64 string holds. */
  function base64Bytes(b64) {
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    return (b64.length * 3) / 4 - pad;
  }

  /** A JPEG of the canvas under `maxBytes`, trying lower qualities until it fits. Anything that is not a JPEG (a browser that cannot encode one answers PNG) is refused. */
  function encodeJpeg(canvas, maxBytes) {
    for (const q of QUALITIES) {
      const url = canvas.toDataURL("image/jpeg", q);
      if (typeof url !== "string" || !url.startsWith("data:image/jpeg;base64,")) throw new Error("CARD_UNSUPPORTED");
      const b64 = url.slice(url.indexOf(",") + 1);
      const bytes = base64Bytes(b64);
      if (bytes <= maxBytes) return { b64, url, bytes };
    }
    throw new Error("CARD_TOO_LARGE");
  }

  /**
   * The two renditions of a card, ready for the capture contract. `createCanvas(width, height)` makes a canvas; the answer carries the base64 of each JPEG,
   * their byte sizes and sizes in pixels, `preview` (the thumbnail as a data URL, for the operator to look at) and the layout that was drawn.
   */
  function render(input) {
    const createCanvas = input && input.createCanvas;
    const full = createCanvas(WIDTH, HEIGHT);
    const fctx = full.getContext("2d");
    if (!fctx) throw new Error("CARD_UNSUPPORTED");
    const measure = (text, px, weight) => {
      fctx.font = `${weight} ${px}px ${FONT_STACK}`;
      return fctx.measureText(text).width;
    };
    const layout = cardLayout({ name: input.name, title: input.title, measure });
    drawCard(fctx, layout, 1);
    const fullJpeg = encodeJpeg(full, BYTE_LIMITS.full);
    const thumb = createCanvas(THUMB_WIDTH, THUMB_HEIGHT);
    const tctx = thumb.getContext("2d");
    if (!tctx) throw new Error("CARD_UNSUPPORTED");
    drawCard(tctx, layout, THUMB_WIDTH / WIDTH);
    const thumbJpeg = encodeJpeg(thumb, BYTE_LIMITS.thumb);
    return {
      full: { b64: fullJpeg.b64, bytes: fullJpeg.bytes, width: WIDTH, height: HEIGHT },
      thumb: { b64: thumbJpeg.b64, bytes: thumbJpeg.bytes, width: THUMB_WIDTH, height: THUMB_HEIGHT },
      preview: thumbJpeg.url,
      layout,
    };
  }

  /** The measurer of a 2D context, for the live preview in the page. */
  function measurerOf(ctx) {
    return (text, px, weight) => {
      ctx.font = `${weight} ${px}px ${FONT_STACK}`;
      return ctx.measureText(text).width;
    };
  }

  return Object.freeze({ WIDTH, HEIGHT, THUMB_WIDTH, THUMB_HEIGHT, NAME_MIN, NAME_MAX, TITLE_MAX, BYTE_LIMITS, PALETTE, FONT_STACK, FONT_FACES, validate, wrap, fit, cardLayout, drawCard, encodeJpeg, render, measurerOf });
})();
