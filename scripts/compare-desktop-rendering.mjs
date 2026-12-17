/** Use the native macOS measurements as the baseline for every Windows scale. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
const root = resolve(process.argv[2] ?? 'tests/scratch/rendering');
const files = readdirSync(root, { recursive: true }).filter(name => name.endsWith('-metrics.json'));
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const references = files.filter(name => name.endsWith('darwin-100-metrics.json'));
assert.equal(references.length, 1, 'Require one native macOS reference');
const mac = read(references[0]);
assert(mac.platform === 'darwin' && mac.surfaces && mac.typography && mac.ui && mac.faces && mac.electron, 'Invalid macOS reference');
const windows = [100, 125, 150].map(scale => {
	const matches = files.filter(file => file.endsWith(`win32-${scale}-metrics.json`));
	assert.equal(matches.length, 1, `Require one Windows ${scale}% result`);
	return { file: matches[0], scale };
});
function compare(expected, actual, path) {
	// Range rect height tracks OS glyph rasterization, not the CSS line box.
	// Compare line count/width and the element's own height separately.
	if (/\.lines\[\d+\]\.height$/.test(path)) return;
	if (typeof expected === 'number') {
		assert.equal(typeof actual, 'number', path);
		// Only bounds and line widths can snap by a device pixel. Computed
		// font sizes, spacing and line heights must agree exactly.
		const tolerance = /\.(?:width|height)$/.test(path) ? 1 : 0;
		assert(Math.abs(expected - actual) <= tolerance, `${path}: macOS ${expected}, Windows ${actual} (tolerance ${tolerance} CSS px)`);
	} else if (Array.isArray(expected)) {
		assert(Array.isArray(actual), path);
		assert.equal(actual.length, expected.length, `${path}: line/item count`);
		expected.forEach((value, index) => compare(value, actual[index], `${path}[${index}]`));
	} else if (expected && typeof expected === 'object') {
		assert(actual && typeof actual === 'object', path);
		for (const key of Object.keys(expected)) {
			compare(expected[key], actual[key], `${path}.${key}`);
		}
	} else assert.equal(actual, expected, path);
}
function commonFonts(metrics) {
	return [...new Set(metrics.fonts.map(font => font.url)
		.filter(url => url.includes('/ui-sc-') || (url.includes('/fonts/jetbrains-mono/') && !url.includes('-latin-ext-'))))].sort();
}
function sharedFace(metrics, sample, family) {
	const face = metrics.faces[sample]?.find(font => font.familyName === family || font.postScriptName === family || (family === 'Source Han Sans SC' && font.postScriptName?.startsWith('SourceHanSansSC')));
	assert(face, `Missing ${family} in ${metrics.platform} ${sample}`);
	return { family, bundled: face.isCustomFont };
}
for (const { file, scale } of windows) {
	const win = read(file);
	assert.equal(win.platform, 'win32');
	assert.equal(mac.dpr, 1);
	assert.equal(win.dpr, scale / 100);
	assert.deepEqual(commonFonts(win), commonFonts(mac), 'same bundled UI SC and primary JetBrains Mono resources');
	assert.equal(win.electron, mac.electron, 'Compare the same Electron version');
	for (const key of ['width', 'height', 'bodySize', 'typography', 'surfaces', 'ui']) compare(mac[key], win[key], `${file}.${key}`);
	assert(win.typography.light.every(sample => sample.family.startsWith('Inter')), 'Windows uses the shared UI typography');
	for (const [sample, family] of Object.entries({ playground: 'JetBrains Mono', terminal: 'JetBrains Mono', code: 'JetBrains Mono', notes: 'Inter', motto: 'Times New Roman', wiki: 'Source Han Sans SC' })) {
		assert.deepEqual(sharedFace(win, sample, family), sharedFace(mac, sample, family), `${file}.${sample}: actual primary face`);
	}
	for (const name of ['settingsTab', 'modelSetup', 'plugins', 'skills', 'nodeHeading']) {
		const family = 'Source Han Sans SC';
		assert.deepEqual(sharedFace(mac, name, family), { family, bundled: true });
		assert.deepEqual(sharedFace(win, name, family), { family, bundled: true }, `${file}.${name}: bundled Chinese UI font`);
	}
	for (const name of ['code', 'terminal', 'notes', 'playground', 'playgroundComment']) {
		for (const family of ['Source Han Sans SC', 'Noto Color Emoji']) {
			assert.deepEqual(sharedFace(win, name, family), { family, bundled: true }, `${file}.${name}: embedded ${family}`);
			assert.deepEqual(sharedFace(mac, name, family), { family, bundled: true });
		}
	}
	console.log(`PASS ${file}: matches native macOS geometry, typography and glyph faces`);
}
