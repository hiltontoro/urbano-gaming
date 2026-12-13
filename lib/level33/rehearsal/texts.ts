/**
 * PROVISIONAL texts for the local rehearsal only, in Spanish.
 *
 * Nobody has reviewed these and the founder has not set the tone yet
 * (Product/Level_33_Experience.md, OP-6 and OP-9). They exist so a
 * rehearsal on one machine has something to read. They are deliberately
 * mild, cycle over the card identifiers, and must be replaced by the real
 * story pack before anything is shown to players outside a rehearsal.
 */

const number = (id: string): number => Number((id.match(/(\d+)$/) ?? ["0", "0"])[1]);
const cycle = (list: readonly string[], id: string): string => list[(Math.max(1, number(id)) - 1) % list.length];

const TRUTHS = [
  "¿Cuál fue tu peor corte de pelo?",
  "¿Qué canción te da pena admitir que te gusta?",
  "¿Cuál es la excusa más mala que has dado para llegar tarde?",
  "¿Qué comida finges que te gusta por educación?",
  "¿Cuál es tu talento más inútil?",
  "¿Qué apodo tuyo no quieres que vuelva?",
];
const DARES = [
  "Habla con acento de narrador de fútbol hasta tu próximo turno.",
  "Imita a alguien de la mesa hasta que adivinen quién es.",
  "Canta el coro de la última canción que escuchaste.",
  "Di el abecedario al revés lo más lejos que llegues.",
  "Haz tu mejor paso de baile durante diez segundos.",
  "Cuenta un chiste; si nadie se ríe, cuenta otro.",
];
const ADULT_TRUTHS = ["Responde o toma un trago: ¿cuál es tu peor mensaje enviado de madrugada? (Sustituto: un vaso de agua.)"];
const ADULT_DARES = ["Toma un trago, o elige a alguien que lo tome contigo. (Sustituto: un vaso de agua.)"];

export function truthOrDareText(cardId: string): string {
  if (cardId.startsWith("TA")) return cycle(ADULT_TRUTHS, cardId);
  if (cardId.startsWith("DA")) return cycle(ADULT_DARES, cardId);
  return cardId.startsWith("T") ? cycle(TRUTHS, cardId) : cycle(DARES, cardId);
}

const CHOICES: Record<string, [string, string]> = {
  CH01: ["Seguro: +1", "Moneda al aire: +4 o −2"],
  CH02: ["Seguro: +2", "Una de tres: +8, si no −1"],
  CH03: ["Seguro: +1", "Una de cuatro: +10, si no −2"],
};
export const choiceText = (cardId: string): [string, string] => CHOICES[cardId] ?? ["Opción 1", "Opción 2"];

const SECTOR_POINTS: Record<string, string> = { TWO_A: "2", FIVE: "5", TWO_B: "2", ONE_A: "1", THREE: "3", ONE_B: "1", TWO_C: "2" };
/** Sector ids are "G_…" on the lucky wheel and "B_…" on the bad one. */
export const sectorText = (sectorId: string): string => {
  const points = SECTOR_POINTS[sectorId.slice(2)];
  return points ? (sectorId.startsWith("B_") ? "−" : "+") + points : sectorId;
};

const CHALLENGE_NAMES: Record<string, string> = {
  "P-01": "Chiste exprés",
  "P-02": "La excusa",
  "P-03": "Ponle nombre",
  "P-06": "Mayoría",
  "P-07": "Más probable",
  "P-09": "El número solitario",
  "P-10": "Asegurar o arriesgar",
  "P-11": "Para el reloj",
  "P-14": "Mates relámpago",
  "P-15": "Verdadero o falso",
};
export const challengeName = (id: string): string => CHALLENGE_NAMES[id] ?? id;

