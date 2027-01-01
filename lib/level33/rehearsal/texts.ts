/**
 * PROVISIONAL texts for the local rehearsal only, in Spanish.
 *
 * Nobody has reviewed these and the founder has not set the tone yet
 * (Product/Level_33_Experience.md, OP-6 and OP-9). They exist so a
 * rehearsal on one machine has something to read. They are deliberately
 * mild, cycle over the card identifiers, and must be replaced by the real
 * story pack before anything is shown to players outside a rehearsal.
 */

import { STANDARD_CONTENT, wheelFor } from "../content";

const number = (id: string): number => Number((id.match(/(\d+)$/) ?? ["0", "0"])[1]);
const cycle = (list: readonly string[], id: string): string => list[(Math.max(1, number(id)) - 1) % list.length];

// By level of spice: 1 mild, 2 cheeky, 3 bold. A card's level follows its number.
const TRUTHS: readonly (readonly string[])[] = [
  [
    "¿Cuál fue tu peor corte de pelo?", "¿Qué canción te da pena admitir que te gusta?", "¿Cuál es la excusa más mala que has dado para llegar tarde?",
    "¿Qué comida fingís que te gusta por educación?", "¿Cuál es tu talento más inútil?", "¿Qué apodo tuyo no querés que vuelva?",
    "¿Cuál es tu compra más innecesaria?", "¿A qué le tenés un miedo ridículo?", "¿Cuál fue tu fase más vergonzosa?", "¿Qué es lo último que buscaste en tu teléfono?",
  ],
  [
    "¿Quién de la mesa sería tu peor compañero de viaje y por qué?", "¿Has fingido estar ocupado para no salir con alguien de aquí?", "¿Cuál ha sido tu peor cita?",
    "¿A quién has stalkeado esta semana?", "¿Qué mensaje mandaste y quisiste borrar al instante?", "¿Cuál es la mentira más grande que te han creído?",
    "¿Qué es lo más vergonzoso que te ha pasado con la persona que te gustaba?", "¿Cuál es tu red flag?", "¿Has visto a escondidas el teléfono de alguien?", "¿De qué te arrepentís de una noche de fiesta?",
  ],
  [
    "¿Con quién de la mesa tendrías una cita?", "¿Cuál es la historia de tu peor beso?", "¿A quién de tus ex le contestarías hoy a las 2 de la mañana?",
    "¿Cuál es el lugar más raro donde te has besado con alguien?", "¿Has tenido algo con alguien que aquí conocen? Decí solo sí o no, y da una pista.", "¿Qué es lo primero que te atrae de alguien, sin contestar políticamente correcto?",
    "¿Cuál es la locura más grande que has hecho por alguien que te gustaba?", "¿Quién de la mesa creés que besa mejor?", "¿Has salido con dos personas a la vez?", "¿Cuál es tu mayor secreto de una noche de fiesta que ya se puede contar?",
  ],
];
const DARES: readonly (readonly string[])[] = [
  [
    "Hablá con voz de narrador de fútbol hasta tu próximo turno.", "Imitá a alguien de la mesa hasta que adivinen quién es.", "Cantá el coro de la última canción que escuchaste.",
    "Decí el abecedario al revés lo más lejos que llegues.", "Hacé tu mejor paso de baile durante diez segundos.", "Contá un chiste; si nadie se ríe, contá otro.",
    "Hacé tu mejor imitación de un animal.", "Hablá sin usar la letra «a» hasta tu próximo turno.", "Posá como modelo y dejá que te tomen una foto.", "Vendé tu zapato como si fuera un producto de lujo.",
  ],
  [
    "Enseñá la última foto de tu galería.", "Dejá que el grupo elija tu foto de perfil por cinco minutos.", "Leé en voz alta tu último mensaje enviado.",
    "Mostrá tus últimas tres búsquedas.", "Hacé una declaración de amor dramática a un objeto de la mesa.", "Dejá que alguien escriba una historia tuya; vos decidís si se publica.",
    "Imitá cómo coqueteás en una fiesta.", "Bailá sin música durante veinte segundos.", "Contá quién de la mesa te cayó mal al principio.", "Mandá un audio cantando a un grupo que vos elijas.",
  ],
  [
    "Decile tu mejor frase de ligue a la persona de tu derecha.", "Mirá a los ojos a quien vos elijas durante veinte segundos sin reírte.", "Decile a cada persona qué es lo más atractivo que tiene.",
    "Hacé tu baile más sensual durante quince segundos.", "Actuá cómo le pedirías un beso a alguien que te encanta.", "Dejá que el grupo lea tu último emoji enviado y explicá a quién y por qué.",
    "Elegí a alguien y servile algo de tomar como si fuera tu cita.", "Describí tu cita ideal con alguien de la mesa, sin decir quién.", "Susurrá un piropo a quien vos elijas.", "Ordená a la mesa de quién tendría más éxito ligando esta noche.",
  ],
];
const ADULT_TRUTHS: readonly (readonly string[])[] = [
  ["Contestá o tomá un trago: ¿cuál fue tu peor borrachera?", "Contestá o tomá un trago: ¿qué has hecho después de tomar que no harías hoy?"],
  ["Contestá o tomá un trago: ¿cuál es tu peor mensaje de madrugada?", "Contestá o tomá un trago: ¿a quién de aquí le mentiste hace poco?"],
  ["Contestá o tomá dos tragos: ¿con quién de la mesa te irías a una isla una semana?", "Contestá o tomá dos tragos: ¿cuál es tu historia más atrevida que se pueda contar?"],
];
const ADULT_DARES: readonly (readonly string[])[] = [
  ["Tomá un trago sin usar las manos.", "Brindá con un discurso solemne y tomá un trago."],
  ["Tomá un trago, o elegí a alguien que lo tome con vos.", "Dejá que la persona de tu izquierda te prepare un trago y probalo."],
  ["Brindá entrelazando el brazo con quien vos elijas.", "Tomá un trago cada vez que alguien diga tu nombre hasta tu próximo turno."],
];

