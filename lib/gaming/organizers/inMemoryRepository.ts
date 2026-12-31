import { randomUUID } from "crypto";
import type { OrganizerRepository } from "./repository";
import type { EarlyRequest, OrganizerKind } from "./types";

export class InMemoryOrganizerRepository implements OrganizerRepository {
  private permissions = new Set<string>();
  private requests: EarlyRequest[] = [];

  async kindsOf(gamingMemberId: string) {
    return (await this.listPermissions()).filter((p) => p.gamingMemberId === gamingMemberId).map((p) => p.kind);
  }
  async listPermissions() {
    return [...this.permissions].map((key) => {
      const [gamingMemberId, kind] = key.split("|");
      return { gamingMemberId, kind: kind as OrganizerKind };
    });
  }
  async grant({ gamingMemberId, kind }: { gamingMemberId: string; kind: OrganizerKind }) {
    this.permissions.add(`${gamingMemberId}|${kind}`);
  }
  async revoke({ gamingMemberId, kind }: { gamingMemberId: string; kind: OrganizerKind }) {
    this.permissions.delete(`${gamingMemberId}|${kind}`);
  }
  async saveRequest(input: { gamingMemberId: string; kind: OrganizerKind; name: string; startsAt: string }) {
    this.requests = this.requests.filter((r) => !(r.gamingMemberId === input.gamingMemberId && r.kind === input.kind && r.status === "PENDING"));
    this.requests.unshift({ ...input, requestId: randomUUID(), status: "PENDING", createdAt: new Date().toISOString() });
  }
  async listRequests(filter: { gamingMemberId?: string; status?: "PENDING" }) {
    return this.requests
      .filter((r) => (!filter.gamingMemberId || r.gamingMemberId === filter.gamingMemberId) && (!filter.status || r.status === filter.status))
      .map((r) => ({ ...r }));
  }
  async decideRequest({ requestId, accept }: { requestId: string; accept: boolean }) {
    const found = this.requests.find((r) => r.requestId === requestId && r.status === "PENDING");
    if (!found) return false;
    found.status = accept ? "APPROVED" : "REJECTED";
    return true;
  }
  async spendRequest(input: { gamingMemberId: string; kind: OrganizerKind; startsAt: string }) {
    const found = this.requests.find(
      (r) => r.gamingMemberId === input.gamingMemberId && r.kind === input.kind && r.status === "APPROVED" && Date.parse(r.startsAt) <= Date.parse(input.startsAt)
    );
    if (!found) return null;
    found.status = "USED";
    return found.requestId;
  }
  async restoreRequest(requestId: string) {
    const found = this.requests.find((r) => r.requestId === requestId && r.status === "USED");
    if (found) found.status = "APPROVED";
  }
}
