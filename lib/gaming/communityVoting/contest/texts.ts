import type { ContestEntryMedia } from "../rounds/types";
import { GALLERY_CONSENT_SHA256, GALLERY_CONSENT_TEXT, GALLERY_CONSENT_VERSION, PRELIMINARY_PROMPT, PROMO_CONSENT_SHA256, PROMO_CONSENT_TEXT, PROMO_CONSENT_VERSION, sha256Hex } from "../rounds/constants";
import { PRIZE_PROMISE } from "./categories";
import type { ContestFormat } from "./definitions";
import { DELIVERY_SHA256, DELIVERY_TEXT, DELIVERY_VERSION, REQUIREMENTS_SHA256, REQUIREMENTS_TEXT, REQUIREMENTS_VERSION, deliveryMessage } from "./registration";

/**
 * The texts a contest shows and the person accepts, by FORMAT. The legacy contest keeps its constants byte for byte (a test pins them). A configured
 * contest gets NEUTRAL texts: no venue, no event, no prize, no legal entity other than the product. They are DRAFTS for local rehearsal — their
 * versions say so — and the final wording is Product's and Legal's to approve before any real use: that approval is an explicit pending, not something
 * this file decides. The database keeps the version and the SHA-256 of whatever text was shown, so approving different wording is a NEW version.
 *
 * A contest whose entries are PERFORMANCES (a karaoke night, a talent show) has its OWN set of the same four statements: the person's entry is a CARD
 * (their public name and, if wanted, the title of the song or the act), never a photograph, and every sentence says so. Same rules as above: drafts,
 * versions in the `configured-` namespace the database requires, approval pending with Product and Legal.
 */

export interface VersionedText {
  version: string;
  text: string;
  sha256: string;
}

export interface ContestTexts {
  format: ContestFormat;
  /** What the entries of the contests that use this set are made of. The historical contest's, and the default configured contest's, are photographs. */
  entryMedia: ContestEntryMedia;
  requirements: VersionedText;
  whatsappDelivery: VersionedText;
  galleryConsent: VersionedText;
  promoConsent: VersionedText;
  /** What the voter is asked when a category carries no prompt of its own. */
  defaultPrompt: string;
  /** The only statement about prizes the legacy contract allows; a configured contest makes no promise about prizes. */
  prizePromise: { es: string; en: string } | null;
  deliveryMessage(input: { publicName: string | null; publicCode: string; ficheUrl: string; contestName: string | null }): string;
}

const versioned = (version: string, text: string): VersionedText => ({ version, text, sha256: sha256Hex(text) });

export const LEGACY_TEXTS: ContestTexts = {
  format: "LEGACY",
  entryMedia: "PHOTO",
  requirements: { version: REQUIREMENTS_VERSION, text: REQUIREMENTS_TEXT, sha256: REQUIREMENTS_SHA256 },
  whatsappDelivery: { version: DELIVERY_VERSION, text: DELIVERY_TEXT, sha256: DELIVERY_SHA256 },
  galleryConsent: { version: GALLERY_CONSENT_VERSION, text: GALLERY_CONSENT_TEXT, sha256: GALLERY_CONSENT_SHA256 },
  promoConsent: { version: PROMO_CONSENT_VERSION, text: PROMO_CONSENT_TEXT, sha256: PROMO_CONSENT_SHA256 },
  defaultPrompt: PRELIMINARY_PROMPT,
  prizePromise: PRIZE_PROMISE,
  deliveryMessage: ({ publicName, publicCode, ficheUrl }) => deliveryMessage({ publicName, publicCode, ficheUrl }),
};

/** The retention each configured contest declares, in words: the same for every contest (it is fixed, not configured). */
const RETENTION_SENTENCE = "El plazo de conservación es de siete períodos de 24 horas desde el cierre programado de la votación del concurso, también para las fotos de ganadores.";

export const CONFIGURED_TEXTS: ContestTexts = {
  format: "CONFIGURED",
  entryMedia: "PHOTO",
  requirements: versioned(
    "configured-v1-requirements-draft",
    `Confirmo que soy mayor de edad y que quiero participar como concursante en este concurso. Participo una sola vez y en una sola categoría. Mi candidatura se hará pública solo después de que el equipo del concurso verifique en la estación mi nombre y mi categoría, tome mi fotografía y yo autorice que se muestre. Entiendo que no puedo votar por mi propia candidatura ni, si participo en un grupo, por mi grupo. Si registro un grupo, soy su representante y todas las personas que aparecen en la fotografía deben aceptar participar. URBANO Gaming administra las fotos y los WhatsApps del concurso. ${RETENTION_SENTENCE} El uso promocional es opcional y no amplía ese plazo.`
  ),
  whatsappDelivery: versioned(
    "configured-v1-whatsapp-delivery-draft",
    "Autorizo que el equipo del concurso me escriba a este número de WhatsApp, de forma manual y desde su propio WhatsApp, para enviarme mi fotografía, mi código y el enlace de mi candidatura. Esto no es una autorización de publicidad ni de marketing, y tampoco autoriza el uso de mi imagen: eso lo decido aparte, en la estación. Entiendo que este número no se usa para votar ni para identificarme."
  ),
  galleryConsent: versioned(
    "configured-v1-gallery-draft",
    "Confirmo que soy mayor de edad y que esta fotografía me representa. Autorizo que se muestre en la galería pública y en las pantallas de la votación de este concurso, durante el concurso. Entiendo que puedo retirarme en cualquier momento y que, si lo pido, mi fotografía dejará de mostrarse. Entiendo que mi fotografía se conserva siete períodos de 24 horas desde el cierre programado de la votación. Puedo competir sin autorizar ningún uso promocional."
  ),
  promoConsent: versioned(
    "configured-v1-promo-draft",
    "De forma opcional, autorizo a URBANO Gaming a usar esta fotografía en comunicaciones promocionales fuera del concurso. Puedo negarme sin que eso afecte mi participación, y puedo retirar esta autorización más adelante."
  ),
  defaultPrompt: "Elegí tu favorito. Podés cambiar tu voto hasta que cierre la votación.",
  prizePromise: null,
  deliveryMessage: ({ publicName, publicCode, ficheUrl, contestName }) =>
    `${publicName ? `Hola ${publicName}` : "Hola"}, te escribimos del concurso${contestName ? ` ${contestName}` : ""}. Tu código de candidatura es ${publicCode}. Aquí está tu ficha: ${ficheUrl}`,
};

