# agent-learn

Azure AI Projects SDK を使って、Agent + Responses API の実行パターンを学習するためのサンプル集です。

このフォルダには、CSV 分析、Code Interpreter 実行、Web Search 併用、生成ファイル(PNG)ダウンロードまでを含む TypeScript サンプルが入っています。

## フォルダ構成

- `src/index_NoTool.ts`
  - `input_file` を使ってファイルを渡す検証用サンプル
  - API 制約の検証に使う用途
- `src/index_Tool1.ts`
  - Code Interpreter 付き Agent の基本パターン
  - `CREATE_AGENT_VERSION` フラグで既存バージョン再利用に対応
- `src/index_Tool2.ts`
  - Code Interpreter + Web Search を併用するパターン
  - `CREATE_AGENT_VERSION` フラグで既存バージョン再利用に対応
- `data/sample_sales.csv`, `data/sample_stock.csv`, `data/shortage.csv`
  - サンプル入力データ
- `result/`
  - ダウンロードされた生成ファイルの出力先

## セットアップ

1. 依存関係をインストール

```bash
npm install
```

2. 環境変数を設定

`.env.example` を参考に `.env` を作成します。

```env
PROJECT_ENDPOINT={Project endpoint}
MODEL_DEPLOYMENT=gpt-4.1-mini
CSV_FILE_PATH=./data/shortage.csv
AGENT_NAME=MyAgent
CREATE_AGENT_VERSION=true
```

### 環境変数の意味

- `PROJECT_ENDPOINT`
  - Azure AI Project のエンドポイント
- `MODEL_DEPLOYMENT`
  - 利用するモデルデプロイ名
- `CSV_FILE_PATH`
  - 入力 CSV のパス
- `AGENT_NAME`
  - Agent 名
- `CREATE_AGENT_VERSION`
  - `true`: 毎回 `createVersion` を実行して新規バージョン作成
  - `false`: 既存バージョンを再利用（存在しない場合のみ新規作成）

## 実行方法

```bash
npm run notool
npm run tool1
npm run tool2
```

## 各サンプルの違い

### notool (`src/index_NoTool.ts`)

- Agent を作成して `agent_reference` で Responses を実行
- `input_file` を使った添付検証を行う構成
- CSV ファイルでは `unsupported_file` になるケースがあるため、実運用向けというより挙動確認向け

### tool1 (`src/index_Tool1.ts`)

- Code Interpreter を Agent の `tools` に設定
- CSV は `createVersion` 時に `container.file_ids` で添付
- `CREATE_AGENT_VERSION=false` のとき既存 Agent バージョンを再利用

### tool2 (`src/index_Tool2.ts`)

- tool1 の構成に加えて Web Search を `tools` に追加
- 外部情報を補足しながら回答させる検証に利用可能

## 生成ファイルの保存仕様

コードは以下の順で画像ファイルを取得します。

1. `image_generation_call.result` があれば base64 から直接保存
2. ない場合は `container_file_citation` からファイルを取得して保存

保存先は `result/` ディレクトリです。

## 注意点

- Agent 参照(`agent_reference`)を使う場合、`responses.create` 側で `tools` を上書き指定すると API エラーになることがあります。
- CSV を Code Interpreter で扱う場合は、`input_file` より `container.file_ids` で渡す構成が安定です。
- 既存 Agent を再利用する場合、過去バージョンに紐づいた設定（添付ファイル、ツール構成）がそのまま影響します。

## 認証

サンプルは `DefaultAzureCredential` を使用します。ローカル実行時は Azure CLI ログインや環境変数ベースの資格情報を事前に設定してください。
