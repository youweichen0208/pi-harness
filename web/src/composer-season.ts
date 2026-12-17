export type Season = "spring" | "summer" | "autumn" | "winter";
export type SceneMode = "auto" | "still" | "off";

export function localSeason(date: Date): Season {
	const month = date.getMonth() + 1;
	return month < 3 || month === 12 ? "winter" : month < 6 ? "spring" : month < 9 ? "summer" : "autumn";
}

// Construct the next local midnight so daylight-saving transitions do not shift a boundary.
export function untilTomorrow(date: Date) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime() - date.getTime();
}
