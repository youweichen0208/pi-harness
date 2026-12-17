import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isJobId } from "./extensions/task-state.js";
import { piPath } from "./session-file.js";

const fileLimit = 16 * 1024 * 1024;
const ringLimit = 64 * 1024;
export const toolLimit = 12 * 1024;
function outputPath(dataDir: string, id: string, create: boolean) {
	if (!isJobId(id)) throw Error("Invalid job ID");
	const base = piPath(join(dataDir, "pi"), dataDir);
	const dir = join(base, "jobs");
	if (create) mkdirSync(dir, { mode: 0o700, recursive: true });
	const path = piPath(join(dir, id + ".log"), dataDir);
	if (realpathSync.native(dir) !== join(realpathSync.native(base), "jobs") ||
		!create && realpathSync.native(path) !== join(realpathSync.native(dir), id + ".log")) throw Error("Unsafe job path");
	return path;
}

export function forgetJobOutput(dataDir: string, id: string) {
	try { unlinkSync(outputPath(dataDir, id, false)); }
	catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export function readJobOutput(dataDir: string, id: string, tail = false) {
	const fd = openSync(outputPath(dataDir, id, false), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > fileLimit + ringLimit + 1024) throw Error("Unsafe job output");
		const length = tail ? Math.min(stat.size, toolLimit) : stat.size;
		const output = Buffer.alloc(length);
		let received = 0;
		while (received < length) {
			const count = readSync(fd, output, received, length - received, stat.size - length + received);
			if (!count) break;
			received += count;
		}
		return output.subarray(0, received);
	} finally { closeSync(fd); }
}

export class JobOutput {
	private fd: number;
	private tail = Buffer.alloc(ringLimit);
	private size = 0;
	private closed = false;
	constructor(dataDir: string, id: string) { this.fd = openSync(outputPath(dataDir, id, true), "wx", 0o600); }
	get truncated() { return this.size > toolLimit; }

	private write(buffer: Buffer) {
		let position = 0;
		while (position < buffer.length) {
			const bytes = writeSync(this.fd, buffer, position);
			if (!bytes) throw Error("Cannot save job output");
			position += bytes;
		}
	}
	append(chunk: Buffer) {
		if (this.closed) return;
		if (this.size < fileLimit) this.write(chunk.subarray(0, fileLimit - this.size));
		let offset = Math.max(0, chunk.length - ringLimit);
		while (offset < chunk.length) {
			const start = (this.size + offset) % ringLimit;
			offset += chunk.copy(this.tail, start, offset);
		}
		this.size += chunk.length;
	}
	private recent(length: number) {
		const end = this.size % ringLimit, count = Math.min(length, this.size);
		if (count <= end) return this.tail.subarray(end - count, end);
		return Buffer.concat([this.tail.subarray(ringLimit - count + end), this.tail.subarray(0, end)]);
	}
	text() { return this.recent(toolLimit).toString("utf8"); }
	close() {
		if (this.closed) return;
		this.closed = true;
		try {
			if (this.size > fileLimit) {
				const tail = this.recent(Math.min(ringLimit, this.size - fileLimit));
				if (this.size > fileLimit + tail.length) this.write(Buffer.from("\n[output truncated, showing final 64 KiB]\n"));
				this.write(tail);
			}
		} finally { closeSync(this.fd); }
	}
}
