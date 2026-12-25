import { randomUUID } from "node:crypto";

/** A display name belongs to one account, so every member a test creates needs a name of its own. */
export const uniqueName = (label: string): string => `${label.slice(0, 31)} ${randomUUID().slice(0, 8)}`;
