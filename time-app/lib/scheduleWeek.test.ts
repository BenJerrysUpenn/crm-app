// The schedule week runs Monday to Sunday (withers-ventures-home #905).
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";

import { addDays } from "./coverage.ts";
import { nyToday } from "./metrics/dates.ts";
import { mondayOf, shortWeekday } from "./scheduleWeek.ts";

test("every day of a week lands on its Monday", () => {
  // 2026-11-30 is a Monday; 2026-12-06 is the Sunday that ends its week.
  for (let i = 0; i < 7; i++) assert.equal(mondayOf(addDays("2026-11-30", i)), "2026-11-30");
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");
});

test("an old Sunday link lands on the week that Sunday ends, not the next", () => {
  assert.equal(mondayOf("2026-12-13"), "2026-12-07");
});

test("weeks across a month and a year end", () => {
  assert.equal(mondayOf("2027-01-01"), "2026-12-28");
  assert.equal(mondayOf("2026-03-01"), "2026-02-23");
});

test("with no day, the week holding today in New York", () => {
  // 03:00 UTC on Mon 12-14 is still Sunday 12-13 in New York.
  const lateSunday = new Date("2026-12-14T03:00:00Z");
  assert.equal(nyToday(lateSunday), "2026-12-13");
  assert.equal(mondayOf(undefined, lateSunday), "2026-12-07");
  assert.equal(mondayOf(undefined, new Date("2026-12-14T15:00:00Z")), "2026-12-14");
});

test("short weekday names, Monday first across a schedule week", () => {
  const week = Array.from({ length: 7 }, (_, i) => shortWeekday(addDays("2026-12-14", i)));
  assert.deepEqual(week, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
});
