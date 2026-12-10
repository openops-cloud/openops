import { BlockAuth, Property, Validators } from '@openops/blocks-framework';

const markdown = `
To get your Floo API key:

1. Sign in to Floo and open your account settings.
2. Create an API key and copy it (the same key used as the \`FLOO_KEY\` environment variable for the Floo MCP server).
3. Paste it below. Requests are sent to the Floo API as \`Authorization: Bearer <key>\`.

Floo documentation: https://getfloo.com/docs/guides/mcp`;

export const flooAuth = BlockAuth.CustomAuth({
  required: true,
  authProviderKey: 'floo',
  authProviderDisplayName: 'Floo',
  authProviderLogoUrl: '/blocks/floo.png',
  description: markdown,
  props: {
    apiUrl: Property.ShortText({
      displayName: 'API URL',
      description: 'The base URL for the Floo API',
      required: true,
      validators: [Validators.url],
      defaultValue: 'https://api.getfloo.com/v1',
    }),
    apiKey: Property.SecretText({
      required: true,
      displayName: 'API key',
      description: 'The Floo API key to use to connect to Floo',
    }),
  },
});

export interface FlooAuth {
  apiUrl: string;
  apiKey: string;
}
