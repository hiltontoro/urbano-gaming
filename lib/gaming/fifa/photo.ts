import sharp from "sharp";

/** What a phone may send (the page shrinks it first), and what is kept. */
export const FIFA_PHOTO_INPUT_MAX = 4 * 1024 * 1024;
const KEPT_MAX = 1024 * 1024;

/** A freshly encoded JPEG, readable for a scoreboard, without the camera's EXIF/GPS or file name. Throws on anything else. */
export async function normalizeResultPhoto(bytes: Buffer): Promise<Buffer> {
  if (!bytes.length || bytes.length > FIFA_PHOTO_INPUT_MAX) throw new Error("Photo size");
  const image = sharp(bytes, { limitInputPixels: 50_000_000, animated: false });
  const meta = await image.metadata();
  if (!["jpeg", "png", "webp"].includes(meta.format || "") || (meta.pages || 1) > 1) throw new Error("Unsupported photo");
  for (const [edge, quality] of [[1600, 80], [1600, 60], [1200, 55]]) {
    const out = await sharp(bytes, { limitInputPixels: 50_000_000 })
      .rotate()
      .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#161616" })
      .jpeg({ quality })
      .toBuffer();
    if (out.length <= KEPT_MAX) return out;
  }
  throw new Error("Photo size");
}
