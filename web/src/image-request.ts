import type { ImageModelInfo } from "../../server/protocol.js";
export const imageModelKey = (model: ImageModelInfo): string => JSON.stringify([model.provider, model.id]);
export function imageRequestText(description: string, model: ImageModelInfo, ratio: string, size: string, english: boolean): string {
	const options = { ...(ratio ? { aspectRatio: ratio } : {}), ...(size ? { size } : {}) };
	const target = JSON.stringify({ provider: model.provider, id: model.id });
	return english
		? `Generate an image using native Codemode models.generateImages with model ${target}${Object.keys(options).length ? ` and options ${JSON.stringify(options)}` : " (omit aspectRatio and size options)"}. Display the returned image.\n\nDescription: ${description.trim()}`
		: `请使用原生 Codemode 的 models.generateImages，以模型 ${target}${Object.keys(options).length ? `、参数 ${JSON.stringify(options)}` : "（省略 aspectRatio 和 size 参数）"}生成图片，并展示返回的图片。\n\n描述：${description.trim()}`;
}
