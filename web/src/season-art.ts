import type { Season } from "./composer-season";

type GardenSeason = Exclude<Season, "winter">;
type Pen = CanvasRenderingContext2D;
type Palette = { ink: string; glow: string; twig: string };
const turn = Math.PI * 2;
export const SCENE_LIP = 16;
export const SCENE_SKY = 84;

// Keep the composition stable across draft edits, resizes and theme changes.
export function randomSequence(seed: number) {
	return () => {
		seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
		return seed / 4294967296;
	};
}

function dot(ctx: Pen, x: number, y: number, radius: number) {
	ctx.beginPath();
	ctx.arc(x, y, radius, 0, turn);
	ctx.fill();
}

export function mist(ctx: Pen, x: number, y: number, radius: number, color: string, intensity: number) {
	const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
	light.addColorStop(0, color);
	// Canvas interpolates unpremultiplied colors. Fade the same hue all the
	// way out so the halo stays luminous on paper instead of turning grey.
	ctx.fillStyle = color;
	light.addColorStop(1, ctx.fillStyle + "00");
	ctx.fillStyle = light;
	ctx.globalAlpha = intensity;
	ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function petal(ctx: Pen, length: number, round: boolean) {
	ctx.beginPath();
	ctx.moveTo(0, 0);
	if (round) {
		ctx.bezierCurveTo(-length * .87, -length * .75, -length * .35, -length * 1.34, 0, -length * .87);
		ctx.bezierCurveTo(length * .43, -length * 1.28, length * .67, -length * .46, 0, 0);
	} else {
		ctx.quadraticCurveTo(-length * .56, -length * .56, 0, -length);
		ctx.quadraticCurveTo(length * .42, -length * .45, 0, 0);
	}
	ctx.fill();
}

function maple(ctx: Pen, size: number) {
	ctx.beginPath();
	ctx.moveTo(0, size * .68);
	for (let i = -2; i <= 2; i++) {
		const theta = i * .89, r = size * (1 - Math.abs(i) * .17);
		ctx.lineTo(Math.sin(theta - .43) * r * .42, -Math.cos(theta - .43) * r * .42);
		ctx.lineTo(Math.sin(theta) * r, -Math.cos(theta) * r);
		ctx.lineTo(Math.sin(theta + .43) * r * .42, -Math.cos(theta + .43) * r * .42);
	}
	ctx.closePath();
	ctx.fill();
}

function bough(ctx: Pen, season: GardenSeason, color: Palette) {
	const random = randomSequence(27);
	mist(ctx, 10, 5, 116, color.glow, .18);
	ctx.strokeStyle = color.twig;
	ctx.lineWidth = .85;
	ctx.globalAlpha = .55;
	ctx.beginPath();
	ctx.moveTo(0, 40);
	ctx.bezierCurveTo(20, 14, 64, 16, 98, -3);
	ctx.moveTo(21, 24);
	ctx.quadraticCurveTo(24, 11, 39, -3);
	ctx.moveTo(1, 39);
	ctx.quadraticCurveTo(28, 52, 43, 36);
	ctx.stroke();
	for (const [x, y, radius] of [[11, 32, 8], [29, 23, 7], [26, 9, 5], [54, 15, 6], [74, 7, 4], [39, 39, 4], [15, 52, 3]]) {
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(.75 + random() * 2);
		if (season === "spring") {
			for (let i = 0; i < 5; i++) {
				ctx.rotate(turn / 5);
				ctx.fillStyle = i % 2 === 0 ? color.glow : color.ink;
				ctx.globalAlpha = .62;
				petal(ctx, radius, true);
			}
			ctx.fillStyle = color.ink;
			dot(ctx, 0, 0, radius * .19);
		} else if (season === "summer") {
			ctx.globalAlpha = .53;
			ctx.fillStyle = color.ink;
			petal(ctx, radius * 2.25, false);
			ctx.rotate(-1.77);
			ctx.fillStyle = color.glow;
			petal(ctx, radius * 1.76, false);
		} else {
			ctx.globalAlpha = .61;
			ctx.fillStyle = random() < .55 ? color.glow : color.ink;
			maple(ctx, radius * 1.29);
		}
		ctx.restore();
	}
	ctx.fillStyle = color.ink;
	for (let i = 0; i < 65; i++) {
		ctx.globalAlpha = random() * .36;
		dot(ctx, random() * 104, random() ** 2 * 72, random() * .85 + .24);
	}
}

// Only the shallow strip above the input needs animation. Paint the rim and
// the two clipped corners once at the current display density.
export function paintCorners(ctx: Pen, width: number, height: number, rise: number, paint: (small: boolean) => void) {
	ctx.save();
	ctx.translate(0, rise);
	ctx.beginPath();
	ctx.roundRect(0, 0, width, height, 20);
	ctx.clip();
	for (const small of [false, true]) {
		ctx.save();
		ctx.translate(small ? 0 : width, small ? height : 0);
		const scale = (small ? .55 : 1) * Math.min(1, width / 440);
		ctx.scale(small ? scale : -scale, small ? -scale : scale);
		paint(small);
		ctx.restore();
	}
	ctx.restore();
}

export function paintRim(ctx: Pen, season: GardenSeason, width: number, height: number, color: Palette) {
	paintCorners(ctx, width, height, SCENE_LIP, () => bough(ctx, season, color));
}

export function makeDrift(ctx: Pen, season: GardenSeason, width: number, color: Palette) {
	const random = randomSequence(1791);
	const count = Math.max(5, Math.round(width / (season === "summer" ? 50 : 77)));
	const flakes = Array.from({ length: count }, () => ({
		x: random() * width, phase: random(), speed: .09 + random() * .13,
		sway: random() * turn, size: .48 + random() * .95,
	}));
	return (seconds: number) => {
		ctx.clearRect(0, 0, width, SCENE_SKY);
		for (const flake of flakes) {
			const t = (seconds * flake.speed + flake.phase) % 1;
			const angle = t * turn + flake.sway;
			const x = flake.x + Math.sin(angle) * 17;
			const y = (season === "summer" ? 1 - t : t) * (SCENE_SKY - 7);
			ctx.save();
			ctx.translate(x, y);
			const opacity = Math.min(1, t * 4, (1 - t) * 10);
			ctx.globalAlpha = opacity * .56;
			ctx.fillStyle = flake.phase < .5 ? color.ink : color.glow;
			switch (season) {
				case "summer": {
					const pulse = .6 + .38 * Math.sin(seconds * 2 + flake.sway);
					mist(ctx, 0, 0, 6 * flake.size, color.twig, pulse * opacity * .38);
					ctx.fillStyle = color.twig;
					ctx.globalAlpha = opacity * pulse;
					dot(ctx, 0, 0, flake.size * 1.4);
					break;
				}
				case "spring":
					ctx.rotate(angle * 1.5);
					ctx.scale(.5 + Math.abs(Math.sin(angle)) * .5, 1);
					petal(ctx, 5 * flake.size, true);
					break;
				case "autumn":
					ctx.rotate(angle);
					ctx.scale(Math.sin(angle * 1.5), 1);
					maple(ctx, 5 * flake.size);
					break;
			}
			ctx.restore();
		}
	};
}
