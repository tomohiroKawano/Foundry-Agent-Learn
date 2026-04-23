import "dotenv/config";
import { DefaultAzureCredential } from "@azure/identity";
import { AIProjectClient } from "@azure/ai-projects";
import * as fs from "fs";
import * as path from "path";

const PROJECT_ENDPOINT = process.env.PROJECT_ENDPOINT!;
const MODEL_DEPLOYMENT = process.env.MODEL_DEPLOYMENT ?? "gpt-4.1-mini";
const CSV_FILE_PATH = process.env.CSV_FILE_PATH ?? "./data/shortage.csv";
const AGENT_NAME = process.env.AGENT_NAME ?? "MyAgent";
const CREATE_AGENT_VERSION = process.env.CREATE_AGENT_VERSION === "true";

if (!PROJECT_ENDPOINT) {
  throw new Error("PROJECT_ENDPOINT is not set.");
}

async function main(): Promise<void> {
  const project = new AIProjectClient(
    PROJECT_ENDPOINT,
    new DefaultAzureCredential()
  );
  const openai = project.getOpenAIClient();

  const assetFilePath = path.resolve(CSV_FILE_PATH);
  if (!fs.existsSync(assetFilePath)) {
    throw new Error(`CSV file not found: ${assetFilePath}`);
  }

  let agentVersion = "latest";
  let shouldCreateVersion = true;

  if (!CREATE_AGENT_VERSION) {
    if (typeof project.agents.getVersion === "function") {
      try {
        const existing = await project.agents.getVersion(AGENT_NAME, "latest");
        agentVersion = existing.version;
        shouldCreateVersion = false;
        console.log(`[Agent] Reusing existing agent: ${existing.name} v${existing.version}`);
      } catch {
        // Some endpoints do not support "latest" for getVersion.
      }
    }

    if (shouldCreateVersion && typeof project.agents.listVersions === "function") {
      try {
        for await (const existing of project.agents.listVersions(AGENT_NAME)) {
          agentVersion = existing.version;
          shouldCreateVersion = false;
          console.log(`[Agent] Reusing existing agent: ${existing.name} v${existing.version}`);
          break;
        }
      } catch {
        // Agent does not exist yet. Create a new version below.
      }
    }
  }

  if (shouldCreateVersion) {
      const fileStream = fs.createReadStream(assetFilePath);
  
      // 1) CSVアップロード
      const uploadedFile = await openai.files.create({
        file: fileStream,
        purpose: "assistants",
      });
  
      console.log(`Uploaded file: ${uploadedFile.id}`);
  
      // 2) Code Interpreter付きAgentを作成（ファイルはここで指定）
      const created = await project.agents.createVersion(AGENT_NAME, {
        kind: "prompt",
        model: MODEL_DEPLOYMENT,
        instructions: [
          "You are a business analysis assistant.",
          "Rules:",
          "- Use Code Interpreter for CSV analysis, calculations, tables, and charts.",
          "- Use Web Search only when the user asks for current events, recent market trends, or up-to-date public information.",
          "- First analyze the uploaded CSV.",
          "- If current external information would improve the explanation, use Web Search and include grounded findings in the answer.",
          "- Summarize the result clearly in Japanese.",
          "- When generating charts, always use 'import matplotlib; matplotlib.use(\"Agg\")' before any other matplotlib import, then save the figure to a file using savefig() and do NOT call plt.show().",
        ].join(" "),
        tools: [
          {
            type: "code_interpreter",
            container: {
              type: "auto",
              file_ids: [uploadedFile.id],
            },
          },
          {
            type: "web_search",
            user_location: {
              type: "approximate",
              country: "JP",
              city: "Tokyo",
              region: "Tokyo",
            },
          },
        ],
      });
  
      agentVersion = created.version;
      console.log(`Created agent: ${created.name} v${created.version}`);
    }
    
  // 3) Conversation作成(トーク履歴を補完するセッションのようなもの) - 省略可能。Response作成時にconversationを指定しない場合は、OpenAI側で自動的にConversationが作成されます。
  const conversation = await openai.conversations.create();

  // 4) Response実行
  const response = await openai.responses.create(
    {
      conversation: conversation.id,
      input:
        "このCSVは日本の人口推移です。データを分析し、傾向を説明してください。さらに、2025年までの最新の日本の人口推移を反映したグラフをPNGで作成してください。検索により追加した具体的な値も教えてください。グラフはplt.show()を使わず、`matplotlib.use('Agg')` を先頭でセットしてから savefig('/mnt/data/output.png') でPNGファイルとして保存してください。",
    },
    {
      body: {
        agent: {
          name: AGENT_NAME,
          type: "agent_reference",
        },
      },
    }
  );

  console.log(`[Agent] Using agent version: ${agentVersion}`);

  // 5) 出力テキストをコンソールに表示
  const outputText = response.output_text ?? "";
  console.log("\n=== Response Text ===");
  console.log(outputText || "(no text output)");

  const outputDir = path.resolve("result");
  fs.mkdirSync(outputDir, { recursive: true });

  // 6) image_generation_call の base64 結果を優先して保存
  const generatedImage = response.output?.find(
    (output): output is Extract<NonNullable<typeof response.output>[number], { type: "image_generation_call" }> =>
      output.type === "image_generation_call"
  );

  if (generatedImage?.result) {
    const outputPath = path.join(outputDir, "output.png");
    fs.writeFileSync(outputPath, Buffer.from(generatedImage.result, "base64"));
    console.log(`Image saved successfully: ${outputPath}`);
    return;
  }

  // 7) image_generation_call が無い場合は message annotations 全体から container file を探す
  for (const output of response.output ?? []) {
    if (output.type !== "message") {
      continue;
    }

    for (const content of output.content ?? []) {
      if (content.type !== "output_text" || !content.annotations) {
        continue;
      }

      for (const annotation of content.annotations) {
        if (annotation.type !== "container_file_citation") {
          continue;
        }

        console.log(
          `Found generated file: ${annotation.filename} (ID: ${annotation.file_id})`
        );

        const safeFilename = path.basename(annotation.filename) || "output.png";
        const fileContent = await openai.containers.files.content.retrieve(
          annotation.file_id,
          { container_id: annotation.container_id }
        );

        const chunks: Buffer[] = [];
        for await (const chunk of fileContent.body as AsyncIterable<Uint8Array>) {
          chunks.push(Buffer.from(chunk));
        }

        const outputPath = path.join(outputDir, safeFilename);
        fs.writeFileSync(outputPath, Buffer.concat(chunks));
        console.log(`File downloaded successfully: ${outputPath}`);
        return;
      }
    }
  }

  console.log("No downloadable file metadata found in response");

  // 8) クリーンアップ
  // await project.agents.deleteVersion(agent.name, agent.version);
  // console.log(`Deleted agent: ${agent.name} v${agent.version}`);
}

main().catch((err) => {
  console.error("The sample encountered an error:", err);
  process.exit(1);
});