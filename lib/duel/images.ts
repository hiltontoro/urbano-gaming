/**
 * The picture a bank question may carry. Only a file name is stored and sent; the file itself lives in
 * public/duel/img/. The name must say nothing about the answer, so it is opaque by shape: 8 to 64 lowercase
 * letters and digits, at least one of them a digit, then .svg, .png or .webp. No path and no URL can have
 * that shape, and neither can a word such as a country or a brand.
 *
 * The same shape is written twice more, in the duel migration (two check constraints) and in
 * public/duelo.js; __tests__/duelImages.test.ts holds the three together.
 */
export const IMAGE_NAME_PATTERN = /^(?=[a-z]*[0-9])[a-z0-9]{8,64}\.(?:svg|png|webp)$/;

export function isImageName(value: unknown): value is string {
  return typeof value === "string" && IMAGE_NAME_PATTERN.test(value);
}
