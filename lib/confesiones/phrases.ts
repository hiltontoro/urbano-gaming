import type { SpiceLevel } from "./types";

/**
 * CF-11 to CF-13: the phrases URBANO deals, by spice level. Whole sentences,
 * each with a Spanish and an English form, none naming a real person or a
 * brand. The ceiling of each level is the Founder's (Product/Confesiones_Minigame.md):
 *   1 Suave: everyday and harmless.
 *   2 Picante: parties, school and work mischief, small lies, embarrassing moments.
 *   3 Muy picante: alcohol, crushes and exes, daring stories. Never sexually
 *     explicit, illegal drugs, violence or crime, health, religion or politics.
 *
 * Each row is "Spanish|English" and rows are separated by ";" (so a phrase
 * never contains one). A phrase's id is its level and position, so rows are
 * added at the end; a stored match only lives a day.
 */
export interface Phrase {
  id: string;
  level: SpiceLevel;
  es: string;
  en: string;
}

const RAW: Record<SpiceLevel, string> = {
  1: `Yo nunca he comido helado en el desayuno.|Never have I ever eaten ice cream for breakfast.;
    Yo nunca me he quedado dormido en el cine.|Never have I ever fallen asleep at the movies.;
    Yo nunca he cantado en la ducha.|Never have I ever sung in the shower.;
    Yo nunca he llegado tarde a una cita.|Never have I ever arrived late to an appointment.;
    Yo nunca he perdido las llaves de mi casa.|Never have I ever lost my house keys.;
    Yo nunca me he comido la comida de otra persona sin permiso.|Never have I ever eaten someone else's food without asking.;
    Yo nunca he hablado solo en voz alta.|Never have I ever talked to myself out loud.;
    Yo nunca he mandado un mensaje a la persona equivocada.|Never have I ever sent a message to the wrong person.;
    Yo nunca me he quedado sin batería en un momento importante.|Never have I ever run out of battery at an important moment.;
    Yo nunca he dicho «ya casi llego» estando todavía en mi casa.|Never have I ever said “I'm almost there” while still at home.;
    Yo nunca he fingido que me gustaba un regalo.|Never have I ever pretended to like a gift.;
    Yo nunca he buscado mi propio nombre en internet.|Never have I ever searched my own name online.;
    Yo nunca me he reído en un momento en que no tocaba.|Never have I ever laughed at a moment when I shouldn't have.;
    Yo nunca he dejado una comida olvidada en el refrigerador hasta que se echó a perder.|Never have I ever left food forgotten in the fridge until it spoiled.;
    Yo nunca he bailado solo en mi cuarto.|Never have I ever danced alone in my room.;
    Yo nunca he usado la misma ropa dos días seguidos.|Never have I ever worn the same clothes two days in a row.;
    Yo nunca he saludado a alguien que en realidad no me estaba saludando a mí.|Never have I ever waved at someone who wasn't waving at me.;
    Yo nunca he llorado viendo una película.|Never have I ever cried during a movie.;
    Yo nunca me he perdido en un lugar que ya conocía.|Never have I ever gotten lost somewhere I already knew.;
    Yo nunca he comido algo que se cayó al suelo.|Never have I ever eaten food that fell on the floor.;
    Yo nunca he olvidado el nombre de alguien justo al presentarlo.|Never have I ever forgotten someone's name right when introducing them.;
    Yo nunca he pedido una comida solo porque la foto se veía bonita.|Never have I ever ordered food only because the picture looked good.;
    Yo nunca he dicho que ya vi una serie sin haberla visto.|Never have I ever said I'd seen a show when I hadn't.;
    Yo nunca he dormido con los zapatos puestos.|Never have I ever slept with my shoes on.;
    Yo nunca he fingido no ver una llamada.|Never have I ever pretended not to see a phone call.;
    Yo nunca me he puesto la ropa al revés sin darme cuenta.|Never have I ever worn my clothes inside out without noticing.;
    Yo nunca he cantado una canción con la letra equivocada, completamente seguro.|Never have I ever sung a song with the wrong lyrics, completely sure of myself.;
    Yo nunca he tenido una mascota con un nombre ridículo.|Never have I ever had a pet with a silly name.;
    Yo nunca he comido a escondidas para que nadie me pidiera.|Never have I ever eaten in secret so nobody would ask for some.;
    Yo nunca he abierto el refrigerador sin hambre, solo para mirar.|Never have I ever opened the fridge without being hungry, just to look.;
    Yo nunca he usado el celular en el baño.|Never have I ever used my phone in the bathroom.;
    Yo nunca he gritado de miedo por algo que resultó inofensivo.|Never have I ever screamed in fear at something harmless.;
    Yo nunca he empezado una dieta y la he dejado el mismo día.|Never have I ever started a diet and quit the same day.;
    Yo nunca he roto algo y me he quedado callado.|Never have I ever broken something and said nothing.;
    Yo nunca he pasado una tarde entera sin hacer nada.|Never have I ever spent a whole afternoon doing nothing.;
    Yo nunca he comprado algo y no lo he usado jamás.|Never have I ever bought something and never used it.;
    Yo nunca he dicho «ya voy» sin moverme de la cama.|Never have I ever said “coming” without getting out of bed.;
    Yo nunca he ido a la tienda y se me ha olvidado lo que iba a comprar.|Never have I ever gone to the store and forgotten what I came for.;
    Yo nunca he entrado a un cuarto y olvidado a qué iba.|Never have I ever walked into a room and forgotten why.;
    Yo nunca he mirado la hora a escondidas en una reunión aburrida.|Never have I ever secretly checked the time in a boring meeting.;
    Yo nunca he cambiado de canción para que nadie escuchara lo que me gusta.|Never have I ever skipped a song so nobody would hear what I like.;
    Yo nunca me he comido lo último que quedaba sin avisar.|Never have I ever eaten the last of something without telling anyone.;
    Yo nunca he comido baleadas a la medianoche.|Never have I ever eaten a baleada at midnight.;
    Yo nunca he dicho «ahorita» y he tardado más de una hora.|Never have I ever said “in a minute” and taken over an hour.`,
  2: `Yo nunca he mentido para no ir a una fiesta.|Never have I ever lied to get out of going to a party.;
    Yo nunca me he copiado en un examen.|Never have I ever cheated on an exam.;
    Yo nunca he ido a trabajar o a clases sin haber dormido.|Never have I ever gone to work or class without sleeping.;
    Yo nunca he fingido estar enfermo para faltar al trabajo o a la escuela.|Never have I ever faked being sick to skip work or school.;
    Yo nunca he revisado el celular de alguien sin que lo supiera.|Never have I ever looked through someone's phone without them knowing.;
    Yo nunca he hablado mal de un amigo a sus espaldas.|Never have I ever talked badly about a friend behind their back.;
    Yo nunca he dejado a alguien en visto a propósito.|Never have I ever left someone on read on purpose.;
    Yo nunca he pasado horas viendo las fotos de alguien en redes sociales.|Never have I ever spent hours looking through someone's photos on social media.;
    Yo nunca he bailado como si nadie me viera cuando todos me estaban viendo.|Never have I ever danced like nobody was watching when everybody was.;
    Yo nunca me he colado en una fila.|Never have I ever cut in line.;
    Yo nunca he usado una excusa falsa para terminar una llamada.|Never have I ever used a fake excuse to end a call.;
    Yo nunca he fingido que sabía de un tema para no quedar mal.|Never have I ever pretended to know about a topic so I wouldn't look bad.;
    Yo nunca he contado un secreto que me pidieron guardar.|Never have I ever told a secret I was asked to keep.;
    Yo nunca he pasado una vergüenza por una caída en público.|Never have I ever embarrassed myself by falling in public.;
    Yo nunca me he dormido en una reunión o en clase.|Never have I ever fallen asleep in a meeting or class.;
    Yo nunca he cancelado un plan a último minuto sin una razón de verdad.|Never have I ever canceled plans at the last minute for no real reason.;
    Yo nunca me he quedado con un cambio que no me tocaba.|Never have I ever kept change that wasn't mine.;
    Yo nunca he dicho «te llamo después» sin intención de llamar.|Never have I ever said “I'll call you later” with no intention of calling.;
    Yo nunca he pedido prestado algo y no lo he devuelto.|Never have I ever borrowed something and never returned it.;
    Yo nunca he comido en el trabajo o en la escuela algo que no era mío.|Never have I ever eaten something at work or school that wasn't mine.;
    Yo nunca he cantado en un karaoke una canción que no me sabía.|Never have I ever sung karaoke without knowing the song.;
    Yo nunca me he escondido para no saludar a alguien.|Never have I ever hidden to avoid greeting someone.;
    Yo nunca he mentido sobre mi edad.|Never have I ever lied about my age.;
    Yo nunca he exagerado una historia para quedar mejor.|Never have I ever exaggerated a story to look better.;
    Yo nunca he llegado a mi casa de madrugada tratando de no hacer ruido.|Never have I ever come home at dawn trying not to make noise.;
    Yo nunca he ido a una fiesta a la que no me invitaron.|Never have I ever gone to a party I wasn't invited to.;
    Yo nunca me he quedado dormido en una fiesta.|Never have I ever fallen asleep at a party.;
    Yo nunca he tenido un apodo vergonzoso.|Never have I ever had an embarrassing nickname.;
    Yo nunca he fingido una risa por cortesía.|Never have I ever faked a laugh to be polite.;
    Yo nunca he escrito algo en el chat del grupo y lo he borrado rápido.|Never have I ever written something in the group chat and deleted it quickly.;
    Yo nunca he comprado algo que no podía pagar.|Never have I ever bought something I couldn't afford.;
    Yo nunca he leído los mensajes de alguien por encima de su hombro.|Never have I ever read someone's messages over their shoulder.;
    Yo nunca he cambiado de acera para evitar a alguien.|Never have I ever crossed the street to avoid someone.;
    Yo nunca he subido una foto y la he borrado porque nadie le dio «me gusta».|Never have I ever posted a photo and deleted it because nobody liked it.;
    Yo nunca he dicho que estaba ocupado solo para no hacer algo.|Never have I ever said I was busy just to avoid doing something.;
    Yo nunca he dado una mala dirección a propósito.|Never have I ever given wrong directions on purpose.;
    Yo nunca he hecho una broma pesada.|Never have I ever played a mean prank.;
    Yo nunca he mentido sobre dónde estaba.|Never have I ever lied about where I was.;
    Yo nunca he soñado con alguien de este grupo.|Never have I ever dreamed about someone in this group.;
    Yo nunca he ocultado una nota o un resultado a mi familia.|Never have I ever hidden a grade or a result from my family.;
    Yo nunca he fingido llevarme bien con alguien que no me cae bien.|Never have I ever pretended to get along with someone I dislike.;
    Yo nunca he llorado por alguien que no valía la pena.|Never have I ever cried over someone who wasn't worth it.;
    Yo nunca he fingido que no tenía plata cuando me pidieron prestado.|Never have I ever pretended I had no money when someone asked to borrow some.`,
  3: `Yo nunca he tomado tanto que no recuerdo la noche.|Never have I ever drunk so much that I don't remember the night.;
    Yo nunca le he escrito o llamado a mi ex estando tomado.|Never have I ever texted or called my ex while drunk.;
    Yo nunca he besado a alguien la misma noche que lo conocí.|Never have I ever kissed someone the night I met them.;
    Yo nunca me he enamorado de la persona equivocada.|Never have I ever fallen for the wrong person.;
    Yo nunca he salido con alguien de quien mis amigos me advertían.|Never have I ever dated someone my friends warned me about.;
    Yo nunca he mentido en una cita para impresionar.|Never have I ever lied on a date to impress.;
    Yo nunca he terminado con alguien por mensaje.|Never have I ever broken up with someone by text.;
    Yo nunca he tenido un crush con alguien que ya tenía pareja.|Never have I ever had a crush on someone who was taken.;
    Yo nunca he fingido estar bien después de una ruptura.|Never have I ever pretended to be fine after a breakup.;
    Yo nunca he revisado las redes de mi ex después de terminar.|Never have I ever checked my ex's social media after we broke up.;
    Yo nunca he bailado muy pegado con alguien que apenas conocía.|Never have I ever danced very close with someone I hardly knew.;
    Yo nunca he vomitado en una fiesta.|Never have I ever thrown up at a party.;
    Yo nunca he ido a una cita a ciegas.|Never have I ever been on a blind date.;
    Yo nunca me he quedado a dormir en casa de alguien sin haberlo planeado.|Never have I ever slept over at someone's place without planning to.;
    Yo nunca me he ido de una fiesta sin despedirme de nadie.|Never have I ever left a party without saying goodbye to anyone.;
    Yo nunca he escrito un mensaje de amor y no lo he enviado.|Never have I ever written a love message and never sent it.;
    Yo nunca he sentido celos de la pareja de alguien que me gustaba.|Never have I ever been jealous of the partner of someone I liked.;
    Yo nunca he aceptado un reto para tomar.|Never have I ever accepted a drinking dare.;
    Yo nunca he hecho en un viaje algo que no le contaría a mi familia.|Never have I ever done something on a trip that I wouldn't tell my family.;
    Yo nunca he coqueteado para conseguir algo.|Never have I ever flirted to get something.;
    Yo nunca me he ido de una cita a la mitad.|Never have I ever left a date halfway through.;
    Yo nunca he vuelto con un ex.|Never have I ever gotten back together with an ex.;
    Yo nunca he mentido sobre mi sueldo o mis estudios.|Never have I ever lied about my salary or my studies.;
    Yo nunca he hecho el ridículo por alguien que me gustaba.|Never have I ever made a fool of myself for someone I liked.;
    Yo nunca he amanecido en un lugar que no reconocía.|Never have I ever woken up somewhere I didn't recognize.;
    Yo nunca le he cantado una canción de amor a alguien.|Never have I ever sung a love song to someone.;
    Yo nunca me he arrepentido de un beso.|Never have I ever regretted a kiss.;
    Yo nunca me he fijado en dos personas al mismo tiempo.|Never have I ever liked two people at the same time.;
    Yo nunca me he tenido que esconder de alguien con quien salí.|Never have I ever had to hide from someone I dated.;
    Yo nunca he fingido tener pareja para que me dejaran en paz.|Never have I ever pretended to have a partner to be left alone.;
    Yo nunca he usado una aplicación para conocer gente.|Never have I ever used an app to meet people.;
    Yo nunca he publicado algo estando tomado y lo he borrado al día siguiente.|Never have I ever posted something while drunk and deleted it the next day.;
    Yo nunca he sido el último en irme de una fiesta.|Never have I ever been the last to leave a party.;
    Yo nunca he mentido para salir de mi casa.|Never have I ever lied to get out of the house.;
    Yo nunca me he escapado de la casa de mis papás.|Never have I ever snuck out of my parents' house.;
    Yo nunca he apostado algo por tonto y lo he perdido.|Never have I ever bet on something silly and lost.;
    Yo nunca he terminado con alguien porque me aburrí.|Never have I ever ended things with someone because I was bored.;
    Yo nunca he pedido perdón sin sentirlo.|Never have I ever said sorry without meaning it.;
    Yo nunca he hecho trampa en un juego solo por ganar.|Never have I ever cheated at a game just to win.;
    Yo nunca he dicho «te quiero» sin sentirlo.|Never have I ever said “I love you” without meaning it.`,
};

function parse(level: SpiceLevel, raw: string): Phrase[] {
  return raw
    .split(";")
    .map((row) => row.trim())
    .filter((row) => row.length > 0)
    .map((row, index) => {
      const [es, en] = row.split("|");
      return { id: `${level}-${String(index + 1).padStart(2, "0")}`, level, es: es.trim(), en: en.trim() };
    });
}

export const PHRASE_BANK: Record<SpiceLevel, Phrase[]> = {
  1: parse(1, RAW[1]),
  2: parse(2, RAW[2]),
  3: parse(3, RAW[3]),
};

const BY_ID = new Map<string, Phrase>(Object.values(PHRASE_BANK).flat().map((phrase) => [phrase.id, phrase]));

export function findPhrase(id: string): Phrase {
  const phrase = BY_ID.get(id);
  if (!phrase) throw new Error(`unknown phrase ${id}`);
  return phrase;
}
