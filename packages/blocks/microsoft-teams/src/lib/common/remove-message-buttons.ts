import { getMicrosoftGraphClient } from '@openops/common';
import { logger } from '@openops/server-shared';
import { ChannelOption, ChatOption, ChatTypes } from './chat-types';

const ADAPTIVE_CARD_CONTENT_TYPE = 'application/vnd.microsoft.card.adaptive';

type SentTeamsAttachment = {
  id: string;
  contentType: string;
  contentUrl: string | null;
  content: string | null;
  name?: string | null;
  thumbnailUrl?: string | null;
};

// The part of the message Graph returned when the step sent it, which the
// step keeps in its store.
export type SentTeamsMessage = {
  id: string;
  body: { contentType: string; content: string };
  attachments: SentTeamsAttachment[];
};

// Edits a sent message so its buttons can no longer be clicked: the card loses
// its buttons and gains a line saying what happened. The card is taken from
// the message as it was sent, so everything else on it stays the same.
export const removeMessageButtons = async ({
  accessToken,
  chatOrChannel,
  sentMessage,
  outcomeText,
}: {
  accessToken: string;
  chatOrChannel: ChatOption | ChannelOption;
  sentMessage: SentTeamsMessage;
  outcomeText: string;
}): Promise<void> => {
  const messagePath =
    chatOrChannel.type === ChatTypes.CHAT
      ? `/chats/${chatOrChannel.id}/messages/${sentMessage.id}`
      : `/teams/${chatOrChannel.teamId}/channels/${chatOrChannel.id}/messages/${sentMessage.id}`;

  try {
    if (
      !sentMessage.attachments?.some(
        (attachment) => attachment.contentType === ADAPTIVE_CARD_CONTENT_TYPE,
      )
    ) {
      throw new Error('The sent message has no card');
    }

    await getMicrosoftGraphClient(accessToken)
      .api(messagePath)
      .patch({
        body: sentMessage.body,
        attachments: sentMessage.attachments.map((attachment) =>
          toEditableAttachment(attachment, outcomeText),
        ),
      });
  } catch (error) {
    // The action was already received, so a message that cannot be edited
    // (for example a connection without permission to edit channel messages)
    // must not fail the step.
    logger.warn('Failed to remove the buttons from a Microsoft Teams message', {
      messageId: sentMessage.id,
      chatOrChannelType: chatOrChannel.type,
      error,
    });
  }
};

// Graph returns read-only fields on an attachment (such as teamsAppId) that it
// does not take back on an edit, so only the editable ones are sent.
function toEditableAttachment(
  attachment: SentTeamsAttachment,
  outcomeText: string,
): Required<SentTeamsAttachment> {
  return {
    id: attachment.id,
    contentType: attachment.contentType,
    contentUrl: attachment.contentUrl,
    content:
      attachment.contentType === ADAPTIVE_CARD_CONTENT_TYPE &&
      attachment.content
        ? withoutButtons(attachment.content, outcomeText)
        : attachment.content,
    name: attachment.name ?? null,
    thumbnailUrl: attachment.thumbnailUrl ?? null,
  };
}

function withoutButtons(cardContent: string, outcomeText: string): string {
  const card = JSON.parse(cardContent);

  return JSON.stringify({
    ...card,
    body: [
      ...(card.body ?? []),
      { type: 'TextBlock', text: outcomeText, wrap: true, separator: true },
    ],
    actions: [],
  });
}
