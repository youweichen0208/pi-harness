// Chromium may deliver one wheel input over several paints. Wait until both
// the scrolling element and the virtualized transcript have stopped moving.
export async function waitForChatScroll(page, minimumDistance) {
	await page.locator(".messages").evaluate((el, minimum) => new Promise((resolve, reject) => {
		const deadline = performance.now() + 5000;
		let previous, stable = 0;
		const measure = () => {
			const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
			const reached = minimum === 0 ? distance < 1 : distance > minimum;
			const position = [el.scrollTop, el.scrollHeight, el.clientHeight].join("/");
			stable = reached && position === previous ? stable + 1 : 0;
			if (stable >= 4) return resolve();
			if (performance.now() > deadline) return reject(Error(`Unsettled scroll at ${position}, distance ${distance}`));
			previous = position;
			requestAnimationFrame(measure);
		};
		measure();
	}), minimumDistance);
}
