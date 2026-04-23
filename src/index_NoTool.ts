import "dotenv/config";
import { DefaultAzureCredential } from "@azure/identity";
import { AIProjectClient } from "@azure/ai-projects";
import * as fs from "fs";
import * as path from "path";

const PROJECT_ENDPOINT = process.env.PROJECT_ENDPOINT!;
const MODEL_DEPLOYMENT = process.env.MODEL_DEPLOYMENT ?? "gpt-4.1-mini";
const CSV_FILE_PATH = process.env.CSV_FILE_PATH ?? "./data/shortage.csv";
const AGENT_NAME = process.env.AGENT_NAME ?? "MyAgent";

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

  const fileStream = fs.createReadStream(assetFilePath);

  // 1) CSVアップロード
  const uploadedFile = await openai.files.create({
    file: fileStream,
    purpose: "assistants",
  });

  console.log(`Uploaded file: ${uploadedFile.id}`);

  // 2) Code Interpreter付きAgentを作成
  const agent = await project.agents.createVersion(AGENT_NAME,{
    kind: "prompt",
    model: MODEL_DEPLOYMENT,
    instructions: [
      "You are a business analysis assistant.",
      "Use Code Interpreter whenever the user asks for calculations, CSV analysis, tables, or charts.",
      "First inspect the uploaded CSV columns and explain them in simple Japanese.",
      "If the user asks for a chart, generate it with Python and save it as a PNG file.",
      "After using the tool, summarize the result clearly in Japanese."
    ].join(" ")
  });

  console.log(`Created agent: ${agent.name} v${agent.version}`);

  // 3) Conversation作成
  const conversation = await openai.conversations.create();

  // 4) Response実行
  const response = await openai.responses.create(
    {
      conversation: conversation.id,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: "このCSVは日本の人口推移です。データを分析し、傾向を説明してください。さらに、2025年までの最新の日本の人口推移を反映したグラフをPNGで作成してください。グラフはplt.show()を使わず、`matplotlib.use('Agg')` を先頭でセットしてから savefig() でPNGファイルとして保存してください。",
            },
            {
              type: "input_file",
              file_id: uploadedFile.id,
            },
          ],
        },
      ],
    },
    {
      body: {
        agent: {
          name: agent.name,
          type: "agent_reference",
        },
      },
    }
  );

  // 5) 出力テキスト表示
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