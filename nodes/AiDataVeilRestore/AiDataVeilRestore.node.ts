import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type { Pair } from '../../lib/mapping';
import { deriveKey, MappingError, resolveMapping } from '../../lib/mapping';
import { getPath, setPath } from '../../lib/path';
import type { UnknownPolicy } from '../../lib/restore';
import { RestoreError, restoreDeep, restoreText } from '../../lib/restore';

/** The value of a "JSON" field can arrive as text. A mapping token stays text, everything else is read as JSON. */
function parseIfJson(value: unknown): unknown {
	if (typeof value !== 'string') return value;
	const t = value.trim();
	if (t.startsWith('veil1.') || !(t.startsWith('{') || t.startsWith('['))) return value;
	try {
		return JSON.parse(t);
	} catch {
		return value;
	}
}

// Older n8n versions (before about 1.100) do not have NodeConnectionTypes: fall back to the plain value
const MAIN = (NodeConnectionTypes as { Main?: 'main' } | undefined)?.Main ?? 'main';

export class AiDataVeilRestore implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AI Data Veil Restore',
		name: 'aiDataVeilRestore',
		icon: { light: 'file:aidataveil.svg', dark: 'file:aidataveil.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{ $parameter["operation"] === "restoreObject" ? "Restore object" : "Restore text" }}',
		description:
			'Put the real names and values back into a text that came from an AI. Works on your server only, no call to AI Data Veil',
		defaults: { name: 'AI Data Veil Restore' },
		inputs: [MAIN],
		// Deliberately not usable as an AI tool: an agent must not be able to call the veil or restore steps itself
		usableAsTool: undefined,
		outputs: [MAIN],
		credentials: [{ name: 'aiDataVeilApi', required: true }],
		properties: [
			{
				displayName:
					'Put this node at the end of the workflow, before a person or a system that may see the real values. Do not send its result to another AI',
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
						name: 'Restore Text',
						value: 'restoreText',
						action: 'Restore the real values in a text',
					},
					{
						name: 'Restore Object',
						value: 'restoreObject',
						action: 'Restore the real values in all texts of an object',
						description: 'For answers in JSON: every text value is restored, keys and numbers stay',
					},
				],
				default: 'restoreText',
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				default: '={{ $json.output }}',
				required: true,
				displayOptions: { show: { operation: ['restoreText'] } },
				description: 'The text with placeholders, usually the answer of the AI',
			},
			{
				displayName: 'Object',
				name: 'object',
				type: 'json',
				default: '={{ $json.output }}',
				required: true,
				displayOptions: { show: { operation: ['restoreObject'] } },
				description: 'The object or list with placeholders in its texts',
			},
			{
				displayName: 'Mapping',
				name: 'mapping',
				type: 'json',
				default: "={{ $('AI Data Veil').all(1) }}",
				required: true,
				description:
					'Where the mapping comes from. By default the second output (Mapping) of the node named AI Data Veil, in this run. Change the name if you renamed that node. In a later run, load the saved token (or the pairs) from your storage and give it here',
			},
			{
				displayName: 'Output Field',
				name: 'outputField',
				type: 'string',
				default: 'restoredText',
				required: true,
				description: 'Field that receives the restored text or object',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Case-Insensitive Matching',
						name: 'caseInsensitive',
						type: 'boolean',
						default: true,
						description: 'Whether [person_1] counts as [PERSON_1]. AIs sometimes change the case.',
					},
					{
						displayName: 'Include Input Fields',
						name: 'includeInput',
						type: 'boolean',
						default: true,
						description: 'Whether the fields of the incoming item stay in the result',
					},
					{
						displayName: 'Restore Without Brackets',
						name: 'withoutBrackets',
						type: 'boolean',
						default: true,
						description: 'Whether PERSON_1 is restored as well, without the square brackets',
					},
					{
						displayName: 'Unknown Placeholders',
						name: 'unknown',
						type: 'options',
						options: [
							{ name: 'Leave as They Are', value: 'leave' },
							{ name: 'Remove', value: 'remove' },
							{ name: 'Stop With an Error', value: 'error' },
						],
						default: 'leave',
						description: 'What to do with placeholders that are not in the mapping (for example made up by the AI)',
					},
					{
						displayName: 'Veil ID Field',
						name: 'veilIdField',
						type: 'string',
						default: 'veil_id',
						description: 'If the incoming item still has the veil_id, it selects the right mapping. Without it the position of the item is used.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const cred = await this.getCredentials('aiDataVeilApi');
		const key = deriveKey(String(cred.mappingSecret ?? ''), String(cred.apiKey ?? ''));

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = String(this.getNodeParameter('operation', i, 'restoreText'));
				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				const outputField = String(this.getNodeParameter('outputField', i, 'restoredText')).trim() || 'restoredText';
				const veilIdField = String(options.veilIdField ?? 'veil_id').trim();
				const veilId = veilIdField ? getPath(items[i].json, veilIdField) : undefined;

				let pairs: Pair[];
				try {
					pairs = resolveMapping(parseIfJson(this.getNodeParameter('mapping', i)), key, {
						veilId: typeof veilId === 'string' ? veilId : undefined,
						position: i,
					});
				} catch (e) {
					throw new NodeOperationError(
						this.getNode(),
						e instanceof MappingError ? e.message : 'The mapping could not be read',
						{ itemIndex: i },
					);
				}
				const opts = {
					unknown: String(options.unknown ?? 'leave') as UnknownPolicy,
					caseInsensitive: options.caseInsensitive !== false,
					withoutBrackets: options.withoutBrackets !== false,
				};

				let value: unknown;
				let report;
				if (operation === 'restoreObject') {
					const r = restoreDeep(parseIfJson(this.getNodeParameter('object', i)), pairs, opts);
					value = r.value;
					report = r.report;
				} else {
					const text = this.getNodeParameter('text', i);
					if (typeof text !== 'string') {
						throw new NodeOperationError(this.getNode(), 'The text is empty or is not text', { itemIndex: i });
					}
					const r = restoreText(text, pairs, opts);
					value = r.text;
					report = r.report;
				}

				const json: Record<string, unknown> =
					options.includeInput === false ? {} : (JSON.parse(JSON.stringify(items[i].json)) as Record<string, unknown>);
				setPath(json, outputField, value);
				json.veil_restore_report = report;
				out.push({ json: json as IDataObject, binary: items[i].binary, pairedItem: { item: i } });
			} catch (e) {
				const message =
					e instanceof NodeOperationError || e instanceof RestoreError ? e.message : String((e as Error)?.message ?? 'Failed');
				if (this.continueOnFail()) {
					out.push({ json: { error: message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
			}
		}
		return [out];
	}
}
