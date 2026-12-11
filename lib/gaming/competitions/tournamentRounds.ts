import { randomInt, randomUUID } from "node:crypto";
import { buildTournamentPlan, type TournamentStructure } from "./tournamentStructure";

type Side = "A" | "B";
type Player = { id: string; name: string };
type Team = Player & { roster: Player[]; leader: boolean; related: boolean };
type Score = { a: number; b: number; shootout: Side | null };
type Report = Score & { actor: string; players: string[] };
type Match = {
  id: string; round: number; number: number; A?: string; B?: string;
  date?: string; change?: { id: string; date: string | null; reason: string };
  decision?: string; reports: Partial<Record<Side, Report>>; result?: Score;
  reason?: string; goals: { id: string; scorer: string; side: Side }[];
};
type Season = { order: string[]; lots: string[]; matches: Match[] };
export type RoundContext = TournamentStructure & {
  host: boolean; admin: boolean; today: string; venue: string; revision: number;
  teams: Team[]; season: Season | null; token: string; state: string; minimumParticipants: number;
};

export class TournamentError extends Error {}
function check(value: unknown, message = "This action is unavailable. Refresh the tournament."): asserts value {
  if (!value) throw new TournamentError(message);
}
function shuffle(ids: string[]) {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}
function draw(ctx: RoundContext): Season {
  check(ctx.host && !ctx.season && ctx.teams.length === ctx.teamCount && ctx.state === "TEAM_REGISTRATION_OPEN");
  const order = shuffle(ctx.teams.map(t => t.id));
  const plan = buildTournamentPlan({ kind: ctx.kind, teamCount: ctx.teamCount } as TournamentStructure);
  const base = (round: number, number: number): Match => ({ id: randomUUID(), round, number, reports: {}, goals: [] });
  const matches = plan.kind === "LEAGUE"
    ? plan.matches.map((m,i) => ({ ...base(m.round, i % Math.floor(order.length/2) + 1), A: order[m.home-1], B: order[m.away-1] }))
    : plan.matches.map(m => ({ ...base(m.round,m.match),
        A: m.teamA.kind === "DRAW_POSITION" ? order[m.teamA.position-1] : undefined,
        B: m.teamB.kind === "DRAW_POSITION" ? order[m.teamB.position-1] : undefined }));
  // An independent, immutable permutation breaks residual ties only once all results are in.
  return { order, matches, lots: shuffle([...order]) };
}
function winner(m: Match) {
  const s = m.result;
  return !s ? null : s.a === s.b ? (s.shootout ? m[s.shootout] : null) : s.a > s.b ? m.A : m.B;
}
function points(m: Match, id: string) { return winner(m) === id ? 3 : winner(m) ? 0 : 1; }
export function standings(season: Season) {
  const games = season.matches.filter(m => m.result);
  const rows = season.order.map(id => {
    const row = { id, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, gd: 0, points: 0, byLot: false };
    for (const m of games) {
      if (m.A !== id && m.B !== id) continue;
      const p = points(m,id);
      row.played++;
      row.points += p;
      row[p === 3 ? "won" : p === 1 ? "drawn" : "lost"]++;
      row.gf += m.A === id ? m.result!.a : m.result!.b;
      row.ga += m.A === id ? m.result!.b : m.result!.a;
    }
    row.gd = row.gf - row.ga;
    return row;
  });
  type Rows = typeof rows;
  function group(input: Rows, key: (r: Rows[number]) => number) {
    const keys = new Set(input.map(key));
    return [...keys].sort((a,b) => b-a).map(k => input.filter(r => key(r) === k));
  }
  function tied(input: Rows): Rows {
    if (input.length < 2) return input;
    const ids = new Set(input.map(r => r.id));
    const mutual = games.filter(m => ids.has(m.A!) && ids.has(m.B!));
    const groups = group(input, r => mutual.reduce((sum,m) =>
      sum + (m.A === r.id || m.B === r.id ? points(m,r.id) : 0), 0));
    if (groups.length > 1) return groups.flatMap(tied);
    return group(input, r => r.gd).flatMap(equal => group(equal, r => r.gf).flatMap(last => {
      if (last.length > 1 && games.length === season.matches.length) {
        last.forEach(r => r.byLot = true);
        last.sort((a,b) => season.lots.indexOf(a.id)-season.lots.indexOf(b.id));
      }
      return last;
    }));
  }
  return group(rows, r => r.points).flatMap(tied);
}

