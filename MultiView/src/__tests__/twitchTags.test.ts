import {parseTwitchTags} from '../danmaku';

// IRCv3 のタグ値のエスケープ: \: → ; / \s → 空白 / \\ → \ / \r / \n。
describe('parseTwitchTags', () => {
  it('decodes the usual escapes', () => {
    expect(parseTwitchTags('system-msg=5\\sraiders\\sfrom\\sfoo;x=a\\:b\\r\\n')).toEqual({
      'system-msg': '5 raiders from foo',
      x: 'a;b\r\n',
    });
  });

  it('decodes an escaped backslash once and does not turn "\\\\s" into a space', () => {
    // 値 "C:\sub\s" は "C\:\\sub\\s" とエスケープされて届く。
    expect(parseTwitchTags('msg-param-sub-plan-name=C\\:\\\\sub\\\\s')['msg-param-sub-plan-name']).toBe('C;\\sub\\s');
    expect(parseTwitchTags('a=back\\\\slash')).toEqual({a: 'back\\slash'});
  });

  it('drops a lone trailing backslash and keeps unknown escapes as the plain character', () => {
    expect(parseTwitchTags('a=end\\;b=\\q')).toEqual({a: 'end', b: 'q'});
  });
});
