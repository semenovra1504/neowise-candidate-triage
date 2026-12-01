import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const MODEL_TIMEOUT_MS = 300;
const TOPICS = new Set(["delivery", "pricing", "other"]);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function classifyWithTimeout(text) {
  const controller = new AbortController();
  const options = { signal: controller.signal };

  try {
    return await Promise.race([
      classify(text, options),
      delay(MODEL_TIMEOUT_MS, undefined, options).then(() => {
        throw new Error("Model deadline exceeded");
      }),
    ]);
  } finally {
    controller.abort();
  }
}

async function getTriageResult(text) {
  try {
    const { topic, draft } = JSON.parse(await classifyWithTimeout(text)) ?? {};
    if (TOPICS.has(topic) && typeof draft === "string" && draft.trim()) {
      return { status: "ready", topic, draft };
    }
  } catch {
    // Provider errors, timeouts and malformed JSON all require manual review.
  }

  return { status: "manual_review", topic: null, draft: null };
}

async function handleTriage(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);

  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json(response, 400, { status: "invalid_input" });
  }

  const text = input?.text;
  if (typeof text !== "string" || !text.trim()) {
    return json(response, 400, { status: "invalid_input" });
  }

  return json(response, 200, await getTriageResult(text));
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
});

const host = "127.0.0.1";
server.listen(Number(process.env.PORT || 3000), host, () => {
  console.log(`http://${host}:${server.address().port}`);
});
