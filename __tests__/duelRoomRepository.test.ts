import { describeDuelRepositoryContract } from "./helpers/duelRoomRepositoryContract";
import { memoryDuelWorld } from "./helpers/duelRoomMemory";

describeDuelRepositoryContract("In memory", () => {
  const world = memoryDuelWorld();
  return {
    repo: world.repo,
    async seedCategory(count) {
      return world.seedCategory(count);
    },
    async seedImageCategory(count) {
      return world.seedImageCategory(count);
    },
    async elapse(roomId, ms) {
      world.repo.rewind(roomId, ms);
    },
    async registryLookup(code) {
      const row = world.registry.findByRoomCode(code);
      return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
    },
    async occupyCode(code) {
      world.registry.register(code, "SESSION", "some-session");
    },
    async reportCount(roomId) {
      return world.repo.reports.filter((r) => r.roomId === roomId).length;
    },
  };
});
