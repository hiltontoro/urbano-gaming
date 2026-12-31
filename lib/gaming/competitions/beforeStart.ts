export class BeforeCompetitionStartError extends Error {
  constructor() {
    super("A match cannot be scheduled before the competition starts.");
    this.name = "BeforeCompetitionStartError";
  }
}
