#!/usr/bin/env node
// Builds the URBANO Gaming authentication email templates from one skeleton, so the
// messages can only differ in their words (same code, same layout).
//
//   node supabase/email-templates/build.mjs            write the committed files here
//   node supabase/email-templates/build.mjs --check    fail if the committed files are stale
//   node supabase/email-templates/build.mjs --register=tu --out=<dir>
//                                                      write the tú variant elsewhere (the default is voseo)
//
// Layout (Founder, 2026-12-31): ivory page, white card, the logo, one short
// sentence, the code large and spaced in a dark box, when it expires, what to do if it was not asked for, and «Built by
// TecnoMovi». The logo sits on a carbón band because its letters are ivory. No message has a link: the app asks for the
// code on its own screen.
//
// Output per template: <name>.html (the Supabase template body), <name>.txt (plain-text
// equivalent), and subjects.json. Supabase Go-template variables are left in place:
//   {{ .Token }}            the one-time code, any length the project issues
//   {{ .SiteURL }}          the project's Auth site URL, used to address the logo
// No code length is written anywhere: the project decides it (the Founder's rule is 6 digits, set in the Supabase dashboard).

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// Brandbook v2.0 palette (carbón / marfil / dorado) on a light page. Gold is used for the
// single accent rule only, never for letters. Purple appears only on the small GAMING
// context tag, as the live app header does (#B57CFF text, #7C3AED border).
const C = {
  carbon: "#0A0A0A",
  ivory: "#F5F1E8",
  white: "#FFFFFF",
  line: "#E7E2D6",
  muted: "#5C5850",
  faint: "#6F6A61",
  gold: "#D4AF37",
  purple: "#7C3AED",
  purpleSoft: "#B57CFF",
  purpleTint: "#1B1530",
};
const FONT = "Montserrat,'Segoe UI','Helvetica Neue',Helvetica,Arial,sans-serif";
// Some mail apps' dark mode repaints flat colours and letters but leaves background images alone. The logo is an image, so
// its band gets a one-colour gradient and stays dark under the ivory letters. The code box must NOT: an app that keeps the
// background but repaints the letters would leave dark digits on a dark box. With a flat colour both are repainted together.
const DARK = `background-color:${C.carbon};background-image:linear-gradient(${C.carbon},${C.carbon});`;

// Where the logo is expected. {{ .SiteURL }} resolves per environment (the rehearsal's local site in the rehearsal, the
// Production site URL in Production). The app publishes the PNG at this path, under public/email/.
export const LOGO_PATH = "/email/urbano-lockup-email.png";
const LOGO_SRC = "{{ .SiteURL }}" + LOGO_PATH;
// Invisible characters after the preview line, so the inbox list does not run on into the body (and into the code).
const INBOX_FILLER = "&#847;&zwnj;&nbsp;".repeat(90);

// Spanish. The controlling Brandbook (v2.0, "premium, corto, en voseo") sets the voice, so the
// default register is voseo, used throughout (the Founder confirmed that an earlier example
// sentence in tú was not an override of the brand voice). A tú variant stays available
// (--register=tu) for comparison only. Pairs are [tu, voseo]; where a form is the same in both
// (preterite, infinitive, possessive "tu", object pronoun "te") one string is used.
const REGISTERS = ["tu", "voseo"];
export const DEFAULT_REGISTER = "voseo";
const pick = (reg, pair) => (typeof pair === "string" ? pair : pair[reg === "voseo" ? 1 : 0]);

const SHARED = {
  expiry: [
    "El código vence en 1 hora y solo se puede usar una vez. Si pides otro código, el anterior deja de funcionar.",
    "El código vence en 1 hora y solo se puede usar una vez. Si pedís otro código, el anterior deja de funcionar.",
  ],
  share: [
    "Nunca compartas este código con nadie. El equipo de URBANO no te lo pedirá.",
    "Nunca compartás este código con nadie. El equipo de URBANO no te lo pedirá.",
  ],
  ignore: ["Si no lo solicitaste, puedes ignorar este correo.", "Si no lo solicitaste, podés ignorar este correo."],
  builtBy: "Built by TecnoMovi",
  logoAlt: "URBANO",
  tag: "GAMING",
};

