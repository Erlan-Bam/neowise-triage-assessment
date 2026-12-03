import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

let server;
let baseUrl;

before(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));

  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: String(port) },
    stdio: "inherit",
  });

  const deadline = performance.now() + 3_000;
  while (performance.now() < deadline) {
    if (server.exitCode !== null) throw new Error("The triage server exited during startup.");
    try {
      const response = await fetch(baseUrl, { signal: AbortSignal.timeout(150) });
      await response.text();
      if (response.ok) return;
    } catch {
      // The child may not have reached listen() yet.
    }
    await delay(20);
  }
  throw new Error("The triage server did not become ready.");
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, "exit");
    server.kill();
    await exit;
  }
});

async function triage(body) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(2_000),
  });
  return { status: response.status, body: await response.json() };
}

for (const [name, body] of [
  ["malformed JSON", "{"],
  ["missing text", "{}"],
  ["non-string text", '{"text":42}'],
  ["null body", "null"],
  ["empty text", '{"text":""}'],
  ["whitespace-only text", '{"text":"  \\n  "}'],
]) {
  test(`rejects ${name} as invalid_input`, async () => {
    assert.deepEqual(await triage(body), {
      status: 400,
      body: { status: "invalid_input" },
    });
  });
}

for (const [text, topic] of [
  ["Когда будет доставка?", "delivery"],
  ["Какая цена заказа?", "pricing"],
  ["Хочу изменить заявку", "other"],
]) {
  test(`returns a ready draft for ${topic}`, async () => {
    assert.deepEqual(await triage(JSON.stringify({ text })), {
      status: 200,
      body: {
        status: "ready",
        topic,
        draft: "Спасибо за обращение. Уточним детали заявки.",
      },
    });
  });
}

const manualReview = {
  status: 200,
  body: { status: "manual_review", topic: null, draft: null },
};

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`returns manual review for ${marker}`, async () => {
    assert.deepEqual(await triage(JSON.stringify({ text: marker })), manualReview);
  });
}

test("sends a timed-out model call to manual review before the mock can finish", async () => {
  const start = performance.now();
  const result = await triage(JSON.stringify({ text: "[timeout]" }));
  const elapsed = performance.now() - start;
  assert.deepEqual(result, manualReview);
  // Allow for HTTP and scheduler overhead while catching a wait for the 1,200 ms mock.
  assert.ok(elapsed < 900, `Manual review took ${Math.round(elapsed)} ms`);
});
