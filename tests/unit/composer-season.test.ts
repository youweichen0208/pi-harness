import { expect, it } from "vitest";
import { localSeason, untilTomorrow } from "../../web/src/composer-season.js";

it("uses the local calendar and switches at midnight across all twelve months", () => {
	const seasons = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"];
	for (const year of [2024, 2026]) {
		for (const [month, season] of seasons.entries()) {
			const date = new Date(year, month + 1, 0, 23, 59, 59, 998);
			expect(localSeason(date)).toBe(season);
			expect(untilTomorrow(date)).toBe(2);
			expect(localSeason(new Date(date.getTime() + untilTomorrow(date)))).toBe(seasons[(month + 1) % 12]);
		}
	}
});
