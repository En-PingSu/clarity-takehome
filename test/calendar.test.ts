import { describe, expect, it } from "vitest";
import { addBusinessDays, businessDaysElapsed, businessDaysUntil, isBusinessDay, localDate, periodEnd, usFederalHolidays } from "../src/calendar/business-days.js";

describe("business-day calendar", () => {
  it("knows the 2026 federal holidays with observed dates", () => {
    const h = Object.fromEntries(usFederalHolidays(2026).map((x) => [x.name, x.date]));
    expect(h["Thanksgiving Day"]).toBe("2026-11-26");
    expect(h["Veterans Day"]).toBe("2026-11-11");
    expect(h["Independence Day"]).toBe("2026-07-03"); // July 4 2026 is a Saturday
    expect(h["Christmas Day"]).toBe("2026-12-25");
    expect(isBusinessDay("2026-11-26")).toBe(false);
    expect(isBusinessDay("2026-11-27")).toBe(true); // day after Thanksgiving is not a federal holiday
  });
  it("counts elapsed business days strictly between dates", () => {
    expect(businessDaysElapsed("2026-11-24", "2026-11-30")).toBe(2);
    expect(businessDaysElapsed("2026-11-25", "2026-11-30")).toBe(1); // decoy d1
    expect(businessDaysElapsed("2026-11-20", "2026-11-30")).toBe(4);
  });
  it("counts business days until a deadline, negative when passed", () => {
    expect(businessDaysUntil("2026-11-30", "2026-11-30")).toBe(0);
    expect(businessDaysUntil("2026-11-30", "2026-12-03")).toBe(3);
    expect(businessDaysUntil("2026-11-30", "2026-11-27")).toBe(-1);
  });
  it("computes periods in calendar or business days", () => {
    expect(periodEnd("2026-10-19", 45, "calendar")).toBe("2026-12-03");
    expect(addBusinessDays("2026-11-25", 1)).toBe("2026-11-27");
    expect(periodEnd("2026-10-26", 30, "business")).toBe("2026-12-09");
  });
  it("converts timestamps to America/Vancouver dates", () => {
    // Current tzdata has British Columbia on UTC-7 all year from 2026.
    expect(localDate("2026-11-30T06:59:00Z")).toBe("2026-11-29");
    expect(localDate("2026-11-30T07:00:00Z")).toBe("2026-11-30");
  });
});