export const TEMPLATES = {
  // Supabase "Confirm sign up": a NEW address starting registration.
  confirmation: {
    supabaseName: "Confirm sign up",
    subject: "Tu código de verificación · URBANO Gaming",
    preheader: ["Gracias por iniciar tu registro. Usa este código para verificar tu correo.", "Gracias por iniciar tu registro. Usá este código para verificar tu correo."],
    sentence: [
      "Gracias por iniciar tu registro. Ingresa este código en URBANO Gaming para verificar tu correo.",
      "Gracias por iniciar tu registro. Ingresá este código en URBANO Gaming para verificar tu correo.",
    ],
    codeLabel: "Código de verificación",
  },
  // Supabase "Magic Link": an address that already has an account asking for a code. That is signing in by code AND the
  // app's «Verificá tu correo» (quick registration creates the account already confirmed), so the words fit both.
  magic_link: {
    supabaseName: "Magic Link",
    subject: "Tu código · URBANO Gaming",
    preheader: ["Usa este código para confirmar que eres tú en URBANO Gaming.", "Usá este código para confirmar que sos vos en URBANO Gaming."],
    sentence: ["Ingresa este código en URBANO Gaming para confirmar que eres tú.", "Ingresá este código en URBANO Gaming para confirmar que sos vos."],
    codeLabel: "Tu código",
  },
  // Supabase "Reset Password": someone asked for a new password (verifyOtp, type "recovery", on the app's own screen).
  recovery: {
    supabaseName: "Reset Password",
    subject: "Tu código para la contraseña · URBANO Gaming",
    preheader: ["Usa este código para crear tu contraseña nueva.", "Usá este código para crear tu contraseña nueva."],
    sentence: ["Ingresa este código en URBANO Gaming para crear tu contraseña nueva.", "Ingresá este código en URBANO Gaming para crear tu contraseña nueva."],
    codeLabel: "Código de contraseña",
    note: "Tu cuenta sigue igual.",
  },
};

const text = (reg, v) => pick(reg, v);

function renderHtml(name, reg) {
  const t = TEMPLATES[name];
  const s = (k) => text(reg, SHARED[k]);
  const p = (k) => text(reg, t[k]);
  const small = (content) =>
    `<p style="margin:0 0 8px 0;font-family:${FONT};font-size:13px;line-height:20px;text-align:center;color:${C.muted};">${content}</p>`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${t.subject}</title>
<style type="text/css">
  body, table, td, a { -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
  table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
  img { -ms-interpolation-mode:bicubic; border:0; outline:none; text-decoration:none; }
  a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; font-size:inherit !important; font-family:inherit !important; font-weight:inherit !important; line-height:inherit !important; }
  u + #body a { color:inherit; text-decoration:none; font-size:inherit; font-family:inherit; font-weight:inherit; line-height:inherit; }
  .code { -webkit-user-select:all; -moz-user-select:all; user-select:all; }
  @media only screen and (max-width: 480px) {
    .px { padding-left:20px !important; padding-right:20px !important; }
    .code { font-size:30px !important; letter-spacing:6px !important; }
  }
</style>
</head>
<body id="body" style="margin:0;padding:0;width:100%;background-color:${C.ivory};">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.ivory};opacity:0;">${p("preheader")}${INBOX_FILLER}</div>
<table role="presentation" lang="es" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.ivory}" style="background-color:${C.ivory};">
<tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.white}" style="width:100%;max-width:480px;background-color:${C.white};border-radius:18px;">
    <tr><td align="center" bgcolor="${C.carbon}" style="${DARK}border-radius:18px 18px 0 0;padding:26px 24px 20px 24px;">
      <img src="${LOGO_SRC}" width="200" height="51" alt="${s("logoAlt")}" style="display:block;width:200px;height:auto;margin:0 auto;border:0;font-family:${FONT};font-size:24px;line-height:30px;font-weight:700;letter-spacing:3px;color:${C.ivory};">
      <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:12px auto 0 auto;"><tr>
        <td bgcolor="${C.purpleTint}" style="background-color:${C.purpleTint};border:1px solid ${C.purple};border-radius:999px;padding:4px 10px;font-family:${FONT};font-size:11px;line-height:14px;font-weight:700;letter-spacing:1.5px;color:${C.purpleSoft};">${s("tag")}</td>
      </tr></table>
    </td></tr>
    <tr><td height="3" bgcolor="${C.gold}" style="height:3px;line-height:3px;font-size:3px;background-color:${C.gold};">&nbsp;</td></tr>
    <tr><td class="px" align="center" style="padding:28px 32px 0 32px;">
      <p style="margin:0;font-family:${FONT};font-size:17px;line-height:26px;text-align:center;color:${C.carbon};">${p("sentence")}</p>
    </td></tr>
    <tr><td class="px" align="center" style="padding:20px 32px 0 32px;">
      <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;"><tr>
        <td align="center" bgcolor="${C.carbon}" style="background-color:${C.carbon};border-radius:12px;padding:16px 16px 16px 24px;">
          <div class="code" style="font-family:${FONT};font-size:34px;line-height:42px;font-weight:700;letter-spacing:8px;color:${C.ivory};white-space:nowrap;">{{ .Token }}</div>
        </td>
      </tr></table>
    </td></tr>
    <tr><td class="px" align="center" style="padding:22px 32px 10px 32px;">
      ${small(s("expiry"))}
      ${small(s("share"))}
      ${small(t.note ? `${s("ignore")} ${t.note}` : s("ignore"))}
    </td></tr>
    <tr><td class="px" style="padding:0 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="1" bgcolor="${C.line}" style="height:1px;line-height:1px;font-size:1px;background-color:${C.line};">&nbsp;</td></tr></table>
    </td></tr>
    <tr><td class="px" align="center" style="padding:16px 32px 22px 32px;">
      <p style="margin:0;font-family:${FONT};font-size:11px;line-height:16px;font-weight:700;letter-spacing:2px;text-transform:uppercase;text-align:center;color:${C.faint};">${s("builtBy")}</p>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>
