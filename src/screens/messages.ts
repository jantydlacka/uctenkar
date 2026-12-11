/** `wake`: why waking failed; `rescue`: what a successful one reported; `action`: what the user did. */
export type MessageSource = 'action' | 'wake' | 'rescue' | 'queue';

export type Messages = Record<MessageSource, string | null>;

export const NO_MESSAGES: Messages = { action: null, wake: null, rescue: null, queue: null };

const ORDER: MessageSource[] = ['action', 'wake', 'rescue', 'queue'];

export const listMessages = (messages: Messages): { source: MessageSource; text: string }[] =>
  ORDER.flatMap((source) => {
    const text = messages[source];
    return text === null ? [] : [{ source, text }];
  });
