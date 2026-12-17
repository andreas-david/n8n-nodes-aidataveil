import type { Pair } from './mapping';

export type UnknownPolicy = 'leave' | 'error' | 'remove';

export type RestoreOptions = {
	/** What to do with a placeholder that is not in the mapping (default: leave it). */
	unknown?: UnknownPolicy;
	/** `[person_1]` counts as `[PERSON_1]` (default: true). */
	caseInsensitive?: boolean;
	/** Also restore `PERSON_1` without the brackets (default: true). */
	withoutBrackets?: boolean;
};

export type RestoreReport = {
	/** Number of places where an original was put back. */
	restored: number;
	/** Placeholders (names only, never originals) that are not in the mapping. */
	unknown: string[];
	/** Invented values that stand for more than one original and were therefore left as they are. */
	ambiguous: string[];
};

export class RestoreError extends Error {
	constructor(
		message: string,
		readonly unknown: string[],
	) {
		super(message);
		this.name = 'RestoreError';
	}
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

/** Placeholder text as the API writes it: `[PERSON_1]`, `[B1_EMAIL_2]`, `[ORDER_NUMBER_1]`. */
const BRACKET_KEY = /^\[\s*([A-Za-z][A-Za-z0-9-]*(?:_[A-Za-z0-9-]+)*_\d+)\s*\]$/;
const GENERIC_BRACKET = '\\[\\s*([A-Za-z][A-Za-z0-9-]*(?:_[A-Za-z0-9-]+)*_\\d+)\\s*\\]';

function split(pairs: Pair[]): { technical: Map<string, string>; fictional: Map<string, Set<string>> } {
	const technical = new Map<string, string>();
	const fictional = new Map<string, Set<string>>();
	for (const p of pairs) {
		const m = BRACKET_KEY.exec(p.placeholder.trim());
		if (m) technical.set(m[1], p.original);
		else if (p.placeholder.trim()) {
			const set = fictional.get(p.placeholder) ?? new Set<string>();
			set.add(p.original);
			fictional.set(p.placeholder, set);
		}
	}
	return { technical, fictional };
}

/** Puts the originals back into a text. The inserted originals are never searched again. */
export function restoreText(
	text: string,
	pairs: Pair[],
	options: RestoreOptions = {},
): { text: string; report: RestoreReport } {
	const policy = options.unknown ?? 'leave';
	const ci = options.caseInsensitive ?? true;
	const bare = options.withoutBrackets ?? true;
	const report: RestoreReport = { restored: 0, unknown: [], ambiguous: [] };
	const { technical, fictional } = split(pairs);
	let out = text;

	// Invented values (mode "fictional"): whole words, exact spelling. A value with two originals stays.
	if (fictional.size > 0) {
		const keys = [...fictional.keys()].sort((a, b) => b.length - a.length);
		const rx = new RegExp(`(?<![\\p{L}\\p{N}_])(${keys.map(escapeRegex).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
		out = out.replace(rx, (match: string) => {
			const originals = fictional.get(match);
			if (!originals) return match;
			if (originals.size > 1) {
				if (!report.ambiguous.includes(match)) report.ambiguous.push(match);
				return match;
			}
			report.restored++;
			return [...originals][0];
		});
	}

	if (technical.size > 0 || policy !== 'leave') {
		const lookup = new Map<string, string>();
		for (const [k, v] of technical) lookup.set(ci ? k.toUpperCase() : k, v);
		const known = [...technical.keys()].sort((a, b) => b.length - a.length);
		const parts = [GENERIC_BRACKET];
		if (bare && known.length > 0) parts.push(`(?<![A-Za-z0-9_-])(${known.map(escapeRegex).join('|')})(?![A-Za-z0-9_-])`);
		const rx = new RegExp(parts.join('|'), ci ? 'gi' : 'g');
		const unknown = new Set<string>();
		const errors: string[] = [];
		out = out.replace(rx, (match: string, inBrackets?: string, bareKey?: string) => {
			const key = inBrackets ?? bareKey ?? '';
			const original = lookup.get(ci ? key.toUpperCase() : key);
			if (original !== undefined) {
				report.restored++;
				return original;
			}
			if (inBrackets === undefined) return match; // a bare word that only looked like a placeholder
			const name = `[${key}]`;
			unknown.add(name);
			if (policy === 'remove') return '';
			if (policy === 'error') errors.push(name);
			return match;
		});
		report.unknown = [...unknown];
		if (errors.length > 0) {
			throw new RestoreError(
				`The text has placeholders that are not in the mapping: ${[...new Set(errors)].join(', ')}`,
				[...new Set(errors)],
			);
		}
	}
	return { text: out, report };
}

/** Restores all text values of a value (objects and lists are walked through, keys and numbers stay). */
export function restoreDeep<T>(
	value: T,
	pairs: Pair[],
	options: RestoreOptions = {},
): { value: T; report: RestoreReport } {
	const total: RestoreReport = { restored: 0, unknown: [], ambiguous: [] };
	const walk = (v: unknown): unknown => {
		if (typeof v === 'string') {
			const r = restoreText(v, pairs, options);
			total.restored += r.report.restored;
			for (const u of r.report.unknown) if (!total.unknown.includes(u)) total.unknown.push(u);
			for (const a of r.report.ambiguous) if (!total.ambiguous.includes(a)) total.ambiguous.push(a);
			return r.text;
		}
		if (Array.isArray(v)) return v.map(walk);
		if (typeof v === 'object' && v !== null) {
			const out: Record<string, unknown> = {};
			for (const [k, x] of Object.entries(v)) out[k] = walk(x);
			return out;
		}
		return v;
	};
	return { value: walk(value) as T, report: total };
}
