export function overlap(a, b) {
	return a.start < b.end && b.start < a.end;
}

export async function openCalendar({ directory, staff }) {
	throw new Error("Scheduling is not yet available");
}