export function truthOrDareText(cardId: string): string {
  const adult = cardId.startsWith("TA") || cardId.startsWith("DA");
  const deck = cardId.startsWith("T") ? (adult ? ADULT_TRUTHS : TRUTHS) : adult ? ADULT_DARES : DARES;
  const n = Math.max(1, number(cardId)) - 1;
  const list = deck[n % 3];
  const text = list[Math.floor(n / 3) % list.length];
  return adult ? text + " (Sin alcohol: hacelo con agua.)" : text;
}

const CHOICES: Record<string, [string, string]> = {
  CH01: ["Seguro: +1", "Moneda al aire: +4 o −2"],
  CH02: ["Seguro: +2", "Una de tres: +8, si no −1"],
  CH03: ["Seguro: +1", "Una de cuatro: +10, si no −2"],
};
export const choiceText = (cardId: string): [string, string] => CHOICES[cardId] ?? ["Opción 1", "Opción 2"];

/** Sector ids are "G_01"… on the lucky wheel and "B_01"… on the bad one. */
export const sectorText = (sectorId: string, adultMode = false): string => {
  const sector = wheelFor([...STANDARD_CONTENT.roulette.GOOD, ...STANDARD_CONTENT.roulette.BAD], adultMode).find((s) => s.id === sectorId);
  if (!sector) return sectorId;
  if (sector.drink) return sector.drink === "TAKE" ? "🥃 Te toca un shot" : "🥃 Elegí quién toma";
  if (sector.points === 0) return "0 · te salvaste";
  return (sector.points > 0 ? "+" : "−") + Math.abs(sector.points);
};

