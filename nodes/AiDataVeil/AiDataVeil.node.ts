import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { anonymize, friendly } from '../../lib/client';
import { deriveKey, encryptMapping, newVeilId, toPairs } from '../../lib/mapping';
import { deletePath, getPath, setPath } from '../../lib/path';

/** Above this size (characters of the token) a warning is added to the Mapping output. */
const LARGE_TOKEN = 200_000;

// Older n8n versions (before about 1.100) do not have NodeConnectionTypes: fall back to the plain value
const MAIN = (NodeConnectionTypes as { Main?: 'main' } | undefined)?.Main ?? 'main';

export class AiDataVeil implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AI Data Veil',
		name: 'aiDataVeil',
		icon: { light: 'file:aidataveil.svg', dark: 'file:aidataveil.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{ "Veil " + $parameter["sourceField"] }}',
		description:
			'Replace names, addresses, emails and other personal data in a text with placeholders. The mapping goes to a separate output, never to the AI',
		defaults: { name: 'AI Data Veil' },
		inputs: [MAIN],
		// Deliberately not usable as an AI tool: an agent must not be able to call the veil or restore steps itself
		usableAsTool: undefined,
		outputs: [MAIN, MAIN],
		outputNames: ['Veiled', 'Mapping (do not connect to AI)'],
		credentials: [{ name: 'aiDataVeilApi', required: true }],
		properties: [
			{
				displayName:
					'Connect only the first output (Veiled) to the AI. The second output holds the mapping of placeholders to the real values. Leave it unconnected: the Restore node reads it',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Veil Text',
						value: 'veil',
						action: 'Replace personal data in a text with placeholders',
						description: 'Replace personal data in a text and keep the mapping apart',
					},
				],
				default: 'veil',
			},
			{
				displayName: 'Source Field',
				name: 'sourceField',
				type: 'string',
				default: 'text',
				required: true,
				placeholder: 'e.g. text or body.message',
				description:
					'Name of the field with the text to veil. Use dots for nested fields. The original is removed from the item unless you keep it under Options',
			},
			{
				displayName: 'Language',
				name: 'language',
				type: 'options',
				options: [
					{ name: 'Deutsch', value: 'de' },
					{ name: 'English', value: 'en' },
					{ name: 'Español', value: 'es' },
					{ name: 'Français', value: 'fr' },
					{ name: 'Italiano', value: 'it' },
				],
				default: 'en',
				required: true,
				description: 'Language of the text',
			},
			{
				displayName: 'Replace With',
				name: 'mode',
				type: 'options',
				options: [
					{
						name: 'Placeholders',
						value: 'technical',
						description: 'Placeholders like [PERSON_1]. Best for programs and reliable restoring.',
					},
					{
						name: 'Invented Names',
						value: 'fictional',
						description: 'Made-up names and values. The text stays readable, restoring is less exact.',
					},
				],
				default: 'technical',
			},
			{
				displayName: 'Output Field',
				name: 'outputField',
				type: 'string',
				default: 'veiledText',
				required: true,
				description: 'Field that receives the veiled text',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Allowlist',
						name: 'allowlist',
						type: 'string',
						default: '',
						placeholder: 'ACME GmbH, Berlin',
						description: 'Terms that are never replaced, separated by commas (this run only)',
					},
					{
						displayName: 'Custom Rules',
						name: 'customRules',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true, maxValue: 5 },
						placeholder: 'Add Rule',
						default: {},
						description: 'Up to five fields of your own, found by a pattern (regular expression)',
						options: [
							{
								displayName: 'Rule',
								name: 'rule',
								values: [
									{ displayName: 'Label', name: 'label', type: 'string', default: '', description: 'Name of the field, up to 40 characters' },
									{ displayName: 'Pattern', name: 'pattern', type: 'string', default: '', description: 'Regular expression, up to 500 characters' },
									{ displayName: 'Mask', name: 'mask', type: 'string', default: '', description: 'Optional: what replaces the value' },
								],
							},
						],
					},
					{
						displayName: 'Keep Original Text',
						name: 'keepOriginal',
						type: 'boolean',
						default: false,
						description: 'Whether the source field stays in the first output. Off by default so that nothing after this node can pass the real text to an AI.',
					},
					{
						displayName: 'Mapping Lifetime (Hours)',
						name: 'ttlHours',
						type: 'number',
						typeOptions: { minValue: 0 },
						default: 0,
						description: 'The saved mapping token stops working after this time. 0 means no limit.',
					},
					{
						displayName: 'Mapping Output',
						name: 'mappingOutput',
						type: 'options',
						options: [
							{
								name: 'Readable and Encrypted',
								value: 'both',
								description: 'The second output shows the pairs and an encrypted token',
							},
							{
								name: 'Encrypted Only',
								value: 'encrypted',
								description: 'Only the encrypted token. Nothing readable is kept in the execution data.',
							},
						],
						default: 'both',
					},
					{
						displayName: 'Mask Countries',
						name: 'maskCountries',
						type: 'boolean',
						default: false,
						description: 'Whether to replace countries and regions as well',
					},
					{
						displayName: 'Max Wait (Seconds)',
						name: 'maxWait',
						type: 'number',
						typeOptions: { minValue: 10 },
						default: 300,
						description: 'How long to wait for a long text that is processed in the background',
					},
					{
						displayName: 'Placeholder Prefix',
						name: 'prefix',
						type: 'string',
						default: '',
						placeholder: 'B1',
						description: 'Put in front of the placeholders: B1 gives [B1_PERSON_1]. Letters, digits, - and _.',
					},
					{
						displayName: 'Rule Set',
						name: 'ruleset',
						type: 'string',
						default: '',
						description: 'Name of one of your rule sets in AI Data Veil. Empty uses the default of the key.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const veiled: INodeExecutionData[] = [];
		const mappings: INodeExecutionData[] = [];
		const cred = await this.getCredentials('aiDataVeilApi');
		const key = deriveKey(String(cred.mappingSecret ?? ''), String(cred.apiKey ?? ''));

		for (let i = 0; i < items.length; i++) {
			try {
				const sourceField = String(this.getNodeParameter('sourceField', i, 'text')).trim();
				const outputField = String(this.getNodeParameter('outputField', i, 'veiledText')).trim() || 'veiledText';
				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				const text = getPath(items[i].json, sourceField);
				if (typeof text !== 'string' || text.trim() === '') {
					throw new NodeOperationError(this.getNode(), `The field "${sourceField}" is empty or is not text`, {
						itemIndex: i,
					});
				}

				const rules = (((options.customRules as IDataObject | undefined)?.rule as IDataObject[] | undefined) ?? [])
					.filter((r) => String(r.label ?? '').trim() && String(r.pattern ?? '').trim())
					.map((r) => ({
						label: String(r.label).trim(),
						pattern: String(r.pattern),
						...(String(r.mask ?? '').trim() ? { mask: String(r.mask) } : {}),
					}));
				const result = await anonymize(this, {
					text,
					lang: String(this.getNodeParameter('language', i, 'en')),
					mode: String(this.getNodeParameter('mode', i, 'technical')),
					prefix: String(options.prefix ?? '').trim() || undefined,
					ruleset: String(options.ruleset ?? '').trim() || undefined,
					allowlist: String(options.allowlist ?? '')
						.split(',')
						.map((s) => s.trim())
						.filter((s) => s.length > 0),
					maskCountries: options.maskCountries === true,
					rules,
					maxWaitSeconds: Number(options.maxWait) > 0 ? Number(options.maxWait) : 300,
				});

				const pairs = toPairs(result.replacements);
				const id = newVeilId();
				const summary: Record<string, number> = {};
				for (const p of pairs) summary[p.type || 'OTHER'] = (summary[p.type || 'OTHER'] ?? 0) + 1;

				// Output 1 goes on to the AI: the veiled text and counters. No mapping, no token.
				const json = JSON.parse(JSON.stringify(items[i].json)) as Record<string, unknown>;
				if (options.keepOriginal !== true) deletePath(json, sourceField);
				setPath(json, outputField, result.text);
				json.veil_id = id;
				json.veil_summary = summary;
				json.veil_usage = result.usage;
				if (Object.keys(result.infos).length > 0) json.veil_infos = result.infos;
				veiled.push({ json: json as IDataObject, binary: items[i].binary, pairedItem: { item: i } });

				// Output 2 is for looking at and for the Restore node. It is not meant to be connected.
				const token = encryptMapping(pairs, id, key, { ttlHours: Number(options.ttlHours) || undefined });
				const map: IDataObject = { veil_id: id };
				if (options.mappingOutput !== 'encrypted') map.mapping = pairs as unknown as IDataObject[];
				map.veil_token = token;
				if (token.length > LARGE_TOKEN) {
					map.veil_warning = 'The mapping is large. Keep it out of prompts and databases with small limits';
				}
				mappings.push({ json: map, pairedItem: { item: i } });
			} catch (e) {
				const message = e instanceof NodeOperationError ? e.message : friendly(e);
				if (this.continueOnFail()) {
					veiled.push({ json: { error: message }, pairedItem: { item: i } });
					mappings.push({ json: { veil_id: null, error: message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
			}
		}
		return [veiled, mappings];
	}
}
