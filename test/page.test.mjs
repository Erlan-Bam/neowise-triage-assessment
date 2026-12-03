import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const script = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];

function mountPage(replies) {
  const calls = [];
  const message = { value: "" };
  const result = { textContent: "" };
  let submit;
  const elements = {
    form: { addEventListener: (_, listener) => { submit = listener; } },
    "#message": message,
    "#result": result,
  };
  runInNewContext(script, {
    document: { querySelector: (selector) => elements[selector] },
    fetch: (url, options) => {
      calls.push({ url, options });
      const reply = replies.shift();
      return reply instanceof Error ? Promise.reject(reply) : reply;
    },
  });
  return {
    result,
    calls,
    send(text) {
      message.value = text;
      return submit({ preventDefault() {} });
    },
  };
}

function ready(topic, draft) {
  return Response.json({ status: "ready", topic, draft });
}

test("clears the previous draft while a request is pending and offers manual review when it fails", async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const page = mountPage([ready("delivery", "Старый черновик"), pending]);
  await page.send("Когда доставка?");
  assert.match(page.result.textContent, /Доставка/);
  assert.match(page.result.textContent, /Старый черновик/);

  const next = page.send("[error]");
  const textWhilePending = page.result.textContent;
  finish(Response.json({ status: "manual_review", topic: null, draft: null }));
  await next;
  assert.doesNotMatch(textWhilePending, /Старый черновик/);
  assert.match(page.result.textContent, /ручной разбор/i);
  assert.doesNotMatch(page.result.textContent, /Старый черновик/);
});

test("clears the previous draft and does not send a whitespace-only request", async () => {
  const page = mountPage([ready("delivery", "Старый черновик")]);
  await page.send("Доставка");
  await page.send(" \n ");
  assert.equal(page.calls.length, 1);
  assert.match(page.result.textContent, /введите текст/i);
  assert.doesNotMatch(page.result.textContent, /Старый черновик/);
});

test("ignores the older request when its result arrives after the newer draft", async () => {
  let finishOld;
  const oldReply = new Promise((resolve) => { finishOld = resolve; });
  const page = mountPage([oldReply, ready("pricing", "Свежий черновик")]);
  const oldRequest = page.send("Первая заявка");
  await page.send("Вторая заявка");

  finishOld(ready("other", "Устаревший черновик"));
  await oldRequest;
  assert.match(page.result.textContent, /Свежий черновик/);
  assert.doesNotMatch(page.result.textContent, /Устаревший черновик/);
});

test("offers manual review when the network request fails", async () => {
  const page = mountPage([
    ready("delivery", "Старый черновик"),
    new TypeError("Failed to fetch"),
  ]);
  await page.send("Доставка");
  await page.send("Другая заявка");
  assert.match(page.result.textContent, /ручной разбор/i);
  assert.doesNotMatch(page.result.textContent, /Старый черновик/);
});
