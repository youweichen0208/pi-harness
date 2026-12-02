import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { lazyStream } from "@earendil-works/pi-ai";
import type { ExecutionTraceSession } from "./execution-trace.js";

/** Per-session facade: preserve SDK-owned stream functions and OAuth resolution. */
export function withSummaryTrace(runtime: ModelRuntime, trace: ExecutionTraceSession): ModelRuntime {
	return new Proxy(runtime, {
		get(target, key) {
			if (key === "streamSimple") return (...args: Parameters<ModelRuntime["streamSimple"]>) => {
				if (!trace.isCompacting) return target.streamSimple(...args);
				const [model, , options] = args;
				return lazyStream(model, async () => {
					const id = trace.beginSummaryRequest(model);
					return (async function* () {
						let ended = false;
						try {
							for await (const event of target.streamSimple(...args)) {
								trace.summaryStreamEvent(id);
								if (event.type === "done" || event.type === "error") {
									ended = true;
									trace.endSummaryRequest(id, event.type === "done" ? event.message.usage : event.error.usage, event.type === "error");
								}
								yield event;
							}
						} finally {
							if (!ended) trace.endSummaryRequest(id, undefined, true);
						}
					})();
				}, undefined, options?.signal);
			};
			const value = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
