import { describe, expect, it } from "vitest";
import {
  SEASONS, daylightFor, japanSeason, keyLightDirection, seasonLabel, seasonLook, sunOverSydney, sydneyDateAt, sydneyHour, sydneyTimeLabel,
} from "@/lib/studio/clock";

// 13 November 2026: Sydney is on daylight saving time (UTC+11).
const SYDNEY_NOON = new Date("2026-11-13T01:00:00Z"); // 12:00 in Sydney
const at = (hour: number) => sydneyDateAt(SYDNEY_NOON, hour);

describe("3D office clock: Sydney time", () => {
  it("reads the time of day in Sydney, whatever the computer's own time zone", () => {
    expect(sydneyHour(SYDNEY_NOON)).toBeCloseTo(12, 5);
    expect(sydneyHour(new Date("2026-06-13T04:30:00Z"))).toBeCloseTo(14.5, 5); // winter: UTC+10
    expect(sydneyTimeLabel(new Date("2026-11-13T03:35:00Z"))).toMatch(/2:35\s?pm/);
  });

  it("moves to another time on the same Sydney day (the preview's time slider)", () => {
    expect(sydneyHour(at(6.25))).toBeCloseTo(6.25, 5);
    expect(sydneyHour(at(23.5))).toBeCloseTo(23.5, 5);
  });
});

describe("3D office clock: the sun over Sydney", () => {
  it("is high at midday, down at midnight, and near the horizon at sunrise and sunset", () => {
    expect(sunOverSydney(at(13)).elevation).toBeGreaterThan(65); // November: almost overhead
    expect(sunOverSydney(at(0.5)).elevation).toBeLessThan(-25);
    // Sydney, 13 November: sunrise about 5:45 am, sunset about 7:35 pm.
    expect(Math.abs(sunOverSydney(at(5.75)).elevation)).toBeLessThan(3);
    expect(Math.abs(sunOverSydney(at(19.6)).elevation)).toBeLessThan(3);
  });

  it("knows morning from afternoon", () => {
    expect(sunOverSydney(at(8)).hourAngle).toBeLessThan(0);
    expect(sunOverSydney(at(17)).hourAngle).toBeGreaterThan(0);
  });

  it("has short days in June and long days in December", () => {
    const june = new Date("2026-06-21T07:30:00Z"); // 5:30 pm in Sydney
    const december = new Date("2026-12-21T06:30:00Z"); // 5:30 pm in Sydney
    expect(sunOverSydney(june).elevation).toBeLessThan(0);
    expect(sunOverSydney(december).elevation).toBeGreaterThan(20);
  });
});

