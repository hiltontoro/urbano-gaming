import { describe, expect, it } from "vitest";

import { CommunityVotingError } from "../lib/gaming/communityVoting/types";
import { describeInstant, requireTimeZone, resolveLocalInstant, resolveSchedule, supportedTimeZones } from "../lib/gaming/communityVoting/contest/localTime";
import { retentionDueFrom } from "../lib/gaming/communityVoting/contest/configuredOperations";

/**
 * UG-IV-VOTING-NEW-EVENT-002 — zones and local times of a configured contest. The conversion is the server's: a local time that does not exist or is
 * ambiguous is REFUSED, never corrected, and the offset is only ever accepted when the zone really has it. Pure: no clock, no database.
 */

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommunityVotingError);
    return (e as CommunityVotingError).code;
  }
  return null;
};

describe("the zones the server can convert", () => {
  it("accepts plain IANA names the runtime knows and UTC, and refuses everything else", () => {
    expect(requireTimeZone("America/Tegucigalpa")).toBe("America/Tegucigalpa");
    expect(requireTimeZone("UTC")).toBe("UTC");
    expect(supportedTimeZones().has("America/New_York")).toBe(true);
    // an alias the runtime lists under another canonical name is still a zone a contest can use
    expect(requireTimeZone("Asia/Kolkata")).toBe("Asia/Kolkata");
    for (const bad of ["Mars/Olympus", "", " America/New_York", "america new york", "EST", "MST", 5, null, undefined, "A".repeat(80), "../etc/passwd", "America/", "/UTC"]) {
      expect(code(() => requireTimeZone(bad as never)), String(bad)).toBe("ZONE_UNSUPPORTED");
    }
  });
});

