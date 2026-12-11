import { listMessages, NO_MESSAGES } from './messages';

describe('listMessages', () => {
  it('is empty at first', () => {
    expect(listMessages(NO_MESSAGES)).toEqual([]);
  });

  it('puts the answer to what the user has just done first', () => {
    const messages = { queue: 'q', rescue: 'r', unsaved: 'u', wake: 'w', camera: 'c', action: 'a' };
    expect(listMessages(messages).map(({ text }) => text)).toEqual(['a', 'c', 'w', 'u', 'r', 'q']);
  });

  it('leaves out what there is not, but nothing else', () => {
    expect(listMessages({ ...NO_MESSAGES, queue: 'q', rescue: 'r' })).toEqual([
      { source: 'rescue', text: 'r' },
      { source: 'queue', text: 'q' },
    ]);
  });
});