describe("3D office clock: light through the day", () => {
  const light = (hour: number) => daylightFor(sunOverSydney(at(hour)));

  it("names the four parts of the day", () => {
    expect(light(5.9).phase).toBe("dawn");
    expect(light(12).phase).toBe("day");
    expect(light(19.4).phase).toBe("sunset");
    expect(light(23).phase).toBe("night");
    expect(light(2).phase).toBe("night");
  });

  it("is bright with the lamps off by day, and dark with lanterns and stars at night", () => {
    expect(light(12)).toMatchObject({ lamps: 0, stars: 0, night: 0 });
    expect(light(12).keyIntensity).toBeGreaterThan(2.5);
    expect(light(23)).toMatchObject({ lamps: 1, stars: 1, night: 1 });
    expect(light(23).keyIntensity).toBeLessThan(0.7);
  });

  it("is pink at dawn and golden at sunset", () => {
    expect(light(5.75).skyHorizon).not.toBe(light(19.6).skyHorizon);
    const red = (hex: string) => parseInt(hex.slice(1, 3), 16);
    const blue = (hex: string) => parseInt(hex.slice(5, 7), 16);
    const sunset = light(19.55).skyHorizon;
    expect(red(sunset)).toBeGreaterThan(blue(sunset) + 60);
  });

  it("changes gradually: no jump from one minute to the next, all day", () => {
    let prev = light(0);
    for (let minute = 1; minute < 24 * 60; minute++) {
      const now = light(minute / 60);
      expect(Math.abs(now.keyIntensity - prev.keyIntensity), `key light at minute ${minute}`).toBeLessThan(0.05);
      expect(Math.abs(now.lamps - prev.lamps), `lamps at minute ${minute}`).toBeLessThan(0.03);
      expect(Math.abs(now.fillIntensity - prev.fillIntensity), `fill light at minute ${minute}`).toBeLessThan(0.02);
      prev = now;
    }
  });

  it("always gives valid colours and a light that comes from above", () => {
    for (let hour = 0; hour < 24; hour += 0.25) {
      const sun = sunOverSydney(at(hour));
      const l = daylightFor(sun);
      for (const c of [l.skyTop, l.skyHorizon, l.keyColor, l.fillSky, l.fillGround]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      const dir = keyLightDirection(sun, l.night);
      expect(Math.hypot(...dir)).toBeCloseTo(1, 5);
      expect(dir[1]).toBeGreaterThan(0.1);
    }
  });
});

describe("3D office clock: seasons follow Japan's calendar", () => {
  const on = (iso: string) => japanSeason(new Date(iso));

  it("spring is March to May, summer June to August, autumn September to November, winter December to February", () => {
    expect(on("2026-03-01T03:00:00Z").season).toBe("spring");
    expect(on("2026-05-31T03:00:00Z").season).toBe("spring");
    expect(on("2026-06-01T03:00:00Z").season).toBe("summer");
    expect(on("2026-08-31T03:00:00Z").season).toBe("summer");
    expect(on("2026-09-01T03:00:00Z").season).toBe("autumn");
    expect(on("2026-11-13T03:00:00Z").season).toBe("autumn");
    expect(on("2026-12-01T03:00:00Z").season).toBe("winter");
    expect(on("2027-01-15T03:00:00Z").season).toBe("winter");
    expect(on("2027-02-28T03:00:00Z").season).toBe("winter");
  });

  it("uses the date in Japan, not the computer's", () => {
    // 28 February 15:30 UTC is already 1 March in Japan.
    expect(on("2027-02-28T15:30:00Z").season).toBe("spring");
  });

  it("knows how far the season has come, also across New Year", () => {
    expect(on("2026-09-01T03:00:00Z").progress).toBe(0);
    expect(on("2026-11-13T03:00:00Z").progress).toBeCloseTo(73 / 91, 2);
    expect(on("2026-12-01T03:00:00Z").progress).toBe(0);
    expect(on("2027-01-15T03:00:00Z").progress).toBeCloseTo(0.5, 1);
    expect(seasonLabel(on("2026-11-13T03:00:00Z"))).toBe("Late autumn");
  });

  it("each season has its own look", () => {
    expect(seasonLook({ season: "spring", progress: 0.4 })).toMatchObject({ drift: "petals", windChime: false, snow: 0 });
    expect(seasonLook({ season: "summer", progress: 0.5 })).toMatchObject({ drift: "none", windChime: true, warmClothes: 0 });
    expect(seasonLook({ season: "autumn", progress: 0.8 })).toMatchObject({ drift: "leaves", camellia: false });
    expect(seasonLook({ season: "winter", progress: 0.5 })).toMatchObject({ drift: "snow", camellia: true, kotatsu: true, warmClothes: 1 });
  });

  it("decorations change gradually across a season", () => {
    for (const season of SEASONS) {
      let prev = seasonLook({ season, progress: 0 });
      for (let day = 1; day <= 90; day++) {
        const now = seasonLook({ season, progress: day / 90 });
        expect(Math.abs(now.driftAmount - prev.driftAmount), `${season} day ${day}`).toBeLessThan(0.05);
        expect(Math.abs(now.warmClothes - prev.warmClothes), `${season} day ${day}`).toBeLessThan(0.05);
        expect(Math.abs(now.canopyFullness - prev.canopyFullness), `${season} day ${day}`).toBeLessThan(0.05);
        prev = now;
      }
    }
  });
});