describe("a local time in the contest's zone", () => {
  it("converts a time in a zone without daylight saving (no offset needed)", () => {
    const r = resolveLocalInstant("2026-10-31T20:00", "America/Tegucigalpa");
    expect(r).toEqual({ local: "2026-10-31T20:00", date: "2026-10-31", time: "20:00", zone: "America/Tegucigalpa", offset: "-06:00", utc: "2026-11-01T02:00:00.000Z" });
    expect(resolveLocalInstant("2026-11-02T00:00", "America/Tegucigalpa").utc).toBe("2026-11-02T06:00:00.000Z");
    expect(resolveLocalInstant("2026-11-01T05:30", "Asia/Kolkata").utc).toBe("2026-11-01T00:00:00.000Z");
    expect(resolveLocalInstant("2026-11-01T12:00", "UTC").offset).toBe("+00:00");
  });

  it("uses the offset the zone has on THAT date (daylight saving), not today's", () => {
    expect(resolveLocalInstant("2027-07-01T12:00", "America/New_York")).toMatchObject({ offset: "-04:00", utc: "2027-07-01T16:00:00.000Z" });
    expect(resolveLocalInstant("2027-12-01T12:00", "America/New_York")).toMatchObject({ offset: "-05:00", utc: "2027-12-01T17:00:00.000Z" });
    expect(resolveLocalInstant("2027-07-01T12:00", "Europe/Berlin")).toMatchObject({ offset: "+02:00" });
    expect(resolveLocalInstant("2027-01-01T12:00", "Europe/Berlin")).toMatchObject({ offset: "+01:00" });
  });

  it("REFUSES a local time that does not exist (the hour a spring-forward skips), with or without an offset — never adjusts it", () => {
    expect(code(() => resolveLocalInstant("2027-03-14T02:30", "America/New_York"))).toBe("LOCAL_TIME_NONEXISTENT");
    expect(code(() => resolveLocalInstant("2027-03-14T02:30-05:00", "America/New_York"))).toBe("LOCAL_TIME_NONEXISTENT");
    expect(code(() => resolveLocalInstant("2027-03-28T02:15", "Europe/Berlin"))).toBe("LOCAL_TIME_NONEXISTENT");
    // the neighbours on both sides exist
    expect(resolveLocalInstant("2027-03-14T01:59", "America/New_York").offset).toBe("-05:00");
    expect(resolveLocalInstant("2027-03-14T03:00", "America/New_York").offset).toBe("-04:00");
    // a half-hour shift: Lord Howe skips 02:00–02:29 on 2027-10-03
    expect(code(() => resolveLocalInstant("2027-10-03T02:10", "Australia/Lord_Howe"))).toBe("LOCAL_TIME_NONEXISTENT");
    expect(resolveLocalInstant("2027-10-03T02:30", "Australia/Lord_Howe").offset).toBe("+11:00");
  });

  it("REFUSES an ambiguous local time (the hour a fall-back repeats) unless the offset chooses one of the two instants", () => {
    expect(code(() => resolveLocalInstant("2027-11-07T01:30", "America/New_York"))).toBe("LOCAL_TIME_AMBIGUOUS");
    expect(code(() => resolveLocalInstant("2027-10-31T02:30", "Europe/Berlin"))).toBe("LOCAL_TIME_AMBIGUOUS");
    const first = resolveLocalInstant("2027-11-07T01:30-04:00", "America/New_York");
    const second = resolveLocalInstant("2027-11-07T01:30-05:00", "America/New_York");
    expect(first).toMatchObject({ offset: "-04:00", utc: "2027-11-07T05:30:00.000Z" });
    expect(second).toMatchObject({ offset: "-05:00", utc: "2027-11-07T06:30:00.000Z" });
    expect(Date.parse(second.utc) - Date.parse(first.utc)).toBe(3_600_000);
    // an offset the zone does NOT have at that time is not accepted either
    expect(code(() => resolveLocalInstant("2027-11-07T01:30+01:00", "America/New_York"))).toBe("SCHEDULE_INVALID");
    // a half-hour repetition: Lord Howe repeats 01:30–01:59 on 2027-04-04
    expect(code(() => resolveLocalInstant("2027-04-04T01:45", "Australia/Lord_Howe"))).toBe("LOCAL_TIME_AMBIGUOUS");
    expect(resolveLocalInstant("2027-04-04T01:45+11:00", "Australia/Lord_Howe").utc).not.toBe(resolveLocalInstant("2027-04-04T01:45+10:30", "Australia/Lord_Howe").utc);
  });

  it("accepts an offset only when it is the zone's own at that instant, also when nothing is ambiguous", () => {
    expect(resolveLocalInstant("2026-10-31T20:00-06:00", "America/Tegucigalpa").utc).toBe("2026-11-01T02:00:00.000Z");
    expect(code(() => resolveLocalInstant("2026-10-31T20:00-05:00", "America/Tegucigalpa"))).toBe("SCHEDULE_INVALID");
    expect(code(() => resolveLocalInstant("2026-10-31T20:00+00:00", "America/Tegucigalpa"))).toBe("SCHEDULE_INVALID");
  });

  it("refuses seconds, the Z suffix, whitespace, a date that is not on the calendar, 24:00 and anything that is not a local time", () => {
    for (const bad of [
      "2026-10-31T20:00:00",
      "2026-10-31T20:00Z",
      "2026-10-31T20:00:00Z",
      " 2026-10-31T20:00",
      "2026-10-31T20:00 ",
      "2026-10-31 20:00",
      "2026-02-30T10:00",
      "2027-02-29T10:00",
      "2026-13-01T10:00",
      "2026-10-31T24:00",
      "2026-10-31T20:60",
      "2026-10-31T20:00-6",
      "31/10/2026 20:00",
      "",
    ]) {
      expect(code(() => resolveLocalInstant(bad, "America/Tegucigalpa")), JSON.stringify(bad)).toBe("SCHEDULE_INVALID");
    }
    for (const bad of [null, undefined, 20261031, {}, ["2026-10-31T20:00"]]) expect(code(() => resolveLocalInstant(bad, "UTC")), String(bad)).toBe("SCHEDULE_INVALID");
    expect(resolveLocalInstant("2028-02-29T10:00", "UTC").utc).toBe("2028-02-29T10:00:00.000Z"); // a real leap day
  });

  it("describes an instant in the zone (date, time, offset) the same way it parsed one — a round trip", () => {
    for (const zone of ["America/Tegucigalpa", "America/New_York", "Europe/Berlin", "Asia/Kolkata", "Australia/Lord_Howe"]) {
      for (const local of ["2027-01-15T09:05", "2027-07-15T23:45", "2027-03-13T12:00", "2027-11-08T00:00"]) {
        const r = resolveLocalInstant(local, zone);
        expect(describeInstant(r.utc, zone)).toEqual(r);
      }
    }
    expect(describeInstant(new Date("2026-11-02T06:00:00Z"), "America/Tegucigalpa")).toMatchObject({ date: "2026-11-02", time: "00:00", offset: "-06:00" });
  });
});

