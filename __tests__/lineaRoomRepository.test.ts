import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { describeLineaRepositoryContract } from "./helpers/lineaRoomRepositoryContract";

describeLineaRepositoryContract("In memory", () => {
  const registry = new InMemoryRoomStore();
  let now = Date.UTC(2030, 0, 1);
  return {
    repo: new InMemoryLineaRepository(registry, { now: () => now }),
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
