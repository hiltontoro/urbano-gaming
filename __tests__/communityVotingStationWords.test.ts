import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * UG-IV-VOTING-NEW-EVENT-002 — what the operator's station SAYS depends on what the contest's entries are made of: photographs (the historical contest and every
 * photograph contest: exactly the words the page always had) or the CARDS of performances (a karaoke night, a talent show: «participación», «tarjeta»).
 * Pure logic, no DOM: the words tables, the readiness reasons, the step labels and the error messages.
 */

type Json = Record<string, any>;
interface Words { [key: string]: string | ((...a: any[]) => string) }
interface Operator {
  entryMediaOf(info: Json | null | undefined, definition?: Json | null): "PHOTO" | "PERFORMANCE";
  stationWords(media?: string): Words;
  stationSteps(e: Json | null, media?: string): Array<{ key: string; label: string; state: "done" | "current" | "todo" }>;
  currentStep(e: Json | null): string | null;
  categoryReadiness(overview: Json | null, media?: string): { reasons: string[]; canOpen: boolean; pending: Json[]; ready: number };
  describeError(code: string, media?: string): string;
  hasImage(e: Json | null): boolean;
  CARD_WORDS: Record<string, string>;
  DELIVERY_NOTICE: string;
}
const SOURCE = readFileSync("public/communityVotingRoundOperator.js", "utf-8");
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const O = new Function(`${SOURCE}\nreturn CommunityVotingOperator;`)() as Operator;