/**
 * The retention sentence of a performance contest. The seven periods erase what the database erases — the IMAGE of the card (which is also where the
 * title of the song lives) and the WhatsApp numbers — and nothing else: the public name stays with the result. So this sentence, and every sentence of
 * the performance texts, speaks of the image and never promises that a name or a title is erased.
 */
const PERFORMANCE_RETENTION_SENTENCE = "El plazo de conservación es de siete períodos de 24 horas desde el cierre programado de la votación del concurso, también para las tarjetas de ganadores.";

/** DRAFT texts of a configured contest whose entries are performances. Nothing in them says photo, photograph or picture: the entry is a card. */
export const PERFORMANCE_TEXTS: ContestTexts = {
  format: "CONFIGURED",
  entryMedia: "PERFORMANCE",
  requirements: versioned(
    "configured-v1-performance-requirements-draft",
    `Confirmo que soy mayor de edad y que quiero participar como concursante en este concurso. Participo una sola vez y en una sola categoría. Mi participación se hará pública solo después de que el equipo del concurso verifique en la estación mi nombre y mi categoría, cree la tarjeta con la que me presento y yo autorice que se muestre. Entiendo que no puedo votar por mi propia participación ni, si participo en un grupo, por mi grupo. Si registro un grupo, soy su representante y todas las personas que forman parte del grupo deben aceptar participar. URBANO Gaming administra las tarjetas y los WhatsApps del concurso. ${PERFORMANCE_RETENTION_SENTENCE} El uso promocional es opcional y no amplía ese plazo.`
  ),
  whatsappDelivery: versioned(
    "configured-v1-performance-whatsapp-delivery-draft",
    "Autorizo que el equipo del concurso me escriba a este número de WhatsApp, de forma manual y desde su propio WhatsApp, para enviarme mi tarjeta, mi código y el enlace de mi participación. Esto no es una autorización de publicidad ni de marketing, y tampoco autoriza el uso de mi tarjeta fuera del concurso: eso lo decido aparte, en la estación. Entiendo que este número no se usa para votar ni para identificarme."
  ),
  galleryConsent: versioned(
    "configured-v1-performance-gallery-draft",
    "Confirmo que soy mayor de edad y que esta tarjeta me representa: lleva el nombre público con el que participo y, si quise, el título de mi canción o de mi número. Autorizo que se muestre en la galería pública y en las pantallas de la votación de este concurso, durante el concurso. Entiendo que puedo retirarme en cualquier momento y que, si lo pido, mi tarjeta dejará de mostrarse. Entiendo que la imagen de mi tarjeta se conserva siete períodos de 24 horas desde el cierre programado de la votación. Puedo competir sin autorizar ningún uso promocional."
  ),
  promoConsent: versioned(
    "configured-v1-performance-promo-draft",
    "De forma opcional, autorizo a URBANO Gaming a usar esta tarjeta en comunicaciones promocionales fuera del concurso. Puedo negarme sin que eso afecte mi participación, y puedo retirar esta autorización más adelante."
  ),
  defaultPrompt: "Elegí la participación que más te gustó. Podés cambiar tu voto hasta que cierre la votación.",
  prizePromise: null,
  deliveryMessage: ({ publicName, publicCode, ficheUrl, contestName }) =>
    `${publicName ? `Hola ${publicName}` : "Hola"}, te escribimos del concurso${contestName ? ` ${contestName}` : ""}. Tu código de participación es ${publicCode}. Aquí está tu ficha: ${ficheUrl}`,
};

/** Every set a request may present, in the order they are tried. */
export const ALL_TEXT_SETS: readonly ContestTexts[] = [LEGACY_TEXTS, CONFIGURED_TEXTS, PERFORMANCE_TEXTS];

/**
 * The texts of a contest: by its format and, for a configured one, by what its entries are made of (absent = photographs). The historical contest is
 * always photographs, whatever is passed.
 */
export function textsFor(format: ContestFormat, entryMedia: ContestEntryMedia = "PHOTO"): ContestTexts {
  if (format !== "CONFIGURED") return LEGACY_TEXTS;
  return entryMedia === "PERFORMANCE" ? PERFORMANCE_TEXTS : CONFIGURED_TEXTS;
}
