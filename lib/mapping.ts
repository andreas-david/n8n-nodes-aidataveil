import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** One replacement: the placeholder (or invented value) that stands in the text, and the original it replaced. */
export type Pair = { placeholder: string; type: string; original: string };

/** An entry of `replacements` in the AI Data Veil API response. */
export type ApiReplacement = { type?: unknown; original?: unknown; replacement?: unknown };

export type MappingErrorCode =
	| 'invalid_format'
	| 'unsupported_version'
	| 'decrypt_failed'
	| 'expired';

export class MappingError extends Error {
	constructor(
		readonly code: MappingErrorCode,
		message: string,
	) {
		super(message);
		this.name = 'MappingError';
	}
}

export const TOKEN_PREFIX = 'veil1.';
const AAD = Buffer.from('aidataveil-n8n-mapping-v1');
const SALT = Buffer.from('aidataveil-n8n');

/** Pairs from the API response. Entries without original or replacement are skipped, equal placeholders are kept once. */
export function toPairs(replacements: ApiReplacement[] | undefined | null): Pair[] {
	const seen = new Set<string>();
	const pairs: Pair[] = [];
	for (const r of replacements ?? []) {
		const placeholder = typeof r?.replacement === 'string' ? r.replacement : '';
		const original = typeof r?.original === 'string' ? r.original : '';
		if (!placeholder || !original || seen.has(placeholder + '\u0000' + original)) continue;
		seen.add(placeholder + '\u0000' + original);
		pairs.push({ placeholder, type: typeof r?.type === 'string' ? r.type : '', original });
	}
	return pairs;
}

/** Random id without any content. It only ties the two outputs of the Veil node together. */
export function newVeilId(): string {
	return randomBytes(16).toString('hex');
}

/**
 * The key for the mapping token. It comes from the "Mapping Secret" of the credential. Without one it is derived from
 * the API key (with a different label, so the two never give the same key).
 */
export function deriveKey(mappingSecret: string | undefined, apiKey: string): Buffer {
	const useSecret = typeof mappingSecret === 'string' && mappingSecret.length > 0;
	const material = useSecret ? mappingSecret : apiKey;
	if (!material) throw new MappingError('invalid_format', 'No API key or mapping secret to derive the key from');
	const info = Buffer.from(useSecret ? 'aidataveil-n8n/mapping-secret' : 'aidataveil-n8n/api-key');
	return Buffer.from(hkdfSync('sha256', Buffer.from(material, 'utf8'), SALT, info, 32));
}

type Payload = { v: 1; id: string; t: number; exp?: number; p: Array<[string, string, string]> };

export type Decoded = { id: string; createdAt: number; expiresAt?: number; pairs: Pair[] };

/** Packs the pairs into an opaque, encrypted text (AES-256-GCM). Only the same key can read it. No compression: the n8n checks do not allow zlib. */
export function encryptMapping(
	pairs: Pair[],
	id: string,
	key: Buffer,
	options: { ttlHours?: number; now?: number } = {},
): string {
	const now = Math.floor((options.now ?? Date.now()) / 1000);
	const payload: Payload = { v: 1, id, t: now, p: pairs.map((x) => [x.placeholder, x.type, x.original]) };
	if (options.ttlHours && options.ttlHours > 0) payload.exp = now + Math.round(options.ttlHours * 3600);
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	cipher.setAAD(AAD);
	const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
	return TOKEN_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function isToken(value: unknown): value is string {
	return typeof value === 'string' && value.trim().startsWith(TOKEN_PREFIX);
}

/** Reads a token. The error messages never contain parts of the content. */
export function decryptMapping(token: string, key: Buffer, options: { now?: number } = {}): Decoded {
	const text = token.trim();
	if (!text.startsWith(TOKEN_PREFIX)) throw new MappingError('invalid_format', 'This is not a mapping token');
	const raw = Buffer.from(text.slice(TOKEN_PREFIX.length), 'base64url');
	if (raw.length < 12 + 16 + 1) throw new MappingError('invalid_format', 'The mapping token is incomplete');
	let payload: Payload | null = null;
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
		decipher.setAAD(AAD);
		decipher.setAuthTag(raw.subarray(12, 28));
		const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
		payload = JSON.parse(plain.toString('utf8')) as Payload;
	} catch {
		payload = null;
	}
	if (payload === null) {
		throw new MappingError(
			'decrypt_failed',
			'The mapping could not be read: wrong Mapping Secret or API key in the credential, or the token was changed',
		);
	}
	if (payload?.v !== 1 || !Array.isArray(payload.p)) {
		throw new MappingError('unsupported_version', 'The mapping token has a version this node does not know');
	}
	const now = Math.floor((options.now ?? Date.now()) / 1000);
	if (typeof payload.exp === 'number' && now > payload.exp) {
		throw new MappingError('expired', 'The mapping has expired');
	}
	return {
		id: String(payload.id ?? ''),
		createdAt: Number(payload.t) || 0,
		expiresAt: typeof payload.exp === 'number' ? payload.exp : undefined,
		pairs: payload.p.map(([placeholder, type, original]) => ({
			placeholder: String(placeholder),
			type: String(type ?? ''),
			original: String(original),
		})),
	};
}

function isPairLike(v: unknown): v is { placeholder: string; original: string; type?: unknown } {
	return (
		typeof v === 'object' &&
		v !== null &&
		typeof (v as Record<string, unknown>).placeholder === 'string' &&
		typeof (v as Record<string, unknown>).original === 'string'
	);
}

/**
 * Turns whatever the user hands to the Restore node into pairs. Possible: a token, a list of pairs, an object with
 * `veil_token` or `mapping`, or the items of output 2 of the Veil node (a list of `{ json: ... }`).
 * `veilId` (optional) selects the matching entry when the value holds the mappings of several items; without it the
 * entry at `position` is used.
 */
export function resolveMapping(
	value: unknown,
	key: Buffer,
	selector: { veilId?: string; position?: number } = {},
	options: { now?: number } = {},
): Pair[] {
	if (isToken(value)) return decryptMapping(value, key, options).pairs;
	if (Array.isArray(value)) {
		if (value.length > 0 && value.every(isPairLike)) {
			return value.map((p) => ({ placeholder: p.placeholder, type: String(p.type ?? ''), original: p.original }));
		}
		// a list of items (output 2 of the Veil node) or of several mappings: pick one
		const entries = value.map((e) => unwrapItem(e));
		let chosen: unknown;
		if (selector.veilId) chosen = entries.find((e) => (e as { veil_id?: unknown })?.veil_id === selector.veilId);
		if (chosen === undefined && selector.position !== undefined) chosen = entries[selector.position];
		if (chosen === undefined && entries.length === 1) chosen = entries[0];
		if (chosen === undefined) throw new MappingError('invalid_format', 'No mapping found for this item');
		return resolveMapping(chosen, key, {}, options);
	}
	if (typeof value === 'object' && value !== null) {
		const o = value as Record<string, unknown>;
		if (isToken(o.veil_token)) return decryptMapping(o.veil_token, key, options).pairs;
		if (Array.isArray(o.mapping)) return resolveMapping(o.mapping, key, selector, options);
	}
	throw new MappingError('invalid_format', 'No mapping found: expected a token, a list of pairs or the Mapping output of the Veil node');
}

function unwrapItem(e: unknown): unknown {
	if (typeof e === 'object' && e !== null && 'json' in e) return (e as { json: unknown }).json;
	return e;
}