/** The words of a photograph contest, verbatim from the page BEFORE the station learned about cards (each one was found in that page and in this table). */
const PHOTO_GOLDEN: Record<string, string> = {
  "openByCode": "La persona te dice o te muestra su código. Escribilo para abrir su candidatura.",
  "loadingEntry": "Cargando la candidatura…",
  "workDone": "Esta candidatura está completa y es pública.",
  "removeEntry": "Quitar candidatura",
  "withdrawEntry": "Retirar candidatura",
  "actFailed": "No pudimos confirmar la acción. Revisá el estado de la candidatura antes de reintentar.",
  "stepPhoto": "Tomar la foto",
  "stepConsent": "Consentimiento de la foto",
  "stepApprove": "Aprobar la foto",
  "reviewChanged": "La foto cambió mientras la revisabas. Revisá la foto actual antes de continuar.",
  "recovering": "Recuperando la foto…",
  "recoverUnavailable": "Esta foto ya no está disponible para revisarla aquí. Actualizá el estado de la candidatura o tomá otra foto.",
  "recoverButton": "Recuperar foto para revisión",
  "recoverHelp": "Solo con la persona presente y si lo pide. Muestra la miniatura de la misma foto; no registra el consentimiento ni publica nada.",
  "altRecovered": "Foto recuperada para revisión",
  "altTaken": "Foto tomada",
  "previewLoading": "Cargando la foto para revisarla…",
  "preparationUncertain": "No pudimos comprobar cómo quedó la foto. Actualizá el estado antes de repetir una acción.",
  "captureHeld": "La última toma no se confirmó. Si la reenviás, la foto no se duplica: es la misma toma.",
  "retryCapture": "Reintentar el envío de la toma",
  "retryNetwork": "Podés reintentar el envío: la misma toma no se duplica.",
  "groupPending": "Primero resolvé la toma pendiente del grupo.",
  "noEntries": "Todavía no hay candidaturas.",
  "needTwo": "Se necesitan al menos 2 candidaturas.",
  "oneIncomplete": "Falta completar 1 candidatura.",
  "photoInputAria": "Tomar o elegir la foto",
  "takeRejected": "La foto anterior se rechazó. Tomá otra.",
  "takeConfigured": "Tomale la foto a la persona.",
  "takeLegacy": "Tomale la foto a la persona con su disfraz.",
  "takeButton": "Tomar la foto",
  "consentMissing": "No está disponible el texto de consentimiento o la foto vigente. Recargá antes de continuar.",
  "retakeConsent": "Volver a tomar la foto",
  "retakeApprove": "Rechazarla y tomar otra",
  "retakeReason": "Se vuelve a tomar la foto.",
  "discarded": "Foto descartada. Tomá otra.",
  "rejected": "Foto rechazada. Tomá otra.",
  "publishConsent": "Confirmar y publicar foto",
  "approvedUpdating": "Foto aprobada. Actualizando la candidatura…",
  "consentReview": "Revisá que la foto sea correcta y se vea bien. Leele este texto a la persona; solo publicá si lo acepta.",
  "consentCheck": "Revisé la foto. La persona confirma ser mayor de edad y acepta el texto.",
  "approveReview": "El consentimiento ya está registrado. Revisá la foto: si es correcta y se ve bien, publicala. No necesitás subirla ni pedir el consentimiento otra vez.",
  "approveButton": "Publicar foto",
  "approved": "Foto aprobada.",
  "claimShown": "Esta candidatura tiene un código vigente que ya se mostró una vez. Si la persona lo perdió, quitá la candidatura y creá otra.",
  "claimExpired": "El código de esta candidatura venció. Quitala y creá otra.",
  "alreadyUploaded": "Esa foto ya estaba subida.",
  "uploaded": "Foto subida.",
  "renameHelp": "Es el nombre que aparece con la foto. Confirmalo con la persona.",
  "removeTitle": "¿Quitar esta candidatura?",
  "removed": "Candidatura quitada.",
  "withdrawTitle": "¿Retirar esta candidatura?",
  "withdrawn": "Candidatura retirada.",
  "groupHelp": "Basta la cuenta del representante para inscribir al dúo o grupo. Confirmá con el representante que todas las personas de la foto son mayores de edad y aceptan participar y mostrar su imagen. Agregar cuentas adicionales es opcional; las pendientes no bloquean la candidatura y no se marcan como verificadas ni con consentimiento.",
  "groupPhotoFirst": "Primero hay que tomar la foto del grupo.",
  "deliveryTitle": "Entregar la foto por WhatsApp",
  "deliveryAuthorized": "La persona autorizó recibir su foto y su código. Este envío no bloquea su candidatura ni su voto.",
  "downloadButton": "Descargar la foto",
  "markDeliveredNote": "Marcalo solo cuando hayas enviado el mensaje y la foto desde tu WhatsApp.",
  "downloadName": "foto",
  "downloaded": "Foto descargada. Adjuntala en el chat.",
  "downloadFailed": "No pudimos descargar la foto. La foto es pública solo cuando la candidatura está completa.",
  "incompleteHelp": "Mientras quede alguna sin completar, esa categoría no se puede abrir. Atendé a la persona o quitá la candidatura.",
  "createByHand": "Para una persona que no se inscribió en línea, creá su candidatura aquí y asociala con su teléfono.",
  "created": "Candidatura creada. Dale su código a la persona.",
  "purposeRehearsal": "Ensayo: solo fotos ficticias o tuyas.",
  "retentionFooter": "Las fotos y los WhatsApp se conservan siete períodos de 24 horas después del cierre programado de la votación. Ese plazo es fijo.",
  "deliveryNotice": "El enlace abre WhatsApp con el mensaje listo, pero no adjunta la foto: descargala y adjuntala vos. Abrir WhatsApp no marca nada como entregado; eso lo decidís vos al terminar.",
  "rehearsalBanner": "ENSAYO · Solo fotos ficticias o tuyas. No aparece en Inicio. Comparte el servicio; no es un entorno privado aislado.",
};
/** The words that mean a photograph, a candidacy, a costume, the act of taking a picture, or the historical event: none may reach a contest of performances. */
const BANNED = /foto|fotograf|candidatura|disfraz|halloween|the pub\b|\btom(a|á|ar|ale|é)\b|retom/i;

const sample = (words: Words, key: string, ...args: any[]): string => {
  const v = words[key];
  return typeof v === "function" ? v(...args) : v;
};

describe("what a contest's entries are made of", () => {
  const configured = (entryMedia?: string) => ({ format: "CONFIGURED", ...(entryMedia ? { entryMedia } : {}) });
  it("is PERFORMANCE only when a configured contest says so — in its public answer or in the operator's own definition", () => {
    expect(O.entryMediaOf(configured("PERFORMANCE"))).toBe("PERFORMANCE");
    expect(O.entryMediaOf(null, { legacy: false, entryMedia: "PERFORMANCE" })).toBe("PERFORMANCE");
    expect(O.entryMediaOf(configured("PHOTO"))).toBe("PHOTO");
    expect(O.entryMediaOf(configured())).toBe("PHOTO"); // a contest made before performances existed
    expect(O.entryMediaOf({ format: "LEGACY", entryMedia: "PERFORMANCE" })).toBe("PHOTO"); // the historical contest has photographs, whatever the answer claims
    expect(O.entryMediaOf(null, { legacy: true, entryMedia: "PERFORMANCE" })).toBe("PHOTO");
    expect(O.entryMediaOf(null, { entryMedia: "PERFORMANCE" })).toBe("PHOTO"); // a definition that does not say it is not legacy is not trusted
    for (const junk of [undefined, null, {}, [], "PERFORMANCE", 7, { format: "CONFIGURED", entryMedia: "performance" }, { format: "CONFIGURED", entryMedia: {} }]) expect(O.entryMediaOf(junk as any), JSON.stringify(junk)).toBe("PHOTO");
    expect(O.entryMediaOf(undefined, undefined)).toBe("PHOTO");
  });
});

