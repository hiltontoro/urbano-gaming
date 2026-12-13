import { TournamentError } from "./tournamentRounds";

export type Proof = { name: string; type: string; data: string };
export const MAX_PROOF_FILES = 3;
/** Per file and for all files together. Base64 adds a third, and the request must stay under the hosting limit of about 4.5 MB. */
export const MAX_PROOF_BYTES = 2 * 1024 * 1024;
export const MAX_PROOF_TOTAL_BYTES = 3 * 1024 * 1024;

const starts = (bytes: Buffer, signature: number[], at = 0) => signature.every((b, i) => bytes[at + i] === b);
/** The file's own first bytes must agree with the type it claims. */
const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  "image/jpeg": (b) => starts(b, [0xff, 0xd8, 0xff]),
  "image/png": (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/webp": (b) => starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8),
  "application/pdf": (b) => starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d]),
};

export function parseProofs(value: unknown): Proof[] {
  const fail = (message: string): never => { throw new TournamentError(message); };
  if (!Array.isArray(value) || value.length === 0) fail("Attach at least one photo or document as proof.");
  const files = value as unknown[];
  if (files.length > MAX_PROOF_FILES) fail("Attach at most three files.");
  let total = 0;
  return files.map((item) => {
    const { name, type, data } = (item ?? {}) as Record<string, unknown>;
    const clean = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f\\/]/g, "").trim().slice(0, 120) : "";
    if (!clean || typeof type !== "string" || typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) fail("A proof file could not be read.");
    const bytes = Buffer.from(data as string, "base64");
    if (!Object.prototype.hasOwnProperty.call(SIGNATURES, type as string) || !SIGNATURES[type as string](bytes)) fail("A proof must be a JPG, PNG or WEBP photo, or a PDF.");
    total += bytes.length;
    if (bytes.length > MAX_PROOF_BYTES || total > MAX_PROOF_TOTAL_BYTES) fail("The proof files are too large.");
    return { name: clean, type: type as string, data: data as string };
  });
}
