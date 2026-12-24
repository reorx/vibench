import { describe, expect, it } from '@vibench/test-kit';
import { composePrompt } from '../src/blocks/attachments.ts';

describe('没有附件时第一条消息只包含描述', () => {
  it.each(['给项目加上登录接口', '  \n给项目加上登录接口\n\n\t', ''])('原样返回 %j', (description) => {
    expect(composePrompt({ description })).toEqual({ text: description, images: [] });
    // One shown later that is not on the device keeps its placeholder, as one in the description does.
    expect(composePrompt({ description, shown: [{ itemId: 'a', name: 'a.png' }] }).shown?.get('a')).toBe('![[a.png]]');
  });
});
