import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { chunkByChars, createCompleter, LlmError } from "../src/llm.ts";

type Captured = { path: string; auth: string | undefined; body: unknown };

async function withServer(
  status: number,
  reply: unknown,
  run: (baseUrl: string, captured: Captured[]) => Promise<void>,
): Promise<void> {
  const captured: Captured[] = [];
  const readBody = async (req: IncomingMessage) => {
    let text = "";
    for await (const chunk of req) text += String(chunk);
    return JSON.parse(text);
  };
  const server = createServer((req, res) => {
    void readBody(req).then((body) => {
      captured.push({
        path: req.url ?? "",
        auth: req.headers.authorization,
        body,
      });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("server not listening on TCP");
  const { port } = address;
  try {
    await run(`http://127.0.0.1:${port}/v1`, captured);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const ok = { choices: [{ message: { content: "ok" } }] };

test("http_posts_chat_completions", async () => {
  await withServer(200, ok, async (baseUrl, captured) => {
    const complete = createCompleter({
      kind: "http",
      baseUrl,
      apiKey: "k",
      model: "m",
      maxChunkChars: 100,
    });
    assert.equal(await complete("sys", "user text"), "ok");
    assert.equal(captured[0]?.path, "/v1/chat/completions");
    assert.equal(captured[0]?.auth, "Bearer k");
    assert.deepEqual(captured[0]?.body, {
      model: "m",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "user text" },
      ],
    });
  });
});

test("http_without_key_sends_no_auth_header", async () => {
  await withServer(200, ok, async (baseUrl, captured) => {
    const complete = createCompleter({
      kind: "http",
      baseUrl,
      apiKey: null,
      model: "m",
      maxChunkChars: 100,
    });
    await complete("s", "u");
    assert.equal(captured[0]?.auth, undefined);
  });
});

test("http_non_2xx_throws_llm_error_with_status", async () => {
  await withServer(429, { error: "slow down" }, async (baseUrl) => {
    const complete = createCompleter({
      kind: "http",
      baseUrl,
      apiKey: "k",
      model: "m",
      maxChunkChars: 100,
    });
    await assert.rejects(
      complete("s", "u"),
      (e) => e instanceof LlmError && /429/.test(e.message),
    );
  });
});

test("http_empty_reply_throws", async () => {
  await withServer(200, { choices: [] }, async (baseUrl) => {
    const complete = createCompleter({
      kind: "http",
      baseUrl,
      apiKey: "k",
      model: "m",
      maxChunkChars: 100,
    });
    await assert.rejects(complete("s", "u"), LlmError);
  });
});

test("cli_passes_prompt_on_stdin", async () => {
  const complete = createCompleter({
    kind: "cli",
    command: ["node", "-e", "process.stdin.pipe(process.stdout)"],
    maxChunkChars: 100,
  });
  const out = await complete("SYSTEM PART", "USER PART");
  assert.match(out, /SYSTEM PART/);
  assert.match(out, /USER PART/);
});

test("cli_nonzero_exit_throws", async () => {
  const complete = createCompleter({
    kind: "cli",
    command: ["node", "-e", "process.exit(3)"],
    maxChunkChars: 100,
  });
  await assert.rejects(
    complete("s", "u"),
    (e) => e instanceof LlmError && /3/.test(e.message),
  );
});

test("cli_missing_command_throws_llm_error", async () => {
  const complete = createCompleter({
    kind: "cli",
    command: ["munshi-no-such-binary"],
    maxChunkChars: 100,
  });
  await assert.rejects(complete("s", "u"), LlmError);
});

test("chunks_without_splitting_lines", () => {
  const line = "x".repeat(10);
  assert.deepEqual(chunkByChars([line, line, line, line, line], 25), [
    [line, line],
    [line, line],
    [line],
  ]);
});

test("over_long_line_is_its_own_chunk", () => {
  const long = "y".repeat(50);
  assert.deepEqual(chunkByChars(["a", long, "b"], 25), [["a"], [long], ["b"]]);
});
