import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";

const manualReview = { status: "manual_review", topic: null, draft: null };
let server;
let triageUrl;

before(async () => {
  server = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const output = createInterface({ input: server.stdout });
  const [address] = await once(output, "line", { signal: AbortSignal.timeout(5_000) });
  triageUrl = new URL("/api/triage", address);
});

after(() => {
  server?.kill();
});

async function expectTriage(body, httpStatus, expected) {
  const reply = await fetch(triageUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(reply.status, httpStatus, `HTTP status for ${JSON.stringify(body)}`);
  assert.deepEqual(await reply.json(), expected, `Response body for ${JSON.stringify(body)}`);
}

test("rejects malformed JSON and missing, blank or non-string text", async () => {
  const invalidBodies = [
    "",
    '{"text":',
    "null",
    "{}",
    '{"text":42}',
    '{"text":""}',
    '{"text":" \\t\\n"}',
  ];
  for (const body of invalidBodies) {
    await expectTriage(body, 400, { status: "invalid_input" });
  }
});

test("returns a draft and one of the three allowed topics", async () => {
  const examples = [
    ["Когда будет доставка?", "delivery"],
    ["Какая стоимость заказа?", "pricing"],
    ["Можно изменить заказ?", "other"],
  ];
  for (const [text, topic] of examples) {
    await expectTriage(JSON.stringify({ text }), 200, {
      status: "ready",
      topic,
      draft: "Спасибо за обращение. Уточним детали заявки.",
    });
  }
});

for (const text of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`requests manual review for ${text}`, async () => {
    await expectTriage(JSON.stringify({ text }), 200, manualReview);
  });
}

test("requests manual review before the slow model finishes", async () => {
  const started = performance.now();
  await expectTriage(JSON.stringify({ text: "[timeout]" }), 200, manualReview);
  const elapsed = performance.now() - started;
  // Allow for HTTP and scheduling overhead while staying below the mock's 1,200 ms delay.
  assert.ok(elapsed < 1_000, `HTTP response took ${elapsed.toFixed(0)} ms`);
});
