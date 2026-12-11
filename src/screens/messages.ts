/**
 * `action`: what the user did; `camera`: why a photo was not taken, or what was saved instead;
 * `wake`: why waking failed; `unsaved`: a photo that waits to be saved; `rescue`: what a successful wake reported.
 */
export type MessageSource = 'action' | 'camera' | 'wake' | 'unsaved' | 'rescue' | 'queue';

export type Messages = Record<MessageSource, string | null>;

export const NO_MESSAGES: Messages = { action: null, camera: null, wake: null, unsaved: null, rescue: null, queue: null };

const ORDER: MessageSource[] = ['action', 'camera', 'wake', 'unsaved', 'rescue', 'queue'];

export const listMessages = (messages: Messages): { source: MessageSource; text: string }[] =>
  ORDER.flatMap((source) => {
    const text = messages[source];
    return text === null ? [] : [{ source, text }];
  });
