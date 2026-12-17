// A small stand-in for the AI Data Veil API, for tests without a real key.
// It finds a few fixed names, emails and cities, and behaves like the real API for long texts (202, blocks).
//   node test/mock-api.mjs [port]
import { createServer } from 'node:http';

const KEY = 'veil_test_key';
const TERMS = [
	{ type: 'PERSON', re: /\b(Anna Schmidt|Peter Weber|Bea Meier)\b/g },
	{ type: 'EMAIL', re: /\b[\w.+-]+@[\w-]+\.[\w.]+\b/g },
	{ type: 'LOCATION', re: /\b(Berlin|Hamburg)\b/g },
];
const LONG = 600; // characters; the real API uses 1,000 tokens
const BLOCK = 400; // characters per block (the real API uses 10,000)

function veil(text, prefix) {
	const found = [];
	const counters = {};
	const byOriginal = new Map();
	let out = text;
	for (const t of TERMS) {
		out = out.replace(t.re, (m) => {
			if (!byOriginal.has(m)) {
				counters[t.type] = (counters[t.type] ?? 0) + 1;
				const name = `[${prefix ? prefix + '_' : ''}${t.type}_${counters[t.type]}]`;
				byOriginal.set(m, name);
				found.push({ type: t.type, original: m, replacement: name });
			}
			return byOriginal.get(m);
		});
	}
	return { text: out, replacements: found };
}

const jobs = new Map();
const calls = { anonymize: 0, requests: 0, confirm: 0 };

function send(res, status, body) {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
	const chunks = [];
	req.on('data', (c) => chunks.push(c));
	req.on('end', () => {
		const url = new URL(req.url, 'http://x');
		if (url.pathname === '/_calls') return send(res, 200, calls);
		if (req.headers.authorization !== `Bearer ${KEY}`) return send(res, 401, { error: 'invalid_api_key' });
		let body = {};
		try {
			body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
		} catch {
			return send(res, 400, { error: 'invalid_json' });
		}
		if (req.method === 'POST' && url.pathname === '/v1/tokens') return send(res, 200, { tokens: 3, immediate: true });
		if (req.method === 'POST' && url.pathname === '/v1/anonymize') {
			calls.anonymize++;
			if (typeof body.text !== 'string' || !body.text) return send(res, 400, { error: 'text_required' });
			if (body.text.includes('QUOTA')) return send(res, 429, { error: 'quota_exceeded' });
			const r = veil(body.text, body.prefix);
			const usage = { chars: body.text.length, tokens: Math.ceil(body.text.length / 4), size_class: 'S', billed_tokens: Math.ceil(body.text.length / 4) };
			if (body.text.length <= LONG || body.async === false) {
				return send(res, 200, { text: r.text, replacements: r.replacements, infos: {}, usage, meta: { lang: body.lang, mode: body.mode ?? 'technical' } });
			}
			const id = Math.random().toString(16).slice(2, 18);
			const blocks = [];
			for (let i = 0; i < r.text.length; i += BLOCK) blocks.push(r.text.slice(i, i + BLOCK));
			jobs.set(id, { blocks, replacements: r.replacements, usage, polls: 0 });
			return send(res, 202, { request_id: id, status: 'queued', tokens: usage.tokens, size_class: 'XL', result_url: `/v1/requests/${id}`, poll_after_seconds: 2 });
		}
		const m = /^\/v1\/requests\/([0-9a-f]+)$/.exec(url.pathname);
		if (req.method === 'GET' && m) {
			calls.requests++;
			const job = jobs.get(m[1]);
			if (!job) return send(res, 404, { error: 'not_found' });
			const n = Number(url.searchParams.get('block') ?? 1);
			if (n === job.blocks.length + 1) {
				calls.confirm++;
				jobs.delete(m[1]);
				return send(res, 200, { request_id: m[1], status: 'confirmed' });
			}
			if (n === 1 && ++job.polls < 2) return send(res, 200, { request_id: m[1], status: 'processing' });
			const text = job.blocks[n - 1];
			if (text === undefined) return send(res, 404, { error: 'block_not_found' });
			const used = job.replacements.filter((r) => text.includes(r.replacement));
			const last = n === job.blocks.length;
			return send(res, 200, {
				request_id: m[1], status: 'done', block: n, blocks: job.blocks.length,
				next_url: `/v1/requests/${m[1]}?block=${n + 1}`, next_is_confirmation: last,
				text, replacements: used, infos: {}, usage: n === 1 ? job.usage : undefined, meta: {},
			});
		}
		send(res, 404, { error: 'not_found' });
	});
});

const port = Number(process.argv[2] ?? 8787);
server.listen(port, '0.0.0.0', () => console.log(`mock API on ${port}`));
