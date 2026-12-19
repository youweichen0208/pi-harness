import { piBlocks } from "./pi-blocks";
import { mist, paintCorners, randomSequence, SCENE_SKY } from "./season-art";

type Pen = CanvasRenderingContext2D;
type SnowPalette = { ink: string; glow: string; twig: string; powder: string; drift: string; frost: string } & Record<keyof typeof piBlocks, string>;

// At fractional display scales, snap shared edges together. Rounding the
// widths independently leaves hairlines between adjacent opaque blocks.
function pixelBrush(ctx: Pen, snap: (value: number) => number) {
	return (ink: string, x: number, y: number, w: number, h: number, opacity = 1) => {
		const left = snap(x), top = snap(y);
		ctx.fillStyle = ink;
		ctx.globalAlpha = opacity;
		ctx.fillRect(left, top, snap(x + w) - left, snap(y + h) - top);
	};
}

type Brush = ReturnType<typeof pixelBrush>;

// Layer the boughs from the foot up. Work in backing pixels so snow and
// hanging needles can taper to a single pixel at any display scale.
function pine(draw: Brush, color: SnowPalette, dpr: number, x: number, base: number, height: number) {
	const h = Math.round(height * dpr);
	const cx = Math.round(x * dpr), top = Math.round(base * dpr) - h;
	const tiers = height > 21 ? 5 : height > 15 ? 4 : 3;
	const pitch = h * .94 / (tiers + .55);
	const block = (ink: string, dx: number, y: number, w: number, depth: number) =>
		draw(ink, (cx + dx) / dpr, (top + y) / dpr, w / dpr, depth / dpr);
	// Let the trunk sink into a short shadow on the drift.
	const trunk = Math.max(1, Math.round(h / 12));
	block(color.glow, -trunk * 2, h - 1, trunk * 5, 1);
	block(color.twig, -Math.floor(trunk / 2), Math.floor(h / 2), trunk, Math.ceil(h / 2));
	// Stagger the tips and scallop the snow along each bough.
	for (let i = tiers - 1; i >= 0; i--) {
		const spread = h * .42 * ((i + 1) / tiers) ** .85;
		const left = Math.max(1, Math.round(spread * (i % 2 ? .9 : 1)));
		const right = Math.max(1, Math.round(spread * (i % 2 ? 1 : .92)));
		for (let dx = -left; dx <= right; dx++) {
			const t = Math.abs(dx) / (dx < 0 ? left : right);
			const tuft = Math.sin(dx * 2.5 / dpr + i * 2);
			const y = Math.round(pitch * (i + t * 1.12) + tuft * dpr * .26);
			const bottom = Math.round(pitch * (i + 1.26 + t * .29) + tuft * dpr * .54);
			const depth = Math.max(1, bottom - y);
			const snow = Math.round(depth * (dx < 0 ? .56 : .39));
			block(color.twig, dx, y, 1, depth);
			block(color.ink, dx, y, 1, Math.round(depth * (dx < 0 ? .82 : .65)));
			if (snow) block(color.glow, dx, y, 1, snow);
			if (snow > 1) block(dx < 0 ? color.powder : color.drift, dx, y, 1, Math.round(snow / 2));
		}
	}
}

const snowLine = SCENE_SKY - 5; // top of the composer's outer border

const crystal = [
	"     *     ",
	"     *     ",
	"  * *** *  ",
	"   * * *   ",
	"  * *** *  ",
	"***********",
	"  * *** *  ",
	"   * * *   ",
	"  * *** *  ",
	"     *     ",
	"     *     ",
];
const glint = [
	"   *   ",
	" * * * ",
	"  ***  ",
	"*******",
	"  ***  ",
	" * * * ",
	"   *   ",
];

