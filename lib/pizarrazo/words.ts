/**
 * PZ-6: the words URBANO deals. Things that can be drawn in under a minute, no
 * real people and no brands.
 *
 * Each row is "Spanish|English". A word's id is its position, so rows are
 * added at the end; a stored match only lives a day.
 */
export interface Word {
  id: string;
  es: string;
  en: string;
}

const RAW = `Sol|Sun; Luna|Moon; Estrella|Star; Nube|Cloud; Lluvia|Rain; Arcoíris|Rainbow; Rayo|Lightning; Volcán|Volcano;
  Montaña|Mountain; Río|River; Playa|Beach; Isla|Island; Árbol|Tree; Flor|Flower; Palmera|Palm tree; Cactus|Cactus;
  Casa|House; Castillo|Castle; Puente|Bridge; Iglesia|Church; Escuela|School; Hospital|Hospital; Faro|Lighthouse;
  Carro|Car; Bus|Bus; Moto|Motorcycle; Bicicleta|Bicycle; Avión|Airplane; Helicóptero|Helicopter; Barco|Ship;
  Tren|Train; Cohete|Rocket; Semáforo|Traffic light; Llanta|Tire;
  Perro|Dog; Gato|Cat; Caballo|Horse; Vaca|Cow; Cerdo|Pig; Gallina|Hen; León|Lion; Elefante|Elephant; Jirafa|Giraffe;
  Mono|Monkey; Tiburón|Shark; Ballena|Whale; Pulpo|Octopus; Culebra|Snake; Tortuga|Turtle; Rana|Frog; Loro|Parrot;
  Pingüino|Penguin; Abeja|Bee; Mariposa|Butterfly; Araña|Spider; Murciélago|Bat; Conejo|Rabbit; Pez|Fish; Cangrejo|Crab;
  Pizza|Pizza; Hamburguesa|Hamburger; Helado|Ice cream; Pastel|Cake; Huevo|Egg; Queso|Cheese; Pan|Bread; Café|Coffee;
  Sandía|Watermelon; Banano|Banana; Piña|Pineapple; Manzana|Apple; Zanahoria|Carrot; Elote|Corn; Palomitas|Popcorn;
  Taco|Taco; Baleada|Baleada; Coco|Coconut;
  Cama|Bed; Silla|Chair; Mesa|Table; Lámpara|Lamp; Reloj|Clock; Espejo|Mirror; Ventilador|Fan; Televisor|Television;
  Teléfono|Phone; Computadora|Computer; Llave|Key; Candado|Padlock; Sombrilla|Umbrella; Anteojos|Glasses; Zapato|Shoe;
  Gorra|Cap; Camisa|Shirt; Mochila|Backpack; Regalo|Present; Globo|Balloon; Vela|Candle; Tijeras|Scissors;
  Martillo|Hammer; Escalera|Ladder; Escoba|Broom; Guitarra|Guitar; Tambor|Drum; Cámara|Camera; Libro|Book;
  Lápiz|Pencil; Corona|Crown; Anillo|Ring; Hamaca|Hammock; Piñata|Piñata;
  Pelota|Ball; Portería|Goal; Trofeo|Trophy; Caña de pescar|Fishing rod; Cometa|Kite; Tobogán|Slide;
  Payaso|Clown; Pirata|Pirate; Bombero|Firefighter; Astronauta|Astronaut; Cocinero|Cook; Fantasma|Ghost;
  Robot|Robot; Sirena|Mermaid; Dragón|Dragon; Dinosaurio|Dinosaur; Momia|Mummy; Vaquero|Cowboy;
  Corazón|Heart; Ojo|Eye; Mano|Hand; Pie|Foot; Diente|Tooth; Bigote|Mustache;
  Bailar|To dance; Dormir|To sleep; Nadar|To swim; Pescar|To fish; Cocinar|To cook; Llorar|To cry;
  Cumpleaños|Birthday; Boda|Wedding; Fútbol|Football; Campamento|Camping`;

export const WORDS: Word[] = RAW.split(";")
  .map((row) => row.trim())
  .filter(Boolean)
  .map((row, i) => {
    const [es, en] = row.split("|");
    return { id: `W${i + 1}`, es, en };
  });

const BY_ID = new Map(WORDS.map((w) => [w.id, w]));

export function findWord(id: string): Word {
  const word = BY_ID.get(id);
  if (!word) throw new Error(`unknown word ${id}`);
  return word;
}
