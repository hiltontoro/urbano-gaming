import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const directory = new URL("../supabase/migrations/", import.meta.url);
const filename = "20261205120000_competition_lifetime_match_results.sql";
const sql = readFileSync(new URL(filename, directory), "utf8");
const code = sql.replace(/^\s*--.*$/gm, "");

describe("lifetime match results migration", () => {
  it("appends the migration without destructive data statements or hosted URLs", () => {
    const migrations = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort();
    const competitionMigrations = [filename, "20261206120000_competition_captain_match_reports.sql", "20261209120000_competition_captain_report_recovery.sql", "20261210120000_competition_tournament_structure.sql", "20261211120000_enable_structured_soccer_formats.sql"];
    expect(migrations.filter(name => competitionMigrations.includes(name))).toEqual(competitionMigrations);
    expect(code).not.toMatch(/\b(?:drop\s+table|delete\s+from)\b|^\s*truncate\b/im);
    expect(sql).not.toMatch(/https?:\/\/|Level 33/i);
  });

  it("pins every function search path and keeps helpers private", () => {
    const definitions = [...code.matchAll(/create (?:or replace )?function (\w+)\([\s\S]*?\$function\$;/gi)];
    expect(definitions).toHaveLength(12);
    for (const [definition, name] of definitions) {
      expect(definition).toMatch(/set search_path = public, pg_temp/i);
      expect(code).toMatch(new RegExp(`revoke all on function ${name}\\([^;]*\\) from public, anon, authenticated;`, "i"));
      if (name.endsWith("_atomically")) continue;
      expect(code).toMatch(new RegExp(`revoke all on function ${name}\\([^;]*\\) from service_role;`, "i"));
    }
    expect([...code.matchAll(/grant execute on function (\w+)\([^;]*\) to ([^;]+);/gi)].map((match) => match.slice(1))).toEqual([
      ["create_lifetime_matches_atomically", "service_role"],
      ["submit_lifetime_match_result_atomically", "service_role"],
    ]);
  });

  it("allows arranged fixtures and protects the match record at commit time", () => {
    expect(code).toContain("check ((scheduled_at is null) = (lifetime_competition_draw_id is not null))");
    expect(code).toContain("alter table competition_lifetime_match_records enable row level security;");
    expect(code).toContain("revoke all on table competition_lifetime_match_records from public, anon, authenticated, service_role;");
    expect(code.match(/grant [^;]+ on table competition_lifetime_match_records to [^;]+;/gi)).toEqual([
      "grant select on table competition_lifetime_match_records to service_role;",
    ]);
    const deferred = code.match(/create constraint trigger [^;]*;/gi) ?? [];
    expect(deferred).toHaveLength(2);
    for (const trigger of deferred) expect(trigger).toMatch(/deferrable initially deferred/i);
  });
});
