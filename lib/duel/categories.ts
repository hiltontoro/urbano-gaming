/**
 * Quiz categories of the duel. The key is what is stored and sent; the label is
 * what people read (the product is in Spanish).
 *
 * The database checks only the shape of a key, so adding a category here needs
 * no schema change. `sorprendeme` is not a bank category: it draws from every
 * active question, and the SQL functions know the key by that name.
 */

export const MIX_CATEGORY_KEY = "sorprendeme";

/** A category is offered only while it has at least this many active questions. */
export const MIN_ACTIVE_QUESTIONS = 10;

export interface DuelCategory {
  key: string;
  label: string;
}

/** In the order the creation screen lists them. */
export const DUEL_CATEGORIES: readonly DuelCategory[] = [
  { key: MIX_CATEGORY_KEY, label: "Sorpréndeme" },
  { key: "refranes", label: "Completa el refrán" },
  { key: "cultura_general", label: "Cultura general" },
  { key: "honduras", label: "Honduras" },
  { key: "futbol", label: "Fútbol" },
  { key: "otros_deportes", label: "Otros deportes" },
  { key: "historia", label: "Historia" },
  { key: "geografia", label: "Geografía" },
  { key: "ciencia", label: "Ciencia" },
  { key: "animales", label: "Animales" },
  { key: "cine_tv", label: "Cine y TV" },
  { key: "musica", label: "Música" },
  { key: "videojuegos", label: "Videojuegos" },
  { key: "comida", label: "Comida" },
  { key: "tecnologia", label: "Tecnología" },
];

/** Categories that hold questions of their own (everything but the mix). */
export const BANK_CATEGORIES: readonly DuelCategory[] = DUEL_CATEGORIES.filter(
  (c) => c.key !== MIX_CATEGORY_KEY
);

export function findCategory(key: unknown): DuelCategory | null {
  return DUEL_CATEGORIES.find((c) => c.key === key) ?? null;
}

/** For a key the catalogue no longer lists, the key itself stands in as the label. */
export function categoryView(key: string): DuelCategory {
  return findCategory(key) ?? { key, label: key };
}

/**
 * What can be chosen right now, given how many active questions each bank
 * category has. The mix counts every active question.
 */
export function offeredCategories(activeByCategory: ReadonlyMap<string, number>): DuelCategory[] {
  let total = 0;
  for (const count of activeByCategory.values()) total += count;
  return DUEL_CATEGORIES.filter((c) =>
    c.key === MIX_CATEGORY_KEY
      ? total >= MIN_ACTIVE_QUESTIONS
      : (activeByCategory.get(c.key) ?? 0) >= MIN_ACTIVE_QUESTIONS
  );
}