const CHALLENGE_NAMES: Record<string, string> = {
  "P-01": "Chiste exprés",
  "P-02": "La excusa",
  "P-03": "Ponele nombre",
  "P-19": "Dibujalo",
  "P-20": "Pintale a la selfie",
  "P-21": "Frase para la selfie",
  "P-22": "Selfie en pose",
  "P-06": "Mayoría",
  "P-07": "Más probable",
  "P-09": "El número solitario",
  "P-10": "Asegurar o arriesgar",
  "P-11": "Pará el reloj",
  "P-14": "Preguntas rápidas",
  "P-15": "Verdadero o falso",
};
export const challengeName = (id: string): string => CHALLENGE_NAMES[id] ?? id;

const PROMPTS: Record<string, readonly string[]> = {
  "P-19": ["La torre Eiffel", "Un volcán en erupción", "Un gato", "Una pizza", "Un cohete", "Una palmera en la playa"],
  "P-20": [
    "El mejor peinado", "Convertile en villano de película", "El mejor bigote", "El sombrero más épico", "Vestile de superhéroe", "Maquillaje de gala",
    "El tatuaje más atrevido", "Vestile para una cita muy atrevida", "Cubrile de besos: la noche fue intensa",
  ],
  "P-21": [
    "El titular de su portada de revista", "Cartel de «Se busca»: ¿cuál es su delito?", "¿Qué está pensando?", "Sale en un anuncio: ¿qué vende?", "Lo que le acaba de decir a su jefe",
    "Ponele una frase picante", "Su biografía para una app de citas, sin censura", "El mensaje que manda a las 3 de la mañana",
  ],
  "P-22": [
    "Cara de «me escribió mi ex»", "Tu mejor pose de portada", "La cara más dramática", "Cara de «yo no fui»",
    "La cara más seductora", "El mejor beso a la cámara",
  ],
  "P-01": ["Escribí el peor chiste sobre ascensores.", "Escribí un chiste sobre lunes.", "Escribí un chiste sobre el wifi."],
  "P-02": ["Llegaste dos horas tarde a tu propio cumpleaños. ¿Tu excusa?", "Te comiste el pastel de otro. ¿Tu excusa?", "No contestaste el grupo en una semana. ¿Tu excusa?"],
  "P-03": ["Ponele nombre a un perro que solo ladra los domingos.", "Ponele nombre a una banda de tíos que tocan en bodas.", "Ponele nombre a un restaurante que solo vende sopa."],
  "P-06": ["¿La mejor hora para irse de una fiesta?", "¿Qué se acaba primero en una reunión?", "¿El mejor día de la semana?"],
  "P-07": ["¿Quién es más probable que llegue primero a una fiesta?", "¿Quién es más probable que se quede dormido viendo una película?", "¿Quién es más probable que pierda las llaves hoy?"],
  "P-09": ["Elegí un número del 1 al 10. Gana el más bajo que nadie más eligió."],
  "P-10": ["Seguro (+3) o arriesgado (+10 si pocos arriesgan, −5 si muchos)."],
  "P-11": ["Pará el reloj justo en 5 segundos. El número se esconde tras el primero."],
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

// The first option of each question is the right one.
const QUESTIONS: readonly (readonly [string, string, string, string, string])[] = [
  ["¿Cuál es el planeta más grande del sistema solar?", "Júpiter", "Saturno", "Neptuno", "La Tierra"],
  ["¿Cuántos jugadores tiene un equipo de fútbol en la cancha?", "11", "10", "9", "12"],
  ["¿Cuál es la capital de Australia?", "Canberra", "Sídney", "Melbourne", "Perth"],
  ["¿Qué gas toman las plantas para hacer fotosíntesis?", "Dióxido de carbono", "Oxígeno", "Nitrógeno", "Helio"],
  ["¿En qué país está Machu Picchu?", "Perú", "México", "Bolivia", "Chile"],
  ["¿Cuántos lados tiene un hexágono?", "6", "5", "7", "8"],
  ["¿Cuál es el océano más grande?", "Pacífico", "Atlántico", "Índico", "Ártico"],
  ["¿Quién pintó la Mona Lisa?", "Leonardo da Vinci", "Miguel Ángel", "Rafael", "Picasso"],
  ["¿Qué río pasa por París?", "El Sena", "El Támesis", "El Danubio", "El Tíber"],
  ["¿Cuál es el animal más grande del mundo?", "La ballena azul", "El elefante africano", "La jirafa", "El tiburón ballena"],
  ["¿Cuál es el símbolo químico del oro?", "Au", "Ag", "Or", "Go"],
  ["¿En qué año llegó el ser humano a la Luna?", "1969", "1959", "1975", "1981"],
  ["¿Cuál es la moneda de Japón?", "El yen", "El won", "El yuan", "El baht"],
  ["¿Cuántos huesos tiene un adulto, más o menos?", "206", "106", "306", "406"],
  ["¿Qué país tiene forma de bota?", "Italia", "Grecia", "España", "Portugal"],
  ["¿Cuál es la capital de Canadá?", "Ottawa", "Toronto", "Montreal", "Vancouver"],
  ["¿Cada cuántos años se juega el Mundial de fútbol?", "4", "2", "3", "5"],
  ["¿Qué instrumento tiene teclas blancas y negras?", "El piano", "El violín", "La flauta", "El tambor"],
  ["¿Cuál es el país más grande del mundo en territorio?", "Rusia", "Canadá", "China", "Estados Unidos"],
  ["¿De qué fruta se hace principalmente el guacamole?", "Aguacate", "Mango", "Pera", "Papaya"],
  ["Si hoy es martes, ¿qué día será en 10 días?", "Viernes", "Jueves", "Sábado", "Lunes"],
  ["¿Qué pesa más: un kilo de plumas o un kilo de piedras?", "Pesan igual", "Las piedras", "Las plumas", "Depende del tamaño"],
  ["¿Qué número sigue: 2, 4, 8, 16…?", "32", "24", "18", "20"],
  ["En una carrera rebasás al segundo. ¿En qué lugar quedás?", "Segundo", "Primero", "Tercero", "Último"],
  ["Un papá tiene 5 hijas y cada hija tiene un hermano. ¿Cuántos hijos tiene en total?", "6", "10", "5", "11"],
  ["Hay 3 manzanas y vos te llevás 2. ¿Cuántas tenés vos?", "2", "1", "3", "5"],
  ["¿Cuántos meses del año tienen al menos 28 días?", "12", "1", "2", "11"],
  ["¿Cuál no va con los demás?", "Zanahoria", "Manzana", "Banano", "Uva"],
  ["5 máquinas hacen 5 piezas en 5 minutos. ¿Cuánto tardan 100 máquinas en hacer 100 piezas?", "5 minutos", "100 minutos", "20 minutos", "1 minuto"],
  ["Ana es más alta que Beto y Beto más alto que Caro. ¿Quién mide menos?", "Caro", "Ana", "Beto", "No se puede saber"],
  ["¿Qué número sigue: 1, 1, 2, 3, 5…?", "8", "7", "6", "10"],
  ["¿Qué se moja mientras seca?", "La toalla", "El sol", "El viento", "El fuego"],
  ["¿Cuánto es 17 + 26?", "43", "41", "33", "53"],
  ["¿Cuánto es el 15 % de 200?", "30", "15", "20", "35"],
  ["¿Cuánto es 7 × 8?", "56", "54", "48", "64"],
  ["¿Cuánto es la mitad de la mitad de 100?", "25", "50", "10", "20"],
  ["Una cuenta de 60 entre 4 personas. ¿Cuánto paga cada una?", "15", "12", "16", "20"],
  ["¿Cuánto es el doble de 38?", "76", "66", "78", "86"],
  ["¿Cuánto es 100 − 37?", "63", "73", "67", "53"],
  ["¿Cuánto es 12 × 12?", "144", "124", "154", "132"],
  ["¿Cuánto es 9 + 9 × 0?", "9", "0", "18", "81"],
  ["¿Cuánto es 30 dividido entre un medio, más 10?", "70", "25", "40", "20"],
  ["3 entradas de 12 y pagás con 50. ¿Cuánto te devuelven?", "14", "12", "16", "24"],
  ["¿Cuántos minutos son dos horas y media?", "150", "120", "180", "130"],
  // Honduras (Q-45 to Q-60)
  ["¿Cuál es la capital de Honduras?", "Tegucigalpa", "San Pedro Sula", "Comayagua", "La Ceiba"],
  ["¿Cómo se llama la moneda de Honduras?", "Lempira", "Quetzal", "Colón", "Córdoba"],
  ["¿Cuál es el ave nacional de Honduras?", "La guara roja", "El tucán", "El quetzal", "El zopilote"],
  ["¿Cuál es el árbol nacional de Honduras?", "El pino", "La ceiba", "El roble", "La caoba"],
  ["¿Cuál es la flor nacional de Honduras?", "La orquídea", "La rosa", "La flor de izote", "El girasol"],
  ["¿En qué departamento están las ruinas de Copán?", "Copán", "Lempira", "Comayagua", "Olancho"],
  ["¿Cuántos departamentos tiene Honduras?", "18", "14", "22", "16"],
  ["¿En qué año se independizó Honduras de España?", "1821", "1810", "1838", "1900"],
  ["¿Cuál es el lago natural más grande de Honduras?", "El lago de Yojoa", "La laguna de Caratasca", "El lago de Ilopango", "El lago Atitlán"],
  ["¿Cuál es el departamento más grande de Honduras?", "Olancho", "Gracias a Dios", "Cortés", "Yoro"],
  ["¿Cuál es la isla más grande de las Islas de la Bahía?", "Roatán", "Utila", "Guanaja", "Cayo Cochino"],
  ["¿Cuántas estrellas tiene la bandera de Honduras?", "5", "3", "6", "1"],
  ["¿En qué ciudad nació Francisco Morazán?", "Tegucigalpa", "Comayagua", "Gracias", "Choluteca"],
  ["¿Qué plato lleva tortilla de harina, frijoles y mantequilla?", "La baleada", "La pupusa", "El gallo pinto", "El tamal"],
  ["¿En qué departamento está Puerto Cortés?", "Cortés", "Atlántida", "Colón", "Valle"],
  ["¿Qué océano o mar baña la costa norte de Honduras?", "El mar Caribe", "El océano Pacífico", "El mar Mediterráneo", "El océano Índico"],
  // Fútbol (Q-61 to Q-76)
  ["¿Qué selección ganó el Mundial de 2022?", "Argentina", "Francia", "Brasil", "Croacia"],
  ["¿Qué selección ganó el Mundial de 2018?", "Francia", "Croacia", "Alemania", "Bélgica"],
  ["¿Qué selección ganó el Mundial de 2014?", "Alemania", "Argentina", "Brasil", "Países Bajos"],
  ["¿Qué selección ganó el Mundial de 2010?", "España", "Países Bajos", "Uruguay", "Italia"],
  ["¿Qué selección ha ganado más Mundiales masculinos?", "Brasil", "Alemania", "Italia", "Argentina"],
  ["¿Dónde se jugó el primer Mundial, en 1930?", "Uruguay", "Italia", "Brasil", "Francia"],
  ["¿A cuántos metros de la portería se cobra un penal?", "11", "9", "12", "16"],
  ["¿Cuántos minutos dura un partido sin contar el añadido?", "90", "80", "100", "70"],
  ["¿En qué Mundial jugó Honduras por primera vez?", "España 1982", "México 1986", "Italia 1990", "Sudáfrica 2010"],
  ["¿Cómo se llama el estadio del Real Madrid?", "Santiago Bernabéu", "Camp Nou", "Metropolitano", "Mestalla"],
  ["¿En qué país nació Lionel Messi?", "Argentina", "España", "Uruguay", "Italia"],
  ["¿En qué país nació Cristiano Ronaldo?", "Portugal", "Brasil", "España", "Francia"],
  ["¿Con qué tarjeta se expulsa a un jugador?", "Roja", "Amarilla", "Azul", "Negra"],
  ["¿A qué selección le hizo Maradona «la mano de Dios»?", "Inglaterra", "Alemania", "Bélgica", "Italia"],
  ["¿Cuántos cuartos de círculo de esquina tiene una cancha?", "4", "2", "6", "8"],
  ["¿Qué jugador puede usar las manos dentro de su área?", "El portero", "El capitán", "El defensa central", "Ninguno"],
  // Cine y música (Q-77 to Q-92)
  ["¿Quién dirigió la película «Titanic»?", "James Cameron", "Steven Spielberg", "George Lucas", "Tim Burton"],
  ["¿Quién escribió los libros de Harry Potter?", "J. K. Rowling", "Stephenie Meyer", "J. R. R. Tolkien", "Suzanne Collins"],
  ["¿A quién le dicen el Rey del Pop?", "Michael Jackson", "Elvis Presley", "Prince", "Freddie Mercury"],
  ["¿Cómo se llama el vaquero de «Toy Story»?", "Woody", "Buzz", "Andy", "Rex"],
  ["¿Cómo se llama el león protagonista de «El rey león»?", "Simba", "Mufasa", "Scar", "Nala"],
  ["¿De qué país es Shakira?", "Colombia", "México", "España", "Venezuela"],
  ["¿De dónde es Bad Bunny?", "Puerto Rico", "Cuba", "República Dominicana", "Panamá"],
  ["¿Cuántas cuerdas tiene una guitarra clásica?", "6", "4", "5", "8"],
  ["¿Cuál es el nombre real de Spider-Man en la historia original?", "Peter Parker", "Bruce Wayne", "Clark Kent", "Tony Stark"],
  ["¿Qué animal acompaña a Shrek y no para de hablar?", "Un burro", "Un gato", "Un caballo", "Un perro"],
  ["¿En qué película aparece la frase «Hakuna matata»?", "El rey león", "Tarzán", "Madagascar", "El libro de la selva"],
  ["¿Qué banda tenía como cantante a Freddie Mercury?", "Queen", "The Beatles", "Kiss", "The Rolling Stones"],
  ["¿De qué ciudad era la banda The Beatles?", "Liverpool", "Londres", "Mánchester", "Dublín"],
  ["¿Cómo se llama el muñeco de nieve de «Frozen»?", "Olaf", "Sven", "Kristoff", "Hans"],
  ["¿Qué superhéroe vive en Ciudad Gótica?", "Batman", "Superman", "Flash", "Thor"],
  ["¿Cuántas películas principales tiene la saga «El señor de los anillos»?", "3", "2", "4", "7"],
];

/** "M-x-7-8" is seven times eight; the wrong answers sit close enough to make it worth working out. */
function mathText(id: string, order: readonly number[]): { text: string; options: string[] } {
  const [, op, first, second] = id.split("-");
  const a = Number(first);
  const b = Number(second);
  const right = op === "a" ? a + b : op === "s" ? a - b : a * b;
  const near = [[10, -1, 2], [-10, 1, -2], [1, -1, 10]][(a + b) % 3];
  const options = [right, ...near.map((n) => right + n)].map(String);
  return { text: `¿Cuánto es ${a} ${op === "a" ? "+" : op === "s" ? "−" : "×"} ${b}?`, options: order.map((i) => options[i]) };
}

/** A question as it is shown: the options in the shuffled order of this asking. */
export function questionText(id: string, order: readonly number[]): { text: string; options: string[] } {
  if (id.startsWith("M-")) return mathText(id, order);
  const [text, ...options] = QUESTIONS[(Math.max(1, number(id)) - 1) % QUESTIONS.length];
  return { text, options: order.map((i) => options[i]) };
}
