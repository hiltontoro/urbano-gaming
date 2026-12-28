-- Soccer 9v9, 10v10 and 11v11 (Founder, 2026-12-28): three registry rows, and the limits that stopped at 8 players on the field and a
-- roster of 16 are widened to 11 and 23. Re-runnable. Existing rows and competitions are not changed.
begin;

alter table competition_format_rules drop constraint if exists competition_format_rules_key_closed_set;
alter table competition_format_rules add constraint competition_format_rules_key_closed_set
  check (format_key in ('SOCCER_5V5', 'SOCCER_6V6', 'SOCCER_7V7', 'SOCCER_8V8', 'SOCCER_9V9', 'SOCCER_10V10', 'SOCCER_11V11'));
alter table competition_format_rules drop constraint if exists competition_format_rules_players_range;
alter table competition_format_rules add constraint competition_format_rules_players_range check (players_on_field between 5 and 11);

alter table competition_planning_revisions drop constraint if exists competition_planning_revisions_roster_range;
alter table competition_planning_revisions add constraint competition_planning_revisions_roster_range
  check (roster_minimum between 1 and 23 and roster_maximum between 1 and 23 and roster_minimum <= roster_maximum);
alter table competition_registration_freezes drop constraint if exists competition_registration_freezes_roster_range;
alter table competition_registration_freezes add constraint competition_registration_freezes_roster_range
  check (roster_minimum >= 1 and roster_maximum <= 23 and roster_minimum <= roster_maximum);
alter table competition_lifetime_freezes drop constraint if exists competition_lifetime_freezes_roster_range;
alter table competition_lifetime_freezes add constraint competition_lifetime_freezes_roster_range
  check (roster_minimum >= 1 and roster_maximum <= 23 and roster_minimum <= roster_maximum);

insert into competition_format_rules (
  format_key, players_on_field, minimum_to_start_or_continue, minimum_actual_participants_normal_result,
  roster_default_minimum, roster_default_maximum, roster_minimum_range_low, roster_minimum_range_high,
  roster_maximum_range_low, roster_maximum_range_high, roster_absolute_maximum,
  halves, minutes_per_half, halftime_minutes, pitch_transition_minutes, minimum_team_rest_minutes, knockout_shootout_reserve_minutes
) values
  ('SOCCER_9V9', 9, 8, 8, 9, 16, 9, 16, 9, 18, 18, 2, 25, 5, 10, 60, 15),
  ('SOCCER_10V10', 10, 9, 9, 10, 18, 10, 18, 10, 20, 20, 2, 30, 10, 10, 60, 15),
  ('SOCCER_11V11', 11, 7, 7, 11, 23, 11, 23, 11, 23, 23, 2, 45, 10, 10, 90, 15)
on conflict (format_key) do nothing;

commit;
