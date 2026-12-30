import { randomUUID } from "node:crypto";

/** A username the account rules accept (letters, numbers, dots; 3 to 30) and no other test account holds. */
export const testUsername = (label: string): string =>
  `${label.normalize("NFD").replace(/[^A-Za-z0-9]/g, "").slice(0, 20) || "test"}.${randomUUID().slice(0, 8)}`;