`;
}

function renderText(name, reg) {
  const t = TEMPLATES[name];
  const s = (k) => text(reg, SHARED[k]);
  const p = (k) => text(reg, t[k]);
  return `URBANO GAMING

${p("sentence")}

${p("codeLabel").toUpperCase()}: {{ .Token }}

- ${s("expiry")}
- ${s("share")}
- ${t.note ? `${s("ignore")} ${t.note}` : s("ignore")}

--
${s("builtBy")}
`;
}

export function render(name, register = DEFAULT_REGISTER) {
  if (!TEMPLATES[name]) throw new Error(`unknown template ${name}`);
  if (!REGISTERS.includes(register)) throw new Error(`unknown register ${register}`);
  return { html: renderHtml(name, register), text: renderText(name, register), subject: TEMPLATES[name].subject };
}

export function renderAll(register = DEFAULT_REGISTER) {
  const files = {};
  const subjects = {};
  for (const name of Object.keys(TEMPLATES)) {
    const out = render(name, register);
    files[`${name}.html`] = out.html;
    files[`${name}.txt`] = out.text;
    subjects[TEMPLATES[name].supabaseName] = out.subject;
  }
  files["subjects.json"] = JSON.stringify(subjects, null, 2) + "\n";
  return files;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [key, value] = a.replace(/^--/, "").split("=");
      return [key, value === undefined ? true : value];
    })
  );
  const register = args.register || DEFAULT_REGISTER;
  const files = renderAll(register);
  if (args.check) {
    const stale = Object.entries(files).filter(([f, body]) => !existsSync(join(HERE, f)) || readFileSync(join(HERE, f), "utf8") !== body).map(([f]) => f);
    if (stale.length) {
      console.error("stale or missing: " + stale.join(", ") + "  (run: node supabase/email-templates/build.mjs)");
      process.exit(1);
    }
    console.log("email templates are up to date");
  } else {
    const out = args.out ? String(args.out) : HERE;
    mkdirSync(out, { recursive: true });
    for (const [f, body] of Object.entries(files)) writeFileSync(join(out, f), body);
    console.log(`wrote ${Object.keys(files).length} files (${register}) to ${out}`);
  }
}
