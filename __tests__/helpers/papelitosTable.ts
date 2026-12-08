import { expect } from "vitest";

import { guestJoins, hostWithRoom, ROOM, server, tick, until, type Page, type Server } from "./salaHarness";

/** What the Papelitos screen suites share: reading what a phone shows, and getting a table of phones to a given moment of a game. */

export const visible = (page: Page, id: string) => {
  expect(page.$(id), id).not.toBeNull(); // an id that is not on the page must not pass as something on screen
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
};
/** What a person reads there: nothing when it is not on screen. */
export const text = (page: Page, id: string) => (visible(page, id) ? page.$(id).textContent!.trim() : "");
export const inputs = (page: Page) => [...page.$("pp-slip-inputs").querySelectorAll("input")] as HTMLInputElement[];
export const values = (page: Page) => inputs(page).map((f) => f.value);
export const players = (page: Page) => [...page.$("pp-players").querySelectorAll(".pp-player")].map((n) => n.textContent);
export const states = (page: Page) => [...page.$("pp-players").querySelectorAll(".pp-state")].map((n) => n.textContent);
export const teams = (page: Page) =>
  [...page.$("pp-teams").querySelectorAll(".pp-team")].map((team) => ({
    name: team.querySelector("h3")!.textContent,
    members: [...team.querySelectorAll("li")].map((li) => li.textContent),
  }));
export const missing = (page: Page) => [...page.$("pp-missing").querySelectorAll("li")].map((li) => li.textContent);
export const options = (page: Page, id: string) => [...(page.$(id) as HTMLSelectElement).options].map((o) => o.value);
export const commands = (page: Page, name: string) => page.calls.filter((c) => c.method === "POST" && c.path === `/api/party/match/${name}`);

export function choose(page: Page, id: string, value: string | number) {
  const select = page.$(id) as HTMLSelectElement;
  select.value = String(value);
  expect(select.value).toBe(String(value));
  select.dispatchEvent(new page.win.Event("change", { bubbles: true }));
}

export function typeInto(page: Page, field: HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new page.win.Event("input", { bubbles: true }));
}

export const write = (page: Page, texts: string[]) => texts.forEach((value, i) => typeInto(page, inputs(page)[i], value));

export async function saveSlips(page: Page, texts: string[]) {
  write(page, texts);
  page.submit("pp-slips-form");
  await until(() => visible(page, "pp-slips-done"), "slips saved");
}

/** Waits until the server answered and the page reacted. */
export async function settle() {
  for (let i = 0; i < 8; i++) await tick();
}

export async function refresh(...pages: Page[]) {
  for (const page of pages) await page.refresh();
  await settle();
}

export interface Setup {
  slips?: number;
  referee?: boolean;
  topic?: string;
}

export async function prepare(host: Page, { slips = 2, referee = false, topic }: Setup = {}) {
  host.click("pp-prepare");
  choose(host, "pp-slips", slips);
  if (referee) host.click("pp-role-referee");
  if (topic !== undefined) typeInto(host, host.$("pp-topic") as HTMLInputElement, topic);
  host.submit("pp-config");
  await until(() => visible(host, "pp-match"), "a match");
  await settle();
}

/** A room with a match being set up and everybody already in it. */
export async function table(names = ["Ana", "Beto", "Carla", "Dani"], setup: Setup = {}) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0]);
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await refresh(host);
  await prepare(host, setup);
  const pages = [host, ...guests];
  await refresh(...guests, ...pages);
  return { srv, host, guests, pages };
}

/** Everybody writes their slips; `words(i)` are person i's. */
export async function everybodyWrites(pages: Page[], words = (i: number) => [`zzqx ${i}a`, `zzqx ${i}b`]) {
  for (let i = 0; i < pages.length; i++) await saveSlips(pages[i], words(i));
  await refresh(...pages);
}

export async function match(srv: Server, host: Page) {
  const token = host.seats().seats[ROOM].token;
  return (await srv.env.papelitos.read(token))!;
}
