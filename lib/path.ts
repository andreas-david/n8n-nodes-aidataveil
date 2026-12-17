const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

function parts(path: string): string[] | null {
	const p = path.trim().split('.').filter((x) => x.length > 0);
	return p.length === 0 || p.some((x) => FORBIDDEN.has(x)) ? null : p;
}

/** Reads a value by a path with dots ("body.text"). */
export function getPath(obj: unknown, path: string): unknown {
	const p = parts(path);
	if (!p) return undefined;
	let cur: unknown = obj;
	for (const k of p) {
		if (typeof cur !== 'object' || cur === null) return undefined;
		cur = (cur as Record<string, unknown>)[k];
	}
	return cur;
}

/** Sets a value by a path with dots, creating objects on the way. Returns false for an invalid path. */
export function setPath(obj: Record<string, unknown>, path: string, value: unknown): boolean {
	const p = parts(path);
	if (!p) return false;
	let cur = obj;
	for (const k of p.slice(0, -1)) {
		const next = cur[k];
		if (typeof next !== 'object' || next === null || Array.isArray(next)) cur[k] = {};
		cur = cur[k] as Record<string, unknown>;
	}
	cur[p[p.length - 1]] = value;
	return true;
}

/** Removes the value at a path with dots. */
export function deletePath(obj: Record<string, unknown>, path: string): void {
	const p = parts(path);
	if (!p) return;
	let cur: unknown = obj;
	for (const k of p.slice(0, -1)) {
		if (typeof cur !== 'object' || cur === null) return;
		cur = (cur as Record<string, unknown>)[k];
	}
	if (typeof cur === 'object' && cur !== null) delete (cur as Record<string, unknown>)[p[p.length - 1]];
}

/**
 * Removes every text in the object that is exactly the given value (at any depth).
 * Used to take the original text out of the item that goes on to the AI.
 * Returns how many were removed.
 */
export function removeValue(node: unknown, value: string): number {
	let removed = 0;
	if (Array.isArray(node)) {
		for (let i = node.length - 1; i >= 0; i--) {
			if (node[i] === value) {
				node.splice(i, 1);
				removed++;
			} else removed += removeValue(node[i], value);
		}
	} else if (typeof node === 'object' && node !== null) {
		const obj = node as Record<string, unknown>;
		for (const k of Object.keys(obj)) {
			if (obj[k] === value) {
				delete obj[k];
				removed++;
			} else removed += removeValue(obj[k], value);
		}
	}
	return removed;
}
