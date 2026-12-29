// URL の読み取り。アプリの中の global.URL は React Native の簡易版
// (react-native/Libraries/Blob/URL)で、Node やブラウザの URL と次の点が違う。
// - http(s) 以外(multiview:// など)の hostname が常に ''、pathname が常に '/'
// - パスやクエリのどこかに @ があると、その後ろを hostname として返す
//   (https://www.youtube.com/@name の hostname が 'name' になる)
// - hostname を小文字にしない、スキームのない値でも例外にならない
// - クエリの値を '=' で切り、2つ目以降の '=' から後ろを捨てる
// テスト(Node の URL)では隠れてしまうので、hostname やクエリが要る所はこの関数で読む。

export type URLParts = {
  protocol: string;
  hostname: string;
  pathname: string;
  search: string;
  hash: string;
  query: Map<string, string>;
};

const urlPattern = /^([a-zA-Z][a-zA-Z\d+.-]*:)(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/;

// スキームのない値('@handle' や 'channel/UC…')は null。
export function parseURLParts(raw: string): URLParts | null {
  const match = urlPattern.exec(raw.trim());
  if (!match) {
    return null;
  }
  const [, protocol, authority = '', path = '', search = '', hash = ''] = match;
  // userinfo(user:pass@)を外し、ポートを外す。
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const hostname = (hostPort.startsWith('[') ? hostPort.replace(/^(\[[^\]]*\]).*$/, '$1') : hostPort.replace(/:\d*$/, ''))
    .toLowerCase();
  return {
    protocol: protocol.toLowerCase(),
    hostname,
    pathname: path || '/',
    search: search === '?' ? '' : search,
    hash: hash === '#' ? '' : hash,
    query: parseQueryString(search),
  };
}

// 'a=1&b=2'(先頭の ? や # は無くてもよい)を読む。同じ名前は最初の値。
export function parseQueryString(raw: string): Map<string, string> {
  const output = new Map<string, string>();
  raw.replace(/^[?#]/, '').split('&').forEach(pair => {
    if (!pair) {
      return;
    }
    const separator = pair.indexOf('=');
    const key = decodeQueryComponent(separator >= 0 ? pair.slice(0, separator) : pair);
    const value = separator >= 0 ? decodeQueryComponent(pair.slice(separator + 1)) : '';
    if (!output.has(key)) {
      output.set(key, value);
    }
  });
  return output;
}

function decodeQueryComponent(value: string): string {
  const spaced = value.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}
