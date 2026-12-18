const patchMock = jest.fn();
const apiMock = jest.fn(() => ({ patch: patchMock }));
const warnMock = jest.fn();

jest.mock('@openops/common', () => ({
  getMicrosoftGraphClient: jest.fn(() => ({ api: apiMock })),
}));

jest.mock('@openops/server-shared', () => ({
  logger: { warn: warnMock },
}));

import { ChatTypes } from '../src/lib/common/chat-types';
import { generateMessageWithButtons } from '../src/lib/common/generate-message-with-buttons';
import {
  removeMessageButtons,
  SentTeamsMessage,
} from '../src/lib/common/remove-message-buttons';

const CARD_CONTENT_TYPE = 'application/vnd.microsoft.card.adaptive';

// The message as Graph returned it when the step sent it, which is what the
// step stores and later edits.
function sentMessage(): SentTeamsMessage {
  const payload = generateMessageWithButtons({
    header: 'Header',
    message: 'Message',
    actions: [
      {
        buttonText: 'Approve',
        buttonStyle: 'positive',
        resumeUrl: 'https://app.openops.com/html/resume_execution.html',
      },
    ],
  });

  return {
    id: 'message-1',
    body: payload.body,
    attachments: payload.attachments.map((attachment) => ({
      ...attachment,
      name: null,
      thumbnailUrl: null,
      teamsAppId: null,
    })),
  };
}

type PatchedAttachment = {
  contentType: string;
  content: string | null;
};

type PatchedCard = {
  version: string;
  $schema: string;
  body: { text: string; separator?: boolean }[];
  actions: unknown[];
};

function patchedRequest(): {
  body: unknown;
  attachments: PatchedAttachment[];
} {
  return patchMock.mock.calls[0][0];
}

function patchedCard(): PatchedCard {
  const card = patchedRequest().attachments.find(
    (attachment) => attachment.contentType === CARD_CONTENT_TYPE,
  );
  return JSON.parse(card?.content ?? '{}');
}

describe('removeMessageButtons', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    patchMock.mockResolvedValue(undefined);
  });

  test('edits the sent card in a chat: drops its buttons and adds the outcome below its text', async () => {
    const message = sentMessage();

    await removeMessageButtons({
      accessToken: 'token',
      chatOrChannel: { id: 'chat-1', type: ChatTypes.CHAT },
      sentMessage: message,
      outcomeText: "✅ Action received: 'Approve'",
    });

    expect(apiMock).toHaveBeenCalledWith('/chats/chat-1/messages/message-1');
    expect(patchedRequest().body).toEqual(message.body);

    const card = patchedCard();
    const originalCard: PatchedCard = JSON.parse(
      message.attachments[0].content ?? '{}',
    );
    expect(card.actions).toEqual([]);
    expect(card.body).toEqual([
      ...originalCard.body,
      {
        type: 'TextBlock',
        text: "✅ Action received: 'Approve'",
        wrap: true,
        separator: true,
      },
    ]);
    // Everything else on the card is kept as it was sent.
    expect(card.version).toBe(originalCard.version);
    expect(card.$schema).toBe(originalCard.$schema);
  });

  test('sends back only the attachment fields Graph accepts on an edit', async () => {
    await removeMessageButtons({
      accessToken: 'token',
      chatOrChannel: { id: 'chat-1', type: ChatTypes.CHAT },
      sentMessage: sentMessage(),
      outcomeText: 'Expired',
    });

    expect(Object.keys(patchedRequest().attachments[0]).sort()).toEqual([
      'content',
      'contentType',
      'contentUrl',
      'id',
      'name',
      'thumbnailUrl',
    ]);
  });

  test('keeps attachments that are not the card unchanged', async () => {
    const message = sentMessage();
    const image = {
      id: 'image-1',
      contentType: 'reference',
      contentUrl: 'https://example.test/image.png',
      content: null,
      name: 'image.png',
      thumbnailUrl: null,
    };
    message.attachments.push(image);

    await removeMessageButtons({
      accessToken: 'token',
      chatOrChannel: { id: 'chat-1', type: ChatTypes.CHAT },
      sentMessage: message,
      outcomeText: 'Expired',
    });

    expect(patchedRequest().attachments[1]).toEqual(image);
  });

  test('edits a channel message through the team and channel path', async () => {
    await removeMessageButtons({
      accessToken: 'token',
      chatOrChannel: {
        id: 'channel-1',
        teamId: 'team-1',
        type: ChatTypes.CHANNEL,
      },
      sentMessage: sentMessage(),
      outcomeText: 'Expired',
    });

    expect(apiMock).toHaveBeenCalledWith(
      '/teams/team-1/channels/channel-1/messages/message-1',
    );
    expect(patchedCard().actions).toEqual([]);
  });

  test('leaves the message alone when the stored message has no card', async () => {
    await removeMessageButtons({
      accessToken: 'token',
      chatOrChannel: { id: 'chat-1', type: ChatTypes.CHAT },
      sentMessage: { ...sentMessage(), attachments: [] },
      outcomeText: 'Expired',
    });

    expect(patchMock).not.toHaveBeenCalled();
    expect(warnMock).toHaveBeenCalledWith(
      'Failed to remove the buttons from a Microsoft Teams message',
      expect.objectContaining({ messageId: 'message-1' }),
    );
  });

  test('does not throw when Teams rejects the edit', async () => {
    patchMock.mockRejectedValue(new Error('Forbidden'));

    await expect(
      removeMessageButtons({
        accessToken: 'token',
        chatOrChannel: { id: 'chat-1', type: ChatTypes.CHAT },
        sentMessage: sentMessage(),
        outcomeText: 'Expired',
      }),
    ).resolves.toBeUndefined();

    expect(warnMock).toHaveBeenCalledWith(
      'Failed to remove the buttons from a Microsoft Teams message',
      expect.objectContaining({ messageId: 'message-1' }),
    );
  });
});
