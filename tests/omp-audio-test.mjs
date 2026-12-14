// All signaling, control messages and media stay on this computer. The
// browser receiver checks only RTP counters. Dictation discards a local
// upload in memory. Neither path writes samples or contacts a hosted API.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { WebSocketServer } from "ws";
import { CHROME_PATH } from "./lib/chrome.mjs";
import { listenIsolated, startIsolatedHarness } from "./lib/isolated-server.mjs";
import { profileEnv } from "./lib/omp-profile.mjs";
import { observeWorkbench } from "./lib/omp-workbench.mjs";

const { values: { microphone, desktop, dictation } } = parseArgs({ options: {
	microphone: { type: "boolean" }, dictation: { type: "boolean" }, desktop: { type: "boolean" },
} });
if (dictation && !desktop) throw Error("--dictation requires --desktop and --microphone");
if (desktop && !microphone) throw Error("--desktop requires an explicit --microphone");
const root = await mkdtemp(join(tmpdir(), "omp-live-audio-"));
const clientId = randomUUID(), callId = "rtc_" + randomUUID(), transcript = "synthetic transcript " + randomUUID();
let browser, receiver, harness, page, session, signaling = 0, error;
let updates = 0, uploads = 0, bytes = 0;
const fail = reason => { error ??= reason; };
const wire = observeWorkbench({ timeout: microphone ? 30000 : 15000, check() { if (error) throw error; } });
const signalingServer = createServer(async (req, res) => {
	if (req.method === "GET" && req.url === "/peer") return res.writeHead(200, { "content-type": "text/html" }).end("<title>Local voice test</title>");
	if (dictation && req.method === "GET" && req.url === "/v1/models") {
		return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "unused" }, { id: "local-dictation" }] }));
	}
	// OMP probes custom loopback endpoints during model discovery.
	if (dictation && req.method === "GET") return res.writeHead(404).end();
	if (req.url === "/favicon.ico") return res.writeHead(204).end();
	try {
		assert.equal(req.method, "POST", "Unexpected local " + req.method + " " + req.url?.split("?")[0]);
		if (dictation) {
			assert.equal(req.url, "/v1/audio/transcriptions");
			assert.equal(++uploads, 1);
			assert.match(req.headers["content-type"], /^multipart\/form-data;/);
			for await (const chunk of req) {
				bytes += chunk.length;
				assert(bytes < 1024 * 1024, "Unexpected audio upload size");
			}
			assert(bytes > 2048, "Empty microphone capture");
			return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: transcript }));
		}
		assert.equal(req.url, "/v1/realtime/calls");
		assert.equal(req.headers["content-type"], "application/sdp");
		assert(!req.headers.authorization);
		assert.equal(++signaling, 1);
		let offer = "";
		for await (const chunk of req) { offer += chunk; assert(offer.length < 262144); }
		assert(offer.startsWith("v=0") && offer.includes("m=audio "));
		assert(offer.includes("m=application ") && offer.includes("webrtc-datachannel"), "Missing OMP live data channel");
		const answer = await receiver.evaluate(async sdp => {
			const pc = window.pc = new RTCPeerConnection({ iceServers: [] });
			pc.ondatachannel = event => { window.channel = event.channel; };
			await pc.setRemoteDescription({ type: "offer", sdp });
			await pc.setLocalDescription(await pc.createAnswer());
			if (pc.iceGatheringState !== "complete") await new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(Error("Local ICE timeout")), 4000);
				pc.onicegatheringstatechange = () => {
					if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
				};
			});
			return pc.localDescription.sdp;
		}, offer);
		res.writeHead(201, { "content-type": "application/sdp", location: "/v1/realtime/calls/" + callId }).end(answer);
	} catch (reason) { fail(reason); res.writeHead(400).end(); }
});
const control = new WebSocketServer({ server: signalingServer });
control.on("connection", (socket, req) => {
	session = socket;
	if (req.url !== "/v1/realtime?call_id=" + callId || req.headers.authorization) { fail(Error("Unexpected voice control endpoint")); socket.close(); return; }
	socket.on("message", raw => {
		const event = JSON.parse(String(raw));
		if (event.type === "session.update") {
			updates++;
			socket.send(JSON.stringify({ type: "session.started", session: { id: callId } }));
			socket.send(JSON.stringify({ type: "output_transcript.added", item: { text: transcript } }));
		}
	});
	socket.on("error", fail);
});