describe("the contest's one schedule", () => {
  const base = { registrationOpensAt: "2026-10-31T20:00", contestantCutoffAt: "2026-10-31T23:00", votingOpensAt: "2026-10-31T23:00", votingClosesAt: "2026-11-01T00:00" };

  it("resolves the four times and says whether the voting crosses local midnight, with the local date of each", () => {
    const r = resolveSchedule(base, "America/Tegucigalpa");
    expect(r.instants.votingClosesAt.utc).toBe("2026-11-01T06:00:00.000Z");
    expect(r.votingCrossesMidnight).toBe(true);
    expect(r.localDates).toEqual({ registrationOpensAt: "2026-10-31", contestantCutoffAt: "2026-10-31", votingOpensAt: "2026-10-31", votingClosesAt: "2026-11-01" });
    // a closing at 23:59 of the same day does not cross; a closing at 00:00 of the SAME date is before its opening and is refused
    expect(resolveSchedule({ ...base, votingClosesAt: "2026-10-31T23:59" }, "America/Tegucigalpa").votingCrossesMidnight).toBe(false);
    expect(code(() => resolveSchedule({ ...base, votingClosesAt: "2026-10-31T00:00" }, "America/Tegucigalpa"))).toBe("SCHEDULE_INVALID");
  });

  it("requires all four times, in order, and applies the zone to each", () => {
    for (const f of ["registrationOpensAt", "contestantCutoffAt", "votingOpensAt", "votingClosesAt"] as const) {
      expect(code(() => resolveSchedule({ ...base, [f]: undefined }, "UTC")), f).toBe("SCHEDULE_INVALID");
      expect(code(() => resolveSchedule({ ...base, [f]: null }, "UTC")), f).toBe("SCHEDULE_INVALID");
    }
    expect(code(() => resolveSchedule({ ...base, registrationOpensAt: "2026-11-01T01:00" }, "UTC"))).toBe("SCHEDULE_INVALID"); // after the cutoff
    expect(code(() => resolveSchedule({ ...base, votingOpensAt: "2026-11-01T00:00", votingClosesAt: "2026-11-01T00:00" }, "UTC"))).toBe("SCHEDULE_INVALID"); // opening not before closing
    expect(code(() => resolveSchedule(base, "Mars/Olympus"))).toBe("ZONE_UNSUPPORTED");
    // a schedule across a clock change is judged on the INSTANTS: 02:30 does not exist
    expect(code(() => resolveSchedule({ ...base, registrationOpensAt: "2027-03-14T00:00", contestantCutoffAt: "2027-03-14T02:30", votingOpensAt: "2027-03-14T03:30", votingClosesAt: "2027-03-14T05:00" }, "America/New_York"))).toBe("LOCAL_TIME_NONEXISTENT");
  });
});

describe("the deletion date: seven periods of 24 hours after the last close, in exact hours", () => {
  it("is exactly 168 hours later — also across a clock change", () => {
    const close = "2027-11-06T20:00:00.000Z"; // the evening before New York falls back
    expect(Date.parse(retentionDueFrom(close)) - Date.parse(close)).toBe(7 * 24 * 3_600_000);
    expect(retentionDueFrom(close)).toBe("2027-11-13T20:00:00.000Z");
    // seven CALENDAR days in New York would land an hour later in UTC: the fixed rule does not
    expect(describeInstant(retentionDueFrom(close), "America/New_York")).toMatchObject({ date: "2027-11-13", time: "15:00", offset: "-05:00" });
    expect(describeInstant(close, "America/New_York")).toMatchObject({ date: "2027-11-06", time: "16:00", offset: "-04:00" });
  });
});
