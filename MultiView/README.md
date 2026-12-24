# MultiView(アプリ本体)

アプリの説明・インストール方法・対応サービスはリポジトリ直下の [README.md](../README.md)([English](../README.en.md))を見てください。

## このフォルダの中身

| パス | 内容 |
|---|---|
| `ios/MultiView/*.swift` | iOS 版(UIKit ネイティブ実装) |
| `ios/DanmakuEngineChecks/` | iOS の弾幕配置エンジンの検証プログラム |
| `App.tsx`, `src/` | Android 版の画面とロジック(React Native / TypeScript) |
| `src/__tests__/` | Jest のテスト |
| `android/` | Android 版のネイティブ部分(Kotlin) |
| `scripts/` | `npm ci` 後に実行される補助スクリプト |

## 開発コマンド

Node.js 22.11 以上が必要です。

```sh
npm ci
npx tsc --noEmit   # 型チェック
npx jest           # テスト
npm run lint       # ESLint
```

Android 版のビルドには JDK 17 と Android SDK が必要です。

```sh
cd android
./gradlew assembleDebug
```

iOS 版は Codemagic(`../codemagic.yaml`)または GitHub Actions(`../.github/workflows/ios-ipa.yml`)でビルドします。手順は `../AGENTS.md` と `../tools/` を参照してください。