describe("the words of a PHOTOGRAPH contest are exactly the words the page always had", () => {
  const words = O.stationWords("PHOTO");
  it("is the default: no media, an unknown media and PHOTO give the same table", () => {
    expect(O.stationWords()).toBe(words);
    expect(O.stationWords("PHOTO")).toBe(words);
    expect(O.stationWords("anything else")).toBe(words);
    expect(Object.isFrozen(words)).toBe(true);
  });
  it("every sentence is the same one the page had (a golden copy taken from the page before this change)", () => {
    const strings = Object.fromEntries(Object.entries(words).filter(([, v]) => typeof v === "string"));
    expect(strings).toEqual(PHOTO_GOLDEN);
  });
  it("the sentences with something in them come out exactly as the page's own templates did", () => {
    expect(sample(words, "newEntry", "Mejor voz")).toBe("Nueva candidatura · Mejor voz");
    expect(sample(words, "readyHead", 3, 2)).toBe("3 candidaturas listas · 2 por completar");
    expect(sample(words, "openConfirm", 5)).toBe("Se abre la votación con 5 candidaturas. A partir de ese momento no se pueden inscribir más personas, cambiar fotos ni agregar candidaturas.");
    const alt = (retake: string, recorded: boolean) => sample(words, "alternatives", retake, recorded);
    expect(alt("Volver a tomar la foto", false)).toBe("terminar en la página donde se tomó la foto, si sigue abierta, o tocar «Volver a tomar la foto»: la foto pendiente se descarta y se toma otra.");
    expect(alt("Rechazarla y tomar otra", true)).toBe("terminar en la página donde se tomó la foto, si sigue abierta, o tocar «Rechazarla y tomar otra»: la foto pendiente se descarta y se toma otra; el consentimiento registrado es de esta foto, así que la persona tendrá que aceptar el texto otra vez para la nueva.");
    expect(sample(words, "reviewRecover", "ALT.")).toBe("Para seguir: si la persona sigue aquí y lo pide, recuperá la misma foto con el botón de abajo. También podés ALT.");
    expect(sample(words, "retakeCost", "Volver a tomar la foto")).toBe("Si tocás «Volver a tomar la foto», la foto pendiente se descarta y la persona tendrá que aceptar el texto otra vez para la nueva.");
    expect(sample(words, "recoverFailed", "aprobarla")).toBe("No pudimos recuperar la foto. Sin verla no se puede aprobarla.");
    expect(sample(words, "notLoaded", "aprobarla")).toBe("Esta foto todavía no se cargó en este dispositivo. Sin revisarla no se puede aprobarla.");
    expect(sample(words, "previewFailed", "aprobarla")).toBe("No se pudo cargar la foto para revisarla. Sin verla no se puede aprobarla.");
    expect(sample(words, "incompleteMany", 3)).toBe("Faltan completar 3 candidaturas.");
    expect(words.deliveryNotice).toBe(O.DELIVERY_NOTICE);
  });
  it("the readiness reasons and the step labels are the ones the station always showed", () => {
    expect(O.categoryReadiness({ opened: false, entries: [] }).reasons).toEqual(["Todavía no hay candidaturas."]);
    const half = { entryId: "h", kind: "INDIVIDUAL", association: "CONFIRMED", media: "NONE", withdrawn: false, entryConsent: false, photoDecision: null };
    expect(O.categoryReadiness({ opened: false, entries: [half] }).reasons).toEqual(["Se necesitan al menos 2 candidaturas.", "Falta completar 1 candidatura."]);
    expect(O.categoryReadiness({ opened: false, entries: [half, { ...half, entryId: "i" }, { ...half, entryId: "j" }] }).reasons).toEqual(["Faltan completar 3 candidaturas."]);
    expect(O.stationSteps({ selfRegistered: true, association: "CONFIRMED", media: "NONE" }).map((s) => s.label)).toEqual(["Verificar a la persona (nombre y categoría)", "Tomar la foto", "Consentimiento de la foto", "Aprobar la foto"]);
  });
  it("describeError says what it always said — with or without the media argument", () => {
    const codes = [...SOURCE.slice(SOURCE.indexOf("const MESSAGES = {"), SOURCE.indexOf("};", SOURCE.indexOf("const MESSAGES = {"))).matchAll(/^\s{4}([A-Z_]+): "/gm)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(40);
    for (const code of codes) expect(O.describeError(code, "PHOTO"), code).toBe(O.describeError(code));
    expect(O.describeError("PHOTO_INVALID")).toBe("La foto no sirve. Tomá otra.");
    expect(O.describeError("PHOTO_CHANGED")).toBe("La foto vigente cambió desde que la tomaste (otro dispositivo, otra toma). Volvé a leer la candidatura y tomá la foto de nuevo.");
    expect(O.describeError("ALREADY_CANDIDATE")).toBe("Esa persona ya tiene una candidatura en el concurso.");
    expect(O.describeError("NO_SUCH_CODE")).toBe("No se pudo completar la acción. Intentalo de nuevo.");
    expect(O.describeError("__proto__")).toBe("No se pudo completar la acción. Intentalo de nuevo.");
  });
});

describe("the words of a contest of PERFORMANCES: participations and cards, in every sentence", () => {
  const photo = O.stationWords("PHOTO");
  const words = O.stationWords("PERFORMANCE");
  it("has exactly the same sentences as the photograph table — none missing, none extra — and is frozen", () => {
    expect(Object.keys(words).sort()).toEqual(Object.keys(photo).sort());
    expect(Object.isFrozen(words)).toBe(true);
    expect(words).not.toBe(photo);
  });
  it("no sentence says photograph, candidacy, costume, «tomar» or the historical event — the functions included, with ordinary arguments", () => {
    const offenders: string[] = [];
    for (const key of Object.keys(words)) {
      const text = sample(words, key, "Mejor voz", "Volver a crear la tarjeta", "aprobarla", 3, true);
      if (BANNED.test(text)) offenders.push(`${key}: ${text}`);
    }
    expect(offenders).toEqual([]);
  });
  it("NEGATIVE CONTROL: the same scan over the photograph table finds the words — so it is able to fail", () => {
    const found = Object.keys(photo).filter((key) => BANNED.test(sample(photo, key, "Mejor voz", "Volver a tomar la foto", "aprobarla", 3, true)));
    expect(found.length).toBeGreaterThan(55);
    expect(found).toEqual(expect.arrayContaining(["takeButton", "openByCode", "retentionFooter", "readyHead", "alternatives", "retryCapture", "groupPending"]));
  });
  it("says what the card steps ask: the card is CREATED with a name and a song, not taken", () => {
    expect(sample(words, "takeButton")).toBe("Crear la tarjeta");
    expect(sample(words, "stepPhoto")).toBe("Crear la tarjeta (nombre y canción)");
    expect(sample(words, "takeConfigured")).toBe("Escribí el nombre que va en la tarjeta y, si querés, la canción o el número.");
    expect(sample(words, "retakeConsent")).toBe("Volver a crear la tarjeta");
    expect(sample(words, "retentionFooter")).toBe("Las imágenes de las tarjetas y los WhatsApp se conservan siete períodos de 24 horas después del cierre programado de la votación. Ese plazo es fijo. El nombre público se conserva con los resultados.");
    expect(sample(words, "purposeRehearsal")).toBe("Ensayo: solo participaciones ficticias o tuyas.");
    expect(sample(words, "deliveryNotice")).toBe("El enlace abre WhatsApp con el mensaje listo, pero no adjunta la tarjeta: descargala y adjuntala vos. Abrir WhatsApp no marca nada como entregado; eso lo decidís vos al terminar.");
  });
  it("never rewrites what a person typed: a category called «Foto del año» keeps its name inside the sentence", () => {
    expect(sample(words, "newEntry", "Foto del año")).toBe("Nueva participación · Foto del año");
    expect(sample(photo, "newEntry", "Foto del año")).toBe("Nueva candidatura · Foto del año");
    expect(sample(words, "openConfirm", 2)).toBe("Se abre la votación con 2 participaciones. A partir de ese momento no se pueden inscribir más personas, cambiar tarjetas ni agregar participaciones.");
    expect(sample(words, "readyHead", 3, 2)).toBe("3 participaciones listas · 2 por completar");
    expect(sample(words, "incompleteMany", 3)).toBe("Faltan completar 3 participaciones.");
  });
  it("the step labels, the readiness reasons and the error messages follow", () => {
    const e = { selfRegistered: true, association: "CONFIRMED", media: "NONE" };
    expect(O.stationSteps(e, "PERFORMANCE").map((s) => s.label)).toEqual(["Verificar a la persona (nombre y categoría)", "Crear la tarjeta (nombre y canción)", "Consentimiento de la tarjeta", "Aprobar la tarjeta"]);
    // the media changes the words and NOTHING else: keys and states are the same
    expect(O.stationSteps(e, "PERFORMANCE").map(({ key, state }) => [key, state])).toEqual(O.stationSteps(e).map(({ key, state }) => [key, state]));
    expect(O.categoryReadiness({ opened: false, entries: [] }, "PERFORMANCE").reasons).toEqual(["Todavía no hay participaciones."]);
    const half = { entryId: "h", kind: "INDIVIDUAL", association: "CONFIRMED", media: "NONE", withdrawn: false, entryConsent: false, photoDecision: null };
    expect(O.categoryReadiness({ opened: false, entries: [half] }, "PERFORMANCE").reasons).toEqual(["Se necesitan al menos 2 participaciones.", "Falta completar 1 participación."]);
    expect(O.categoryReadiness({ opened: false, entries: [half, { ...half, entryId: "i" }] }, "PERFORMANCE").reasons).toEqual(["Faltan completar 2 participaciones."]);
    // the same entries, the same answer: only the sentences differ
    expect(O.categoryReadiness({ opened: false, entries: [half] }, "PERFORMANCE")).toMatchObject({ canOpen: false, ready: 0 });
    const codes = [...SOURCE.slice(SOURCE.indexOf("const MESSAGES = {"), SOURCE.indexOf("};", SOURCE.indexOf("const MESSAGES = {"))).matchAll(/^\s{4}([A-Z_]+): "/gm)].map((m) => m[1]);
    const offenders = codes.filter((code) => BANNED.test(O.describeError(code, "PERFORMANCE")));
    expect(offenders).toEqual([]);
    expect(codes.filter((code) => BANNED.test(O.describeError(code))).length).toBeGreaterThan(10); // control: the photograph messages do say them
    expect(O.describeError("PHOTO_INVALID", "PERFORMANCE")).toBe("La tarjeta no sirve. Creá otra.");
    expect(O.describeError("PHOTO_REQUIRED", "PERFORMANCE")).toBe("Primero hay que crear la tarjeta.");
    expect(O.describeError("ALREADY_CANDIDATE", "PERFORMANCE")).toBe("Esa persona ya tiene una participación en el concurso.");
    expect(O.describeError("PHOTO_CHANGED", "PERFORMANCE")).toMatch(/^La tarjeta vigente cambió/);
    expect(O.describeError("NO_SUCH_CODE", "PERFORMANCE")).toBe("No se pudo completar la acción. Intentalo de nuevo.");
  });
});

describe("the card form's own words", () => {
  it("are complete, frozen, in plain Spanish with voseo, and free of photographs", () => {
    const required = ["nameLabel", "nameHelp", "titleLabel", "titlePlaceholder", "titleHelp", "previewLabel", "previewAlt", "create", "redo", "redoNote", "redoOpen", "redoCancel", "renameLocked", "creating", "unsupported", "tooLarge", "loadingContest"];
    expect(Object.keys(O.CARD_WORDS).sort()).toEqual([...required].sort());
    expect(Object.isFrozen(O.CARD_WORDS)).toBe(true);
    for (const [key, text] of Object.entries(O.CARD_WORDS)) { expect(text.length, key).toBeGreaterThan(3); expect(text, key).not.toMatch(BANNED); expect(text, key).not.toMatch(/\b(tú|tienes|puedes|quieres|escribe)\b/i); }
    expect(O.CARD_WORDS.titleHelp).toContain("va solo en la imagen"); // says plainly that the song is not searchable text
    expect(O.CARD_WORDS.redoNote).toContain("hasta que la persona acepte el texto otra vez");
  });
});

describe("what counts as an image on an entry", () => {
  it("is there when the entry has a card or photograph that is not rejected or hidden", () => {
    for (const media of ["PENDING_CONSENT", "PENDING_REVIEW", "APPROVED"]) expect(O.hasImage({ media }), media).toBe(true);
    for (const media of ["NONE", "REJECTED", "HIDDEN"]) expect(O.hasImage({ media }), media).toBe(false);
    expect(O.hasImage(null)).toBe(false);
  });
});
