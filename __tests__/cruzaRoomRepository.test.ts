import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { describeCruzaRepositoryContract } from "./helpers/cruzaRoomRepositoryContract";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";

describeCruzaRepositoryContract("In memory", () => {
  const registry = new InMemoryRoomStore();
  const puzzles = samplePuzzles();
  let now = Date.UTC(2030, 0, 1);
  return {
    repo: new InMemoryCruzaRepository(registry, { now: () => now, puzzles }),
    puzzles,
    // One clock for every room: each test has its own, so moving it only matters to that one.
    async elapse(_roomId, ms) {
      now += ms;
    },
    async registryLookup(code) {
      const row = registry.findByRoomCode(code);
      return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
    },
  };
});
