import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class AiDataVeilApi implements ICredentialType {
	name = 'aiDataVeilApi';

	displayName = 'AI Data Veil API';

	icon = {
		light: 'file:aidataveil.svg',
		dark: 'file:aidataveil.dark.svg',
	} as const;

	documentationUrl = 'https://aidataveil.eu/en/api';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Create it in AI Data Veil under Setup → API keys. It starts with veil_ and is shown once',
		},
		{
			displayName: 'Server URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.aidataveil.eu',
			description:
				'Leave as is. Change it only if you run AI Data Veil on your own server (Enterprise)',
		},
		{
			displayName: 'Mapping Secret',
			name: 'mappingSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			description:
				'Optional. Protects the saved placeholder mappings (a token that only the Restore node can read). It never leaves n8n. Without a secret, the key is derived from the API key. If you change the secret or the key, mappings saved earlier can no longer be read',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Free and not counted: only returns the size of a short text
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/v1/tokens',
			method: 'POST',
			body: { text: 'test' },
		},
	};
}
