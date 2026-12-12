export const ompVersion: string;
export function ompTarget(): string;
export function ensureOmp(cache: string, target?: string): Promise<string>;