const PROMPTS: Record<string, readonly string[]> = {
  "P-01": ["Escribe el peor chiste sobre ascensores.", "Escribe un chiste sobre lunes.", "Escribe un chiste sobre el wifi."],
  "P-02": ["Llegaste dos horas tarde a tu propio cumpleaños. ¿Tu excusa?", "Te comiste el pastel de otro. ¿Tu excusa?", "No contestaste el grupo en una semana. ¿Tu excusa?"],
  "P-03": ["Ponle nombre a un perro que solo ladra los domingos.", "Ponle nombre a una banda de tíos que tocan en bodas.", "Ponle nombre a un restaurante que solo vende sopa."],
  "P-06": ["¿La mejor hora para irse de una fiesta?", "¿Qué se acaba primero en una reunión?", "¿El mejor día de la semana?"],
  "P-07": ["¿Quién es más probable que llegue primero a una fiesta?", "¿Quién es más probable que se quede dormido viendo una película?", "¿Quién es más probable que pierda las llaves hoy?"],
  "P-09": ["Elige un número del 1 al 10. Gana el más bajo que nadie más eligió."],
  "P-10": ["Seguro (+3) o arriesgado (+10 si pocos arriesgan, −5 si muchos)."],
  "P-11": ["Para el reloj justo en 5 segundos. El número se esconde tras el primero."],
};
const OPTIONS: Record<string, readonly string[][]> = {
  "P-06": [["Antes de las 12", "A las 2", "Cuando cierren", "Nunca"], ["El hielo", "La música", "La comida", "La paciencia"], ["Viernes", "Sábado", "Domingo", "Jueves"]],
};
export function promptText(challengeId: string, promptId: string | null): string {
  const list = PROMPTS[challengeId];
  return list && promptId ? cycle(list, promptId) : "";
}
export function promptOptions(challengeId: string, promptId: string | null, count: number): string[] {
  const sets = OPTIONS[challengeId];
  const set = sets && promptId ? sets[(Math.max(1, number(promptId)) - 1) % sets.length] : [];
  return Array.from({ length: count }, (_, i) => set[i] ?? `Opción ${i + 1}`);
}

// The catalog's placeholder answers alternate: odd statements are true, even ones false.
const TRUE_STATEMENTS = ["Un pulpo tiene tres corazones.", "Honduras tiene costa en dos océanos.", "El sol es una estrella.", "Las abejas pueden reconocer caras."];
const FALSE_STATEMENTS = ["Un año tiene 400 días.", "Los pingüinos viven en el Polo Norte.", "El agua hierve a 50 grados al nivel del mar.", "Los murciélagos son aves."];
export function statementText(promptId: string): string {
  const n = Math.max(1, number(promptId));
  const list = n % 2 === 1 ? TRUE_STATEMENTS : FALSE_STATEMENTS;
  return list[Math.floor((n - 1) / 2) % list.length];
}

const TABLE_DECREES = [
  "La IA decreta: quien lleve algo negro se pone de pie y hace una reverencia.",
  "La IA decreta: quien llegó de último cuenta cómo estuvo su día en diez palabras.",
  "La IA decreta: quien use lentes elige una canción para la próxima ronda.",
  "La IA decreta: todos cambian de asiento con la persona de su derecha.",
];
const ADULT_DECREES = ["La IA decreta: quien lleve algo negro toma un trago. (Sustituto: un vaso de agua.)", "La IA decreta: brindis general. (Sustituto: con agua.)"];
const SERVER_DECREES: Record<string, string> = {
  LAST_PLACE: "La IA se apiada de quien va de último.",
  LEADER: "La IA le baja los humos a quien va ganando.",
  MOST_CENTER: "La IA premia a quien más ha caído en el Centro.",
  LAST_CHALLENGE_WINNER: "La IA felicita a quien ganó la prueba.",
  FIRST_IN_ORDER: "La IA premia a quien abre cada ronda.",
  LAST_IN_ORDER: "La IA compensa a quien juega de último.",
};
export function decreeText(id: string, criterion: string, adult: boolean): string {
  if (criterion !== "TABLE") return SERVER_DECREES[criterion] ?? "La IA ha decretado.";
  return adult ? cycle(ADULT_DECREES, id) : cycle(TABLE_DECREES, id);
}

const AWARDS: Record<string, string> = {
  MOST_STEPS: "Más pasos caminados",
  MOST_CHALLENGES: "Más pruebas ganadas",
  MOST_TRUTH_OR_DARE: "Más Verdad o reto cumplidos",
  MOST_DUELS: "Más duelos ganados",
};
export const awardText = (id: string): string => AWARDS[id] ?? id;