function frost(ctx: Pen, color: SnowPalette, small: boolean) {
	const random = randomSequence(small ? 491 : 1221);
	mist(ctx, 12, 6, 102, color.frost, .15);
	// Keep the mirrored corners, but stamp whole device pixels so the fine
	// tips survive the extra scaling on narrow screens and the smaller corner.
	const { a, d, e, f } = ctx.getTransform();
	const scale = Math.abs(a);
	ctx.setTransform(Math.sign(a), 0, 0, Math.sign(d), Math.round(e), Math.round(f));
	ctx.fillStyle = color.frost;
	for (let i = 0; i < (small ? 65 : 155); i++) {
		const x = 144 * random() ** 2, y = 96 * random() ** 2;
		const edge = 1 - x / 144 - y / 96;
		if (edge <= 0) continue;
		const size = Math.max(1, Math.round(scale * (random() < .22 ? 2 : 1)));
		ctx.globalAlpha = edge * (.12 + random() * .35);
		ctx.fillRect(Math.round(x * scale), Math.round(y * scale), size, size);
	}
	const stamp = (rows: string[], x: number, y: number, size: number, alpha: number) => {
		const unit = Math.max(1, Math.round(size * scale));
		const left = Math.round(x * scale - rows.length * unit / 2);
		const top = Math.round(y * scale - rows.length * unit / 2);
		ctx.globalAlpha = alpha;
		for (const [row, cells] of rows.entries()) {
			for (let col = 0; col < cells.length; col++) {
				if (cells[col] === "*") ctx.fillRect(left + col * unit, top + row * unit, unit, unit);
			}
		}
	};
	if (small) {
		stamp(glint, 31, 21, 2, .36);
	} else {
		stamp(crystal, 26, 19, 2, .32);
		stamp(glint, 11, 45, 1, .26);
		stamp(glint, 70, 9, 1, .24);
	}
}

function landscape(draw: Brush, width: number, color: SnowPalette, dpr: number) {
	const span = Math.min(10, Math.max(4, Math.floor(width / 78)));
	const scale = span >= 6 ? 2 : 1;
	// Low steps of wind-packed snow join the two groups. Sample the same
	// ridge for each tree and for the Pi landing so nothing floats on resize.
	const step = scale * 3;
	const tile = span <= 5 ? 3 : span <= 7 ? 4 : 5;
	const center = width - 22 - span * 6;
	const ridge = (x: number) => {
		if (Math.abs(x - center) <= 2 * tile + step / 2) x = center;
		const edge = Math.min(x, width - x);
		const wave = 1.6 * Math.cos(x / 21) + Math.sin(x / 8) + .75 * Math.sin(x / 47);
		const depth = 3 + 2 * scale + Math.round(wave * scale / 2);
		return Math.min(Math.ceil((edge - 12) / 2), depth + Math.max(0, 4 - Math.floor(edge / (3 * span))));
	};
	const random = randomSequence(231);
	for (let x = 12; x < width - 12; x += step) {
		const w = Math.min(step, width - 12 - x);
		const depth = ridge(x + w / 2);
		draw(color.glow, x, snowLine - depth, w, depth);
		if (depth > 2) {
			const shadow = 1 + Math.floor(random() * 2);
			draw(color.drift, x, snowLine - depth, w, depth - shadow);
			draw(color.powder, x, snowLine - depth, w, Math.min(2, depth - shadow));
		}
	}
	// Leave breathing room below the reply actions and between narrow trees.
	const height = Math.min(24, 8 + span * 2);
	const first = 20 + span * 4;
	const gap = Math.max(20, span * 3);
	const tree = (x: number, size: number) => pine(draw, color, dpr, x, snowLine - ridge(x) + 2, Math.round(size));
	tree(first, height * .75);
	tree(first + gap, height);
	if (span >= 7) tree(first + 2 * gap, 14);
	tree(width - 22 - span * 2, height * .8);
	const base = snowLine - ridge(center);
	return { x: center - 2 * tile, y: base - 4 * tile, tile };
}

