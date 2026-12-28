import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, vi } from "vitest";

import { SupabaseCruzaRepository } from "../lib/cruza/db/supabaseCruzaRepository";
import { SupabaseRoomRepository } from "../lib/rooms/db/supabaseRoomRepository";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { describeCruzaRepositoryContract } from "./helpers/cruzaRoomRepositoryContract";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for contract tests.");
}

// A whole game is many round trips.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const repo = new SupabaseCruzaRepository(supabaseUrl, serviceKey);
const rooms = new SupabaseRoomRepository(supabaseUrl, serviceKey);
const puzzles = samplePuzzles();

function ok<T extends { error: unknown }>(result: T): T {
  if (result.error) throw result.error;
  return result;
}

const roomCodes: string[] = [];
const recordingRepo = new Proxy(repo, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== "function") return value;
    if (prop === "createRoom") {
      return (input: Parameters<SupabaseCruzaRepository["createRoom"]>[0]) => {
        roomCodes.push(input.roomCode);
        return target.createRoom(input);
      };
    }
    return value.bind(target);
  },
}) as SupabaseCruzaRepository;

/** Moves everything the room remembers `ms` into the past: for that room, `ms` has gone by. */
async function elapse(roomId: string, ms: number): Promise<void> {
  const back = (value: string | null) => (value === null ? null : new Date(Date.parse(value) - ms).toISOString());
  const matches = ok(await admin.from("cruza_room_matches").select("match_id, turn_opens_at").eq("cruza_room_id", roomId)).data!;
  for (const m of matches) {
    ok(await admin.from("cruza_room_matches").update({ turn_opens_at: back(m.turn_opens_at) }).eq("match_id", m.match_id));
  }
  const room = ok(await admin.from("cruza_rooms").select("last_activity_at").eq("cruza_room_id", roomId).single()).data!;
  ok(
    await admin.from("cruza_rooms").update({ last_activity_at: back(room.last_activity_at) }).eq("cruza_room_id", roomId)
  );
}

beforeAll(async () => {
  ok(
    await admin.from("cruza_puzzles").insert(
      puzzles.map((p) => ({
        puzzle_id: p.id,
        slug: `contract-${p.id}`,
        title: p.title,
        grid_rows: p.rows,
        grid_cols: p.cols,
        words: p.words,
      }))
    )
  );
});

afterAll(async () => {
  // Players, matches and the registry rows go with the room; then nothing points at the puzzles.
  if (roomCodes.length > 0) ok(await admin.from("cruza_rooms").delete().in("room_code", roomCodes));
  ok(await admin.from("cruza_puzzles").delete().in("puzzle_id", puzzles.map((p) => p.id)));
});

describeCruzaRepositoryContract("Supabase", () => ({
  repo: recordingRepo,
  puzzles,
  elapse,
  async registryLookup(code) {
    const row = await rooms.findByRoomCode(code);
    return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
  },
}));
