import { spawn } from "node:child_process";
import { z } from "zod";
import type { LlmConfig } from "./config.ts";

export type Complete = (system: string, user: string) => Promise<string>;

export class LlmError extends Error {}

const TIMEOUT_MS = 300_000;

const chatResponse = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().min(1) }) }))
    .min(1),
});

function httpCompleter(cfg: Extract<LlmConfig, { kind: "http" }>): Complete {
  return async (system, user) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new LlmError(
        `LLM request to ${cfg.baseUrl} failed with HTTP ${response.status}: ${detail}`,
      );
    }
    const parsed = chatResponse.safeParse(await response.json());
    if (!parsed.success)
      throw new LlmError(`LLM at ${cfg.baseUrl} returned no message content`);
    const [choice] = parsed.data.choices;
    if (!choice)
      throw new LlmError(`LLM at ${cfg.baseUrl} returned no choices`);
    return choice.message.content;
  };
}

function cliCompleter(cfg: Extract<LlmConfig, { kind: "cli" }>): Complete {
  const [cmd, ...args] = cfg.command;
  if (!cmd) throw new LlmError("LLM CLI command is empty");
  return (system, user) =>
    new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
      // Own timer instead of spawn's `timeout`, which is never cleared when the command is missing.
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += String(chunk)));
      child.stderr.on("data", (chunk) => (stderr += String(chunk)));
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new LlmError(`Could not run "${cmd}": ${err.message}`));
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0 && stdout.trim() !== "") resolve(stdout);
        else
          reject(
            new LlmError(
              `"${cmd}" exited with ${signal ?? `code ${code}`}: ${stderr.slice(0, 500)}`,
            ),
          );
      });
      // A CLI that exits before reading stdin raises EPIPE here; the close handler reports it.
      child.stdin.on("error", () => {});
      child.stdin.end(`${system}\n\n${user}`);
    });
}

export function createCompleter(cfg: LlmConfig): Complete {
  return cfg.kind === "http" ? httpCompleter(cfg) : cliCompleter(cfg);
}

/** Groups lines into chunks of at most maxChars (newlines included); a single longer line is its own chunk. */
export function chunkByChars(lines: string[], maxChars: number): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of lines) {
    const added = line.length + (current.length > 0 ? 1 : 0);
    if (current.length > 0 && size + added > maxChars) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    size += line.length + (current.length > 0 ? 1 : 0);
    current.push(line);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
