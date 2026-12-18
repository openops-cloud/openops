import {
  createAction,
  Property,
  StoreScope,
  Validators,
} from '@openops/blocks-framework';
import {
  buildWrapperUrl,
  followUpFormProperty,
  resolveButtonForm,
} from '@openops/common';
import { networkUtls, SharedSystemProp, system } from '@openops/server-shared';
import { ExecutionType } from '@openops/shared';
import { chatExists } from '../common/chat-exists';
import { ChannelOption, ChatOption, ChatTypes } from '../common/chat-types';
import { chatsAndChannels } from '../common/chats-and-channels';
import {
  TeamsMessageAction,
  TeamsMessageButton,
} from '../common/generate-message-with-buttons';
import {
  getOrCreateUserChat,
  isEmail,
} from '../common/get-or-create-user-chat';
import { microsoftTeamsAuth } from '../common/microsoft-teams-auth';
import { onActionReceived } from '../common/on-action-received';
import { removeMessageButtons } from '../common/remove-message-buttons';
import { sendChatOrChannelMessage } from '../common/send-chat-or-channel-message';
import { waitForInteraction } from '../common/wait-for-interaction';

export const requestActionMessageAction = createAction({
  auth: microsoftTeamsAuth,
  name: 'microsoft_teams_request_action_message',
  displayName: 'Request Action',
  description:
    'Send a message to a user or a channel and wait until an action is selected',
  isWriteAction: true,
  props: {
    chatOrChannel: chatsAndChannels,
    header: Property.ShortText({
      displayName: 'Header',
      required: true,
    }),
    message: Property.ShortText({
      displayName: 'Message',
      required: false,
    }),
    actions: Property.Array({
      displayName: 'Action Buttons',
      required: true,
      validators: [Validators.maxArrayLength(6)],
      defaultValue: [
        {
          buttonText: 'Approve',
          buttonStyle: 'positive',
        },
        { buttonText: 'Dismiss', buttonStyle: 'destructive' },
        { buttonText: 'Snooze', buttonStyle: 'default' },
      ],
      properties: {
        buttonText: Property.ShortText({
          displayName: 'Button text',
          required: true,
        }),
        buttonStyle: Property.StaticDropdown({
          displayName: 'Button color',
          required: true,
          defaultValue: 'default',
          options: {
            options: [
              { label: 'Blue', value: 'positive' },
              { label: 'Red', value: 'destructive' },
              { label: 'Transparent', value: 'default' },
            ],
          },
        }),
        followUpForm: followUpFormProperty,
      },
    }),
    timeoutInDays: Property.Number({
      displayName: 'Wait Timeout in Days',
      description: 'Number of days to wait for an action.',
      defaultValue: 3,
      required: true,
      validators: [Validators.minValue(1)],
    }),
  },
  async run(context) {
    const { chatOrChannel, header, message, actions } =
      context.propsValue as unknown as {
        chatOrChannel: ChatOption | ChannelOption | string;
        header: string;
        message: string;
        actions: TeamsMessageAction[];
      };

    let finalChatOrChannel: ChatOption | ChannelOption = chatOrChannel as
      ChatOption | ChannelOption;

    if (typeof chatOrChannel === 'string') {
      if (isEmail(chatOrChannel)) {
        const chatId = await getOrCreateUserChat(
          context.auth.access_token,
          chatOrChannel,
        );
        finalChatOrChannel = { id: chatId, type: ChatTypes.CHAT };
      } else {
        const exists = await chatExists(
          context.auth.access_token,
          chatOrChannel,
        );
        if (!exists) {
          const chatId = await getOrCreateUserChat(
            context.auth.access_token,
            chatOrChannel,
          );
          finalChatOrChannel = { id: chatId, type: ChatTypes.CHAT };
        } else {
          finalChatOrChannel = { id: chatOrChannel, type: ChatTypes.CHAT };
        }
      }
    }

    if (context.executionType === ExecutionType.BEGIN) {
      const apiUrl = await networkUtls.getPublicUrl();
      const frontendUrl = system
        .getOrThrow(SharedSystemProp.FRONTEND_URL)
        .replace(/\/$/, '');

      // Resolved before anything is sent, so an invalid form fails the step
      // instead of reaching the recipient.
      const forms = actions.map((action) => resolveButtonForm(action, header));

      const preparedActions: TeamsMessageButton[] = actions.map(
        (action, index) => {
          const resumeUrl = context.generateResumeUrl(
            {
              queryParams: {
                executionCorrelationId: context.run.pauseId,
                button: action.buttonText,
              },
            },
            apiUrl,
          );
          return {
            ...action,
            resumeUrl: buildWrapperUrl({
              frontendUrl,
              isTest: context.run.isTest,
              resumeUrl,
              form: forms[index],
            }),
          };
        },
      );

      const result = await sendChatOrChannelMessage({
        accessToken: context.auth.access_token,
        chatOrChannel: finalChatOrChannel,
        header,
        message,
        actions: preparedActions,
      });

      await context.store.put(
        `teamsMessage_${context.currentExecutionPath}`,
        result,
        StoreScope.FLOW_RUN,
      );

      return await waitForInteraction(
        result,
        context.propsValue.timeoutInDays,
        context,
        context.currentExecutionPath,
      );
    }

    const messageObj: any = await context.store.get(
      `teamsMessage_${context.currentExecutionPath}`,
      StoreScope.FLOW_RUN,
    );

    if (!messageObj) {
      throw new Error(
        'Could not fetch teams message from store, context.currentExecutionPath: ' +
          context.currentExecutionPath,
      );
    }

    const result = await onActionReceived({
      messageObj,
      actions,
      context,
    });

    // Undefined means the step paused again because the resume was meant for
    // another step; the buttons must stay until this one is answered.
    // Channel messages are left as they are: editing them needs the
    // ChannelMessage.ReadWrite permission, which requires tenant admin consent
    // and is not requested by the connection.
    if (
      result.isExpired !== undefined &&
      finalChatOrChannel.type === ChatTypes.CHAT
    ) {
      await removeMessageButtons({
        accessToken: context.auth.access_token,
        chatOrChannel: finalChatOrChannel,
        sentMessage: messageObj,
        outcomeText: result.isExpired
          ? '❗ The time to act on this message has expired.'
          : `✅ Action received: '${result.action}'`,
      });
    }

    return result;
  },
});