// Start on a finished mark for still/reduced motion. After the welcome piece
// lands, play a short reprise in the snow, with a long quiet interval.
function snowMark(draw: Brush, mark: ReturnType<typeof landscape>, color: SnowPalette, seconds: number) {
	const { x, y, tile } = mark;
	const time = seconds % 18 - 4;
	const fall = .48;
	const fade = Math.min(1, -time * 4);
	const piece = (key: keyof typeof piBlocks, delay: number) => {
		const drop = Math.max(0, Math.min(1, (time - delay) / fall));
		const lift = time < 0 ? 0 : Math.round((1 - drop * drop) * 39);
		const opacity = time < 0 ? fade : Math.min(1, drop * 3);
		for (const [col, row] of piBlocks[key]) draw(color[key], x + col * tile, y + row * tile - lift, tile, tile, opacity);

		// The two feet kick up a few grains of powder on impact.
		const t = (time - delay - fall) / .44;
		if (key === "coral" || t < 0 || t >= 1) return;
		const foot = key === "blue" ? x : x + 4 * tile;
		const side = key === "blue" ? -1 : 1;
		for (let i = 0; i < 3; i++) {
			const dx = Math.round(2 + t * (5 + i * 4));
			const dy = Math.round(4 * t * (1 - t) * (9 - i * 3));
			draw(i === 1 ? color.ink : color.glow, foot + side * dx, y + 4 * tile - 1 - dy, 2, 2, 1 - t);
		}
	};
	piece("blue", 0);
	piece("coral", .32);
	piece("gold", .57);
	const cap = time < 0 ? fade : Math.max(0, Math.min(1, (time - 1) * 3));
	draw(color.glow, x - 1, y - 2, tile * 3 + 2, 2, cap);
	draw(color.powder, x + 2, y - 4, tile * 2, 2, cap);
}

export function makeWinterScene(ground: Pen, ctx: Pen, width: number, height: number, color: SnowPalette) {
	const dpr = ctx.getTransform().a;
	const snap = (n: number) => Math.round(n * dpr) / dpr;
	const mark = landscape(pixelBrush(ground, snap), width, color, dpr);
	paintCorners(ground, width, height, SCENE_SKY, small => frost(ground, color, small));
	const draw = pixelBrush(ctx, snap);
	const random = randomSequence(1807);
	const count = Math.max(8, Math.round(width / 21));
	const flakes = Array.from({ length: count }, (_, i) => ({
		x: (i + .2 + random() * .6) * width / count, phase: random(), speed: .09 + .11 * random(),
		sway: Math.PI * 2 * random(), size: i % 3 === 0 ? 2 : 1, star: i % 5 === 1, crystal: i % 15 === 6,
	}));
	return (seconds: number) => {
		ctx.clearRect(0, 0, width, SCENE_SKY);
		for (const flake of flakes) {
			const t = (seconds * flake.speed + flake.phase) % 1;
			const wave = t * Math.PI * 2 + flake.sway;
			const x = snap(flake.x + Math.sin(wave) * 8);
			const y = snap(t * (snowLine - 7));
			// Let the snow settle on the cap instead of crossing the mark.
			const distance = Math.max(mark.y - y, mark.x - x, x - mark.x - 4 * mark.tile);
			if (distance <= 4) continue;
			const ink = flake.star || flake.crystal || flake.phase > .4 ? color.ink : color.glow;
			const opacity = Math.min(1, t * 5, (1 - t) * 9, (distance - 4) / 8) * (.69 + .18 * Math.sin(wave * 2));
			if (flake.crystal) {
				draw(ink, x - 4, y, 9, 1, opacity);
				draw(ink, x, y - 4, 1, 9, opacity);
				for (const dx of [-3, 2]) for (const dy of [-3, 2]) draw(ink, x + dx, y + dy, 2, 2, opacity);
			} else if (flake.star) {
				draw(ink, x - 2, y, 5, 1, opacity);
				draw(ink, x, y - 2, 1, 5, opacity);
			} else {
				draw(ink, x, y, flake.size, flake.size, opacity);
			}
		}
		snowMark(draw, mark, color, seconds);
	};
}