try {
	const endpoint = "http://127.0.0.1:" + await listenIsolated(signalingServer);
	const baseUrl = endpoint + "/v1";
	const settings = { models: { offline: true }, live: { endpoint: baseUrl } };
	const model = { id: "unused", name: "Unused", contextWindow: 65536, maxTokens: 4096, reasoning: false, input: ["text"] };
	const env = profileEnv(join(root, "data"), dictation ? {
		settings: { ...settings, stt: { enabled: true }, modelRoles: { default: "fixture/unused", dictation: "fixture/local-dictation" } },
		models: { providers: { fixture: {
			api: "openai-completions", baseUrl, apiKey: "unused",
			models: [model, { ...model, id: "local-dictation", name: "Local dictation", api: "openai-transcriptions", kind: "stt" }],
		} } },
	} : { settings });
	harness = await startIsolatedHarness({ env: { ...env, PI_WEB_CWD: root }, desktopClientId: desktop ? clientId : undefined });
	browser = await chromium.launch({
		executablePath: CHROME_PATH || undefined,
		// Synthetic runs must never expose a hardware input to the test pages.
		args: microphone ? [] : ["--use-fake-device-for-media-stream"],
	});
	const origin = "http://127.0.0.1:" + harness.port;
	const context = await browser.newContext();
	// The native offer may contain no ICE candidates yet. Chromium can
	// advertise numeric addresses to the isolated loopback peer after a
	// site grant. The receiver never calls getUserMedia.
	// Docker and some CI runners have no working mDNS route. Use the
	// receiver's numeric ICE candidates in the fake-device browser too.
	if (!dictation) await context.grantPermissions(["microphone"], { origin: !microphone || desktop ? endpoint : origin });
	receiver = await context.newPage();
	await receiver.goto(endpoint + "/peer");
	page = await context.newPage();
	page.setDefaultTimeout(12000);
	await page.addInitScript(({ clientId, desktop, microphone }) => {
		localStorage.setItem("pi-harness:lang", "en");
		sessionStorage.setItem("pi-web-client-id", clientId);
		if (desktop) return;
		const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		navigator.mediaDevices.getUserMedia = async opts => {
			if (window.denyCapture) throw new DOMException("Synthetic permission denial", "NotAllowedError");
			window.acquiring = true;
			await window.delayGrant;
			let stream;
			if (microphone) stream = await acquire(opts);
			else {
				// No device access for the ordinary regression, even on machines
				// that ignore Chromium's fake-device switches.
				const audio = new AudioContext();
				const oscillator = audio.createOscillator(), destination = audio.createMediaStreamDestination();
				oscillator.connect(destination);
				oscillator.start();
				stream = destination.stream;
				window.testSource = { audio, oscillator };
			}
			const tracks = window.testTracks = stream.getAudioTracks();
			// Local watchdog even if signaling or a browser assertion fails.
			setTimeout(() => tracks.forEach(track => track.stop()), 10000);
			return stream;
		};
	}, { clientId, desktop, microphone });
	let startup = !microphone, releaseStartup;
	await page.routeWebSocket("**/ws", route => {
		const server = route.connectToServer();
		route.onMessage(raw => { wire.sent.push(JSON.parse(String(raw))); server.send(raw); });
		// Delay the native readiness flag in the page only. A WebSocket
		// handshake is not authorization to ask for a device yet.
		releaseStartup = () => { startup = false; route.send(JSON.stringify({ type: "snapshot", state: wire.state })); };
		server.onMessage(raw => {
			wire.receive(raw);
			if (startup && ["snapshot", "snapshot_delta"].includes(JSON.parse(String(raw)).type)) {
				route.send(JSON.stringify({ type: "snapshot", state: { ...wire.state, omp: { ...wire.state.omp, ready: false } } }));
			} else route.send(raw);
		});
	});
	page.on("pageerror", fail);
	await page.goto(origin);
	await wire.ready("unused");
	assert.equal(wire.state.omp.desktopAudio, !!desktop);
	const button = name => page.getByRole("button", { name, exact: true });
	const chooseAudio = async name => {
		if (desktop && name === "Live voice") await page.locator(".composer-tools-trigger").click();
		await button(name).click();
	};
	const audio = (event, test = () => true) => wire.events.find(e => e.type === "omp_audio_event" && e.event === event && test(e));
	const verify = predicate => () => {
		const end = audio(dictation ? "dictation_end" : "live_end");
		if (end?.error) throw Error("Local audio failed: " + end.error.slice(0, 160));
		const rejected = wire.events.find(e => e.type === "notice" && e.level === "error");
		if (rejected) throw Error(rejected.text.slice(0, 160));
		return predicate();
	};
	await page.bringToFront();
	if (dictation) {
		const input = page.locator(".inputbar textarea");
		await chooseAudio("Dictate");
		await wire.wait(verify(() => audio("dictation_state", e => e.phase === "recording")), "native microphone recording");
		await delay(350);
		await button("Stop audio").click({ timeout: 1000 });
		await wire.wait(verify(() => audio("dictation_end", e => e.text === transcript)), "native dictation end");
		assert(audio("dictation_state", e => e.phase === "transcribing"));
		assert(audio("dictation_transcript", e => e.text === transcript));
		assert.equal(uploads, 1);
		assert.equal(signaling, 0);
		assert.equal(await input.inputValue(), "");
		await button("Insert into draft").click();
		assert.equal(await input.inputValue(), transcript);
		await button("Insert into draft").waitFor({ state: "hidden" });
		assert.deepEqual(wire.sent.filter(m => m.type === "omp_audio").map(m => m.action), ["dictation_start", "dictation_stop"]);
		assert(!wire.sent.some(m => m.type === "prompt"));
		console.log("PASS native desktop microphone, one in-memory loopback upload, synthetic transcript inserted once without sending");
	} else {
		if (!microphone) {
			await page.locator(".inputbar textarea:enabled").waitFor();
			assert.equal(await page.locator(".composer-tools-trigger").count(), 0);
			assert.equal(await button("Live voice").count(), 0, "Unbound runtime exposed a microphone request");
			releaseStartup();
			await page.evaluate(() => { window.denyCapture = true; });
			await chooseAudio("Live voice");
			await page.locator(".omp-live-error", { hasText: "Synthetic permission denial" }).waitFor();
			assert(!wire.sent.some(m => m.type === "omp_audio"));
			await page.evaluate(() => { window.denyCapture = false; });
			// Grant can arrive after the operator has cancelled. The late audio
			// track must be stopped and no SDP may reach OMP.
			await page.evaluate(() => { window.delayGrant = new Promise(resolve => { window.grant = resolve; }); });
			await chooseAudio("Live voice");
			await page.waitForFunction(() => window.acquiring);
			await button("Stop audio").click({ timeout: 2000 });
			await page.evaluate(() => window.grant());
			await page.waitForFunction(() => window.testTracks?.every(t => t.readyState === "ended"), null, { timeout: 2500 });
			assert.equal(signaling, 0);
			assert(!wire.sent.some(m => m.type === "omp_audio"));
		}
		await chooseAudio("Live voice");
		await wire.wait(verify(() => signaling === 1 && updates === 1 && audio("live_transcript", e => e.text === transcript)), "OMP live control and transcript");
		if (!desktop) assert(audio("live_connected", e => !!e.sdpAnswer));
		await page.locator(".omp-live-transcript").filter({ hasText: transcript }).waitFor();
		const deadline = Date.now() + 6500;
		let received;
		do {
			received = await receiver.evaluate(async () => {
				const stats = Array.from((await window.pc.getStats()).values());
				const stream = stats.find(r => r.type === "inbound-rtp" && r.kind === "audio");
				return { connected: window.pc.connectionState === "connected", packets: stream?.packetsReceived ?? 0,
					channel: window.channel?.readyState === "open" && window.channel?.label === "oai-events" };
			});
			if (received.connected && received.packets >= 3 && received.channel) break;
			await delay(40);
		} while (Date.now() < deadline);
		assert(received.connected && received.packets >= 3, "No local audio RTP received");
		assert(received.channel, "WebRTC data channel did not open");
		if (desktop) await wire.wait(verify(() => audio("live_levels", e => Number.isFinite(e.inputLevel) &&
			Number.isFinite(e.outputLevel))), "native input/output levels", 3500);
		for (const muted of [true, false]) {
			await button(muted ? "Mute microphone" : "Unmute microphone").click();
			await wire.wait(verify(() => audio("live_mute", e => e.muted === muted)), "native mute acknowledgement");
			if (!desktop) assert.equal(await page.evaluate(() => window.testTracks[0].enabled), !muted);
		}
		await button("Stop audio").click();
		await wire.wait(() => audio("live_end"), "native live end");
		assert(!audio("live_end").error);
		if (desktop) await page.locator(".composer-tools-trigger").click();
		await button("Live voice").waitFor();
		if (desktop) await page.keyboard.press("Escape");
		if (!desktop) assert(await page.evaluate(() => window.testTracks.every(t => t.readyState === "ended")));
		assert.deepEqual(wire.sent.filter(m => m.type === "omp_audio").map(m => m.action), [desktop ? "live_start" : "live_connect", "live_mute", "live_mute", "live_stop"]);
		assert(!wire.sent.some(m => m.type === "prompt"));
		console.log("PASS", desktop ? "native desktop audio with levels" : "browser WebRTC", microphone ? "microphone" : "synthetic input",
			"local RTP received, oai-events open, native transcript, mute, unmute and stop");
	}
} catch (failure) {
	console.error("Audio lifecycle", { signaling, updates,
		peer: await receiver?.evaluate(async () => {
			if (!window.pc) return;
			const stats = Array.from((await window.pc.getStats()).values());
			return { connection: window.pc.connectionState, ice: window.pc.iceConnectionState, channel: window.channel?.readyState,
				remoteCandidates: stats.filter(r => r.type === "remote-candidate").length,
				pairs: stats.filter(r => r.type === "candidate-pair").map(r => r.state),
				packets: stats.find(r => r.type === "inbound-rtp")?.packetsReceived };
		}).catch(() => undefined),
		commands: wire.sent.filter(m => m.type === "omp_audio").map(m => m.action),
		events: wire.events.filter(m => m.type === "omp_audio_event").map(m => [m.event, m.phase ?? "" ]).slice(-10),
		state: await page?.evaluate(async () => ({ acquiring: !!window.acquiring, visible: document.visibilityState, focused: document.hasFocus(),
			permission: (await navigator.permissions.query({ name: "microphone" })).state })).catch(() => undefined),
		tracks: await page?.evaluate(() => window.testTracks?.map(t => t.readyState)).catch(() => undefined),
		ui: (await page?.locator(".omp-live-error").allTextContents().catch(() => []))?.map(t => t.slice(0, 120)) });
	throw failure;
} finally {
	await page?.close().catch(() => {});
	await browser?.close();
	session?.terminate();
	control.close();
	signalingServer.closeAllConnections();
	signalingServer.close();
	await harness?.stop();
	await rm(root, { recursive: true, force: true, maxRetries: 4 });
}
