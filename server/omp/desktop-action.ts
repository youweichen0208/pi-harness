import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";

export function desktopAction<S extends TSchema>(definition: {
	name: string; label: string; description: string; promptGuidelines?: string[]; parameters: S;
	execute(id: string, args: Static<S>, signal?: AbortSignal, update?: unknown, ctx?: { model?: { input: string[] } }): Promise<unknown>;
}) {
	return { ...definition, async invoke(id: string, args: unknown, signal: AbortSignal, vision: boolean) {
		if (!Check(definition.parameters, args)) throw Error("Invalid desktop action arguments");
		return definition.execute(id, args as Static<S>, signal, undefined, { model: { input: vision ? ["text","image"] : ["text"] } });
	} };
}
