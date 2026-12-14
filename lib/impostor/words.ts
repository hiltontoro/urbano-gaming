import type { CategoryId } from "./types";

/**
 * IR-15: the words URBANO deals, by category. Common things a group at a table
 * can hint at with one word. No real people and no brands.
 *
 * Each row is "Spanish|English". A word's id is its category and position, so
 * rows are added at the end; a stored match only lives a day.
 */
export interface Word {
  id: string;
  es: string;
  en: string;
}

const RAW: Record<CategoryId, string> = {
  FOOD: `Pizza|Pizza; Hamburguesa|Hamburger; Sopa|Soup; Helado|Ice cream; Arroz|Rice; Frijoles|Beans; Huevo|Egg;
    Queso|Cheese; Pan|Bread; Café|Coffee; Pastel|Cake; Tacos|Tacos; Ensalada|Salad; Pollo frito|Fried chicken;
    Espagueti|Spaghetti; Sandía|Watermelon; Mango|Mango; Aguacate|Avocado; Chocolate|Chocolate; Palomitas|Popcorn;
    Limonada|Lemonade; Panqueques|Pancakes; Ceviche|Ceviche; Hot dog|Hot dog; Papas fritas|French fries; Banano|Banana`,
  PLACES: `Playa|Beach; Hospital|Hospital; Escuela|School; Aeropuerto|Airport; Iglesia|Church; Cine|Movie theater;
    Gimnasio|Gym; Mercado|Market; Banco|Bank; Estadio|Stadium; Biblioteca|Library; Parque|Park; Restaurante|Restaurant;
    Hotel|Hotel; Farmacia|Pharmacy; Peluquería|Hair salon; Cárcel|Prison; Zoológico|Zoo; Montaña|Mountain;
    Discoteca|Nightclub; Cementerio|Cemetery; Gasolinera|Gas station; Oficina|Office; Finca|Farm; Museo|Museum;
    Supermercado|Supermarket`,
  ANIMALS: `Perro|Dog; Gato|Cat; Caballo|Horse; Vaca|Cow; Cerdo|Pig; Gallina|Hen; León|Lion; Elefante|Elephant;
    Jirafa|Giraffe; Mono|Monkey; Tiburón|Shark; Delfín|Dolphin; Ballena|Whale; Culebra|Snake; Cocodrilo|Crocodile;
    Tortuga|Turtle; Rana|Frog; Águila|Eagle; Loro|Parrot; Pingüino|Penguin; Abeja|Bee; Hormiga|Ant;
    Murciélago|Bat; Conejo|Rabbit; Ratón|Mouse; Venado|Deer`,
  HOME: `Cama|Bed; Refrigerador|Fridge; Televisor|Television; Lavadora|Washing machine; Ventilador|Fan; Espejo|Mirror;
    Escoba|Broom; Almohada|Pillow; Estufa|Stove; Licuadora|Blender; Sofá|Sofa; Mesa|Table; Silla|Chair;
    Cepillo de dientes|Toothbrush; Toalla|Towel; Plancha|Iron; Reloj|Clock; Ducha|Shower; Inodoro|Toilet;
    Llave|Key; Cortina|Curtain; Cuchillo|Knife; Cuchara|Spoon; Olla|Pot; Lámpara|Lamp; Hamaca|Hammock`,
  JOBS: `Doctor|Doctor; Maestro|Teacher; Policía|Police officer; Bombero|Firefighter; Cocinero|Cook; Mesero|Waiter;
    Taxista|Taxi driver; Piloto|Pilot; Abogado|Lawyer; Dentista|Dentist; Albañil|Bricklayer; Carpintero|Carpenter;
    Mecánico|Mechanic; Peluquero|Hairdresser; Agricultor|Farmer; Pescador|Fisher; Cantante|Singer; Pintor|Painter;
    Enfermero|Nurse; Panadero|Baker; Árbitro|Referee; Fotógrafo|Photographer; Payaso|Clown; Astronauta|Astronaut;
    Cajero|Cashier; Salvavidas|Lifeguard`,
  HONDURAS: `Baleada|Baleada; Sopa de caracol|Conch soup; Nacatamal|Nacatamal; Montuca|Montuca; Rosquillas|Rosquillas;
    Horchata|Horchata; Anafre|Anafre; Tajadas|Plantain chips; Yuca con chicharrón|Cassava with pork rinds;
    Pulpería|Corner store; Rapidito|Minibus; Mototaxi|Mototaxi; Semana Santa|Holy Week; Feria Juniana|June Fair;
    Carnaval de La Ceiba|La Ceiba Carnival; Ruinas de Copán|Copán ruins; Roatán|Roatán; Útila|Utila;
    Lago de Yojoa|Lake Yojoa; El Picacho|El Picacho; Valle de Ángeles|Valle de Ángeles; Amapala|Amapala;
    Guacamaya|Macaw; Punta|Punta dance; Catracho|Catracho; Alfombras de aserrín|Sawdust carpets`,
};

function parse(category: CategoryId, raw: string): Word[] {
  return raw
    .split(";")
    .map((row) => row.trim())
    .filter((row) => row.length > 0)
    .map((row, index) => {
      const [es, en] = row.split("|");
      return { id: `${category}:${index + 1}`, es: es.trim(), en: en.trim() };
    });
}

export const WORD_BANK: Readonly<Record<CategoryId, readonly Word[]>> = {
  FOOD: parse("FOOD", RAW.FOOD),
  PLACES: parse("PLACES", RAW.PLACES),
  ANIMALS: parse("ANIMALS", RAW.ANIMALS),
  HOME: parse("HOME", RAW.HOME),
  JOBS: parse("JOBS", RAW.JOBS),
  HONDURAS: parse("HONDURAS", RAW.HONDURAS),
};

export function findWord(wordId: string): Word {
  const [category] = wordId.split(":") as [CategoryId];
  const word = WORD_BANK[category]?.find((w) => w.id === wordId);
  if (!word) throw new Error(`unknown word ${wordId}`);
  return word;
}
