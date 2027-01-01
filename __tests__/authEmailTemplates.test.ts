import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The branded Spanish authentication emails (supabase/email-templates). They are
 * installed by hand in the Supabase dashboard, so this suite pins the contract
 * that a person pasting them in cannot see: the layout the Founder asked for on
 * 2026-12-31 (ivory page, white card, the logo, one short sentence, the code
 * large in a dark box, expiry, what to do if it was not asked for, «Built by
 * TecnoMovi»), the one-time code there once, no link in any of the three, no code
 * length promised, the required sentences, nothing claimed before verification,
 * nothing promised that this product has not authorized, and markup that is
 * email-safe and survives blocked images.
 */

const ROOT = join(__dirname, "..");
const DIR = join(ROOT, "supabase", "email-templates");
const NAMES = ["confirmation", "magic_link", "recovery"] as const;

const read = (file: string) => readFileSync(join(DIR, file), "utf8");
const html = (n: (typeof NAMES)[number]) => read(`${n}.html`);
const txt = (n: (typeof NAMES)[number]) => read(`${n}.txt`);
const subjects = JSON.parse(read("subjects.json")) as Record<string, string>;

const ALLOWED_VARIABLES = new Set(["{{ .Token }}", "{{ .SiteURL }}"]);
const LOGO_URL = "{{ .SiteURL }}/email/urbano-lockup-email.png";
const APPROVED_LOGO_SHA256 = "072982b3fd0051557fb87b0e7e0826bd86c5ed1975d8982ac178bf7b7b2d95b5";

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("the committed templates are exactly what the generator produces", () => {
  it("node supabase/email-templates/build.mjs --check passes (a hand edit of a generated file fails here)", () => {
    expect(() => execFileSync(process.execPath, [join(DIR, "build.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
  });
});

/** Every word of each message. A change of wording is made here and in the generator, on purpose. */
const EXPIRY = "El código vence en 1 hora y solo se puede usar una vez. Si pedís otro código, el anterior deja de funcionar.";
const SHARE = "Nunca compartás este código con nadie. El equipo de URBANO no te lo pedirá.";
const IGNORE = "Si no lo solicitaste, podés ignorar este correo.";
const WORDS = {
  confirmation: {
    subject: ["Confirm sign up", "Tu código de verificación · URBANO Gaming"],
    preview: "Gracias por iniciar tu registro. Usá este código para verificar tu correo.",
    sentence: "Gracias por iniciar tu registro. Ingresá este código en URBANO Gaming para verificar tu correo.",
    label: "CÓDIGO DE VERIFICACIÓN",
    ignore: IGNORE,
  },
  magic_link: {
    subject: ["Magic Link", "Tu código · URBANO Gaming"],
    preview: "Usá este código para confirmar que sos vos en URBANO Gaming.",
    sentence: "Ingresá este código en URBANO Gaming para confirmar que sos vos.",
    label: "TU CÓDIGO",
    ignore: IGNORE,
  },
  recovery: {
    subject: ["Reset Password", "Tu código para la contraseña · URBANO Gaming"],
    preview: "Usá este código para crear tu contraseña nueva.",
    sentence: "Ingresá este código en URBANO Gaming para crear tu contraseña nueva.",
    label: "CÓDIGO DE CONTRASEÑA",
    ignore: `${IGNORE} Tu cuenta sigue igual.`,
  },
} as const;

/** The text a reader sees, in order: no head, no hidden preview line, no markup. */
const visible = (body: string) =>
  body
    .replace(/<head>[\s\S]*<\/head>/, "")
    .replace(/<div style="display:none[\s\S]*?<\/div>/, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

describe.each(NAMES)("%s: its exact words", (name) => {
  const w = WORDS[name];

  it("has this subject and this preview line, kept apart from the body in the inbox list", () => {
    expect(subjects[w.subject[0]]).toBe(w.subject[1]);
    const preview = /<div style="display:none[^"]*">([^<]*)<\/div>/.exec(html(name))![1];
    expect(preview.split("&#847;")[0]).toBe(w.preview);
    expect(preview.split("&#847;").length - 1).toBeGreaterThanOrEqual(80);
  });

  it("shows these words and no others", () => {
    expect(visible(html(name))).toEqual(["GAMING", w.sentence, "{{ .Token }}", EXPIRY, SHARE, w.ignore, "Built by TecnoMovi"]);
    expect(txt(name)).toBe(
      `URBANO GAMING\n\n${w.sentence}\n\n${w.label}: {{ .Token }}\n\n- ${EXPIRY}\n- ${SHARE}\n- ${w.ignore}\n\n--\nBuilt by TecnoMovi\n`
    );
  });
});

describe.each(NAMES)("%s: the verification mechanism", (name) => {
  it("shows the one-time code once, as selectable text, in the HTML and the plain text", () => {
    const h = html(name);
    expect(h.split("{{ .Token }}")).toHaveLength(2);
    expect(txt(name).split("{{ .Token }}")).toHaveLength(2);
    expect(h).toMatch(/<div class="code"[^>]*>\{\{ \.Token \}\}<\/div>/); // a text node, never an image
    expect(h).toMatch(/\.code \{[^}]*user-select:all/);
  });

  it("uses only the Supabase variables it is meant to use", () => {
    for (const body of [html(name), txt(name)]) {
      for (const variable of body.match(/\{\{[^}]*\}\}/g) ?? []) expect(ALLOWED_VARIABLES.has(variable), variable).toBe(true);
    }
  });

  it("never states or limits the code length (the project decides it: 6 digits, set in Supabase)", () => {
    for (const body of [html(name), txt(name), ...Object.values(subjects)]) {
      expect(body).not.toMatch(/\b\d+\s*[- ]?\s*(d[ií]gitos?|digits?|caracteres)\b/i);
      expect(body).not.toMatch(/\b(cuatro|cinco|seis|siete|ocho|nueve|diez)\s+(d[ií]gitos?|n[uú]meros)\b/i);
      expect(body).not.toMatch(/maxlength|pattern=/i);
    }
  });

  it("has no link, button or link variable anywhere: the app asks for the code on its own screen", () => {
    for (const body of [html(name), txt(name)]) {
      expect(body).not.toMatch(/ConfirmationURL|TokenHash|RedirectTo|<a\b|href=/i);
      expect(body).not.toMatch(/enlace/i);
      // nor an address written as text, which mail programs turn into a link (the logo's source is the one address)
      expect(body.replace(/<img\b[^>]*>/g, "")).not.toMatch(/https?:|www\.|\{\{ \.SiteURL \}\}|\.(com|app)\b/i);
    }
  });
});

describe("recovery: a new password, nothing else", () => {
  it("says it is for a new password, not a sign-up or a sign-in, and that nothing changes by itself", () => {
    for (const body of [html("recovery"), txt("recovery"), subjects["Reset Password"]]) {
      expect(body).toMatch(/contraseña/i);
      expect(body).not.toMatch(/bienvenid|registro|verific|c[oó]digo de acceso|entrar a tu cuenta/i);
    }
    for (const body of [html("recovery"), txt("recovery")]) {
      expect(body).toContain("contraseña nueva");
      expect(body).toContain("Tu cuenta sigue igual.");
    }
  });
});

describe.each(NAMES)("%s: the required wording", (name) => {
  it("includes the required ignore sentence verbatim, the expiry, and the never-share warning", () => {
    for (const body of [html(name), txt(name)]) {
      expect(body).toContain("Si no lo solicitaste, podés ignorar este correo.");
      expect(body).toMatch(/vencen? en 1 hora/);
      expect(body).toMatch(/solo se pueden? usar una vez/);
      expect(body).toContain("Nunca compartás este código con nadie");
    }
  });

  it("is transactional: nothing promised that this product has not authorized, no marketing", () => {
    const forbidden = /cup[oó]n|oferta|descuento|gratis|premio|puntos|\bxp\b|recompensa|ganar|ganaste|promoci[oó]n|beneficio|suscr[ií]b|bolet[ií]n|newsletter|consentimiento|marketing|publicidad|sorteo|regalo/i;
    for (const body of [html(name), txt(name), ...Object.values(subjects)]) {
      expect(body.replace(/<style[\s\S]*?<\/style>/g, "")).not.toMatch(forbidden);
    }
  });

  it("is Spanish and names URBANO Gaming", () => {
    expect(html(name)).toContain('<html lang="es"');
    expect(html(name)).toMatch(/<body[^>]*>[\s\S]*?<table role="presentation" lang="es"/); // Gmail drops <html>
    expect(html(name)).toContain("URBANO Gaming");
  });

  it("speaks in voseo throughout, as Brandbook v2.0 requires, with no tú forms left", () => {
    for (const body of [html(name), txt(name), ...Object.values(subjects)]) {
      expect(body).not.toMatch(/\b(ingresa|usa|prefieres|puedes|compartas|pides|respondas|copia|pega|escribe|verifica|confirma|entra|solicita|eres)\b/i);
      expect(body).not.toMatch(/\b(ingreses|uses|pidas)\b/i); // tú subjunctives
    }
    for (const form of ["Ingresá", "podés", "compartás", "pedís"]) {
      expect(html(name), form).toContain(form);
      expect(txt(name), form).toContain(form);
    }
    expect(html(name)).toContain("Usá"); // the preview line a phone shows before the message is opened
  });
});

describe("registration versus returning-user wording", () => {
  it("the confirm sign-up message thanks for starting registration and does not say the address is verified yet", () => {
    for (const body of [html("confirmation"), txt("confirmation")]) {
      expect(body).toContain("Gracias por iniciar tu registro");
      expect(body).toContain("para verificar tu correo");
      expect(body).not.toMatch(/ya est[aá] verificad|fue verificad|verificaste|cuenta (ha sido )?creada|cuenta (ya )?est[aá] lista/i);
    }
  });

  // The app sends this one to someone signing in by code and to someone who just registered and asked to verify
  // (quick registration creates the account already confirmed), so it names neither.
  it("the Magic Link message is true both for signing in and for verifying the address", () => {
    for (const body of [html("magic_link"), txt("magic_link"), subjects["Magic Link"]]) {
      expect(body).not.toMatch(/bienvenid|registro|registr|verific|nueva cuenta|cuenta nueva|crear|entrar|acceso/i);
    }
    expect(html("magic_link")).toContain("para confirmar que sos vos");
  });

  it("subjects are distinct, short enough for a phone, carry the brand, and map to the two Supabase templates", () => {
    expect(Object.keys(subjects).sort()).toEqual(["Confirm sign up", "Magic Link", "Reset Password"]);
    expect(new Set(Object.values(subjects)).size).toBe(3);
    for (const s of Object.values(subjects)) {
      expect(s.length).toBeLessThanOrEqual(48);
      expect(s).toContain("URBANO Gaming");
      expect(s).not.toMatch(/\{\{|\d{4,}/); // never carries the code
    }
  });

  const skeleton = (s: string) => s.replace(/>[^<]+</g, "><").replace(/\s+/g, " ").replace(/<title>.*?<\/title>/, "");

  it("the three messages share one skeleton: only the words differ", () => {
    expect(skeleton(html("magic_link"))).toBe(skeleton(html("confirmation")));
    expect(skeleton(html("recovery"))).toBe(skeleton(html("confirmation")));
  });
});

describe.each(NAMES)("%s: the light layout (Founder, 2026-12-31)", (name) => {
  const h = () => html(name);

  it("is a white card on an ivory page", () => {
    expect(h()).toMatch(/<body[^>]*background-color:#F5F1E8/);
    expect(h()).toMatch(/<table[^>]*width="480"[^>]*bgcolor="#FFFFFF"/);
  });

  it("puts the logo on a carbón band, because its letters are ivory", () => {
    expect(h()).toMatch(/<td[^>]*bgcolor="#0A0A0A"[^>]*>\s*<img /);
    // and keeps it dark where a mail app's dark mode repaints flat colours
    expect(h()).toMatch(/<td[^>]*background-image:linear-gradient\(#0A0A0A,#0A0A0A\)[^>]*>\s*<img /);
  });

  it("shows the code large and spaced in a dark box", () => {
    expect(h()).toMatch(/<td[^>]*bgcolor="#0A0A0A"[^>]*>\s*<div class="code" style="[^"]*font-size:34px;[^"]*letter-spacing:8px;color:#F5F1E8/);
  });

  it("leaves the code box a flat colour, so a mail app that repaints the letters repaints the box with them", () => {
    const box = /(<td[^>]*>)\s*<div class="code"/.exec(h())![1];
    expect(box).not.toMatch(/gradient|background-image/);
  });

  it("closes with «Built by TecnoMovi»", () => {
    expect(h()).toContain(">Built by TecnoMovi</p>");
    expect(txt(name)).toContain("\n--\nBuilt by TecnoMovi");
    expect(h() + txt(name)).not.toMatch(/Powered by/);
  });
});

describe.each(NAMES)("%s: email-safe markup and blocked images", (name) => {
  const h = () => html(name);

  it("is table-based with inline styles and no script, form, external stylesheet, web font or CSS layout that mail clients drop", () => {
    expect(h()).toMatch(/<table role="presentation"/);
    expect(h()).not.toMatch(/<script|<link |<form|<iframe|@import|@font-face|url\(|position:|display:flex|display:grid|float:/i);
    expect(h()).toMatch(/<meta name="viewport"/);
    expect(h()).toMatch(/<meta name="color-scheme" content="light">/);
  });

  it("the only image is the logo: absolute HTTPS-by-site-url, with alt text, explicit width, and no local or insecure address", () => {
    const imgs = [...h().matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toContain(`src="${LOGO_URL}"`);
    expect(imgs[0]).toMatch(/alt="URBANO"/);
    expect(imgs[0]).toMatch(/width="200"/);
    expect(h()).not.toMatch(/file:|localhost|127\.0\.0\.1|http:\/\/|data:/i);
  });

  it("stays usable with images blocked: the Gaming tag, the sentence and the code are text, and the logo's alt text is styled to read", () => {
    const withoutImages = h().replace(/<img\b[^>]*>/g, "");
    expect(withoutImages).toContain(">GAMING<");
    expect(withoutImages).toContain("{{ .Token }}");
    expect(withoutImages).toContain("en URBANO Gaming para");
    expect(h()).toMatch(/<img[^>]*alt="URBANO"[^>]*color:#F5F1E8/);
  });

  it("keeps readable contrast on every piece of text against what is behind it (WCAG AA, 4.5:1)", () => {
    const read1 = (el: string, pattern: RegExp) => {
      const found = pattern.exec(el);
      if (!found) throw new Error(`nothing to read in ${el.slice(0, 90)}`);
      return found[1];
    };
    const ink = (el: string) => read1(el, /[";]\s*color:(#[0-9A-Fa-f]{6})/);
    // Mail apps let the style win over the attribute, so both are read and must say the same colour.
    const paint = (el: string) => {
      const style = read1(el, /[";]\s*background-color:(#[0-9A-Fa-f]{6})/);
      expect(style, el.slice(0, 90)).toBe(read1(el, /bgcolor="(#[0-9A-Fa-f]{6})"/));
      return style;
    };
    const card = paint(read1(h(), /(<table[^>]*width="480"[^>]*>)/));
    const paragraphs = [...h().matchAll(/<p [^>]*>/g)].map((m) => m[0]);
    expect(paragraphs).toHaveLength(5); // the sentence, three lines of small print, the footer
    const logo = /(<td[^>]*>)\s*(<img [^>]*>)/.exec(h())!;
    const code = /(<td[^>]*>)\s*(<div class="code"[^>]*>)/.exec(h())!;
    const tag = read1(h(), /(<td [^>]*>)GAMING<\/td>/);
    const pairs: Array<[string, string, string]> = [
      ...paragraphs.map((p, i): [string, string, string] => [`paragraph ${i + 1}`, ink(p), card]),
      ["the logo's alt text on its band", ink(logo[2]), paint(logo[1])],
      ["the code in its box", ink(code[2]), paint(code[1])],
      ["the GAMING tag", ink(tag), paint(tag)],
    ];
    for (const [what, fg, bg] of pairs) expect(contrast(fg, bg), `${what}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("uses gold as an accent rule only, never as text (Brandbook: the letter is never gold)", () => {
    expect(h()).not.toMatch(/[^-]color:\s*#D4AF37/i);
    expect(h()).toMatch(/bgcolor="#D4AF37"/);
  });

  it("is small enough that no mail client clips it", () => {
    expect(Buffer.byteLength(h())).toBeLessThan(40_000);
  });
});

describe.each(NAMES)("%s: plain-text equivalent", (name) => {
  it("carries the same facts without markup", () => {
    expect(txt(name)).not.toMatch(/<[a-z!/]/i);
    expect(txt(name)).toContain("URBANO GAMING");
    expect(txt(name)).toContain("{{ .Token }}");
  });
});

describe("the logo asset and its publication in source", () => {
  const asset = join(DIR, "assets", "urbano-lockup-email.png");

  it("keeps an email-sized PNG export next to the templates", () => {
    expect(existsSync(asset)).toBe(true);
    const bytes = readFileSync(asset);
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a"); // PNG signature
    expect(bytes.readUInt32BE(16)).toBeLessThanOrEqual(1000); // width in px
    expect(statSync(asset).size).toBeLessThan(100_000);
  });

  it("publishes it from source: public/email holds the approved PNG, byte-identical to the asset, and nothing else", () => {
    const published = join(ROOT, "public", "email", "urbano-lockup-email.png");
    expect(existsSync(published)).toBe(true);
    const bytes = readFileSync(published);
    expect(bytes.equals(readFileSync(asset))).toBe(true);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(APPROVED_LOGO_SHA256);
    expect(readdirSync(join(ROOT, "public", "email"))).toEqual(["urbano-lockup-email.png"]);
  });

  it("sits exactly where the templates ask for it: {{ .SiteURL }} plus the logo path resolves to a file under public/", () => {
    const requested = LOGO_URL.replace("{{ .SiteURL }}", "");
    expect(requested).toBe("/email/urbano-lockup-email.png");
    expect(existsSync(join(ROOT, "public", requested))).toBe(true);
  });
});