function access(ctx: RoundContext, m: Match, actor: string) {
  const teams = ctx.teams.filter(t => t.id === m.A || t.id === m.B);
  const leaders = teams.filter(t => t.leader);
  const team = leaders.length === 1 && !ctx.host ? leaders[0] : undefined;
  const side: Side | null = team ? team.id === m.A ? "A" : "B" : null;
  const neutral = !teams.some(t => t.related || t.leader || t.roster.some(p => p.id === actor));
  const host = ctx.host && neutral;
  const both = !!m.reports.A && !!m.reports.B;
  const either = !!m.reports.A || !!m.reports.B;
  const open = !m.result && !!m.A && !!m.B && ctx.state === "TEAM_REGISTRATION_OPEN";
  const ready = open && !!m.date && !m.change && m.date <= ctx.today;
  return { team, side, flags: {
    canAssignDate: open && host && !m.date,
    canRequestDate: open && !!side && !!m.date && !m.change && !either,
    canDecideDate: open && host && !!m.change,
    canReport: ready && !!side && !m.reports[side],
    canResolve: ready && both && neutral && (host || ctx.admin),
    canRecover: ready && !both && host && m.date! < ctx.today,
    canCorrect: !!m.result && host,
    canAddGoal: !!m.result && !!side && !!m.reports[side] && m.goals.filter(g => g.side === side).length < (side === "A" ? m.result.a : m.result.b),
  }};
}
function status(m: Match) {
  return m.result ? "CLOSED" : m.reports.A && m.reports.B ? "DISPUTED" : m.reports.A || m.reports.B ? "WAITING" : "OPEN";
}
export function roundView(ctx: RoundContext, actor: string, id?: string | null) {
  const s = ctx.season;
  if (!s) return id ? null : { canDraw: ctx.host, matches: [] };
  if (id) {
    const m = s.matches.find(x => x.id === id);
    if (!m || !m.A || !m.B) return null;
    const { flags, team, side } = access(ctx,m,actor);
    if (!team && !ctx.host && !flags.canResolve) return null;
    const score = (r: Score) => ({ a:r.a,b:r.b,shootout:r.shootout });
    return { ...flags, league: ctx.kind === "LEAGUE", status: status(m), venue:ctx.venue, matchDate:m.date,
      dateStatus:m.change ? "REQUEST" : m.decision, proposedDate:m.change?.date, dateReason:m.change?.reason, requestId:m.change?.id,
      minimumParticipants:ctx.minimumParticipants, roster:team?.roster, scorers:team?.roster.filter(p => side && m.reports[side]?.players.includes(p.id)),
      scores:flags.canResolve ? [score(m.reports.A!),score(m.reports.B!)] : undefined };
  }
  const table = ctx.kind === "LEAGUE" ? standings(s) : [];
  const complete = s.matches.every(m => m.result);
  return { teams:ctx.teams.map(({id,name}) => ({id,name})), table, complete,
    champion:complete ? table[0]?.id ?? winner(s.matches[s.matches.length-1]) : null,
    matches:s.matches.map(m => ({ id:m.id,round:m.round,number:m.number,A:m.A,B:m.B,date:m.date,status:status(m),
      result:m.result,winner:winner(m), controls:!!m.A && !!m.B && (ctx.host || !!access(ctx,m,actor).team || access(ctx,m,actor).flags.canResolve) })) };
}
function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10) === value;
}
function score(value: unknown, league: boolean): Score {
  check(value && typeof value === "object");
  const { teamAScore:a,teamBScore:b,shootoutWinner:shootout } = value as Record<string,unknown>;
  check(typeof a === "number" && typeof b === "number" && [a,b].every(n => Number.isInteger(n) && n>=0 && n<=2147483647), "Enter whole, nonnegative scores.");
  check(shootout === null || shootout === "A" || shootout === "B");
  check(league ? shootout === null : (a === b) === (shootout !== null), "Only a tied knockout match requires a shootout winner.");
  return {a,b,shootout};
}
export function transition(ctx: RoundContext, actor:string, id:string|null, body:Record<string,unknown>) {
  if (!id) {
    check(body.draw === true && Object.keys(body).length === 1);
    return { season:draw(ctx), action:"DRAW", status:"DRAWN" };
  }
  const season = ctx.season;
  const m = season?.matches.find(x => x.id === id);
  check(season && m && m.A && m.B);
  const { flags:f,side,team } = access(ctx,m,actor);
  const save = (action:string, state = status(m)) => ({ season, action, status:state });
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  check(reason.length <= 280);
  if ("dateAction" in body) {
    const { dateAction:action,matchDate:date } = body;
    if (action === "REQUEST") {
      check(f.canRequestDate && reason && (date === null || validDate(date) && date !== m.date));
      m.change = { id:randomUUID(),date,reason };
    } else if (action === "ASSIGN") {
      check(f.canAssignDate && validDate(date));
      m.date = date;
    } else {
      check(f.canDecideDate && body.requestId === m.change?.id && (action === "APPROVE" || action === "REJECT"));
      if (action === "APPROVE") { check(validDate(date) && date !== m.date); m.date = date; }
      delete m.change;
    }
    m.decision = action;
    return save(action);
  }
  if ("goalId" in body) {
    check(f.canAddGoal && side && typeof body.goalId === "string" && /^[a-f0-9-]{36}$/i.test(body.goalId)
      && typeof body.scorerId === "string" && m.reports[side]?.players.includes(body.scorerId));
    check(!m.goals.some(g => g.id === body.goalId));
    m.goals.push({id:body.goalId,scorer:body.scorerId,side});
    return save("GOAL","GOAL_RECORDED");
  }
  let result:Score;
  const league = ctx.kind === "LEAGUE";
  const prior = winner(m);
  let action = "REPORT";
  if ("participantIds" in body) {
    const players = body.participantIds;
    check(f.canReport && side && team && Array.isArray(players) && players.length>=ctx.minimumParticipants && new Set(players).size===players.length
      && players.every(p => team.roster.some(t => t.id === p)), `Select at least ${ctx.minimumParticipants} distinct players from your roster.`);
    result = score(body,league);
    const other = m.reports[side === "A" ? "B" : "A"];
    check(other?.actor !== actor);
    m.reports[side] = {...result,actor,players};
    if (!other || other.a !== result.a || other.b !== result.b || other.shootout !== result.shootout) return save(action);
  } else {
    check(reason, "Give a reason for this decision.");
    if ("correctedScore" in body) {
      check(f.canCorrect);
      result = score(body.correctedScore,league);
      action = "CORRECT";
    } else if ("selectedReport" in body) {
      check(f.canResolve && (body.selectedReport === "A" || body.selectedReport === "B"));
      const {a,b,shootout} = m.reports[body.selectedReport]!;
      result = {a,b,shootout};
      action = "RESOLVE";
    } else if ("forfeitingSide" in body) {
      check(f.canRecover && (body.forfeitingSide === "A" || body.forfeitingSide === "B"));
      const lost = body.forfeitingSide === "A";
      result = {a:lost?0:3,b:lost?3:0,shootout:null};
      action = "FORFEIT";
    } else {
      check(f.canRecover || f.canResolve);
      result = score(body.officialScore,league);
      action = "OFFICIAL";
    }
    m.reason = reason;
  }
  m.result = result;
  if (action === "CORRECT") m.goals = [];
  if (!league && prior !== winner(m)) {
    const next = season.matches.find(x => x.round === m.round+1 && x.number === Math.ceil(m.number/2));
    if (next) {
      check(!next.result && !next.reports.A && !next.reports.B && !next.change, "The next match already has activity. Contact URBANO for review.");
      next[m.number%2 ? "A" : "B"] = winner(m)!;
      if (prior) delete next.date;
    }
  }
  return save(action);
}
