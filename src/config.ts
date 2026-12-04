import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export type LlmConfig =
  | {
      kind: "http";
      baseUrl: string;
      apiKey: string | null;
      model: string;
      maxChunkChars: number;
    }
  | { kind: "cli"; command: string[]; maxChunkChars: number };

export type Timing = {
  joinLeadMs: number;
  lobbyTimeoutMs: number;
  aloneTimeoutMs: number;
  maxDurationMs: number;
  pollIntervalMs: number;
};

export type Config = {
  botName: string;
  email: string;
  calendarIcsUrl: string | null;
  captionLanguage: string;
  dataDir: string;
  upload: { remote: string; folder: string };
  llm: LlmConfig;
  dashboard: { port: number; password: string };
  timing: Timing;
  video: { width: number; height: number; fps: number };
  timeZone: string;
};

const PRESETS = {
  openai: { baseUrl: "https://api.openai.com/v1", needsKey: true },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    needsKey: true,
  },
  claude: { baseUrl: "https://api.anthropic.com/v1", needsKey: true },
  groq: { baseUrl: "https://api.groq.com/openai/v1", needsKey: true },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", needsKey: true },
  ollama: { baseUrl: "http://host.docker.internal:11434/v1", needsKey: false },
  lmstudio: { baseUrl: "http://host.docker.internal:1234/v1", needsKey: false },
} as const;

const minutes = (fallback: number) => z.number().positive().default(fallback);

const fileSchema = z.object({
  name: z.string().min(1),
  botName: z.string().min(1).optional(),
  email: z.email(),
  captionLanguage: z.string().min(1).default("English"),
  dataDir: z.string().min(1).default("/data"),
  upload: z.object({
    remote: z.string().min(1),
    folder: z.string().min(1).default("Munshi"),
  }),
  llm: z.discriminatedUnion("provider", [
    z.object({
      provider: z.enum([
        "openai",
        "gemini",
        "claude",
        "groq",
        "openrouter",
        "ollama",
        "lmstudio",
      ]),
      model: z.string().min(1),
      maxChunkChars: z.number().int().positive().default(24000),
    }),
    z.object({
      provider: z.literal("custom"),
      baseUrl: z.url(),
      model: z.string().min(1),
      maxChunkChars: z.number().int().positive().default(24000),
    }),
    z.object({
      provider: z.literal("cli"),
      command: z.array(z.string().min(1)).min(1),
      maxChunkChars: z.number().int().positive().default(24000),
    }),
  ]),
  dashboard: z
    .object({ port: z.number().int().min(1).max(65535).default(8080) })
    .default({ port: 8080 }),
  timing: z
    .object({
      joinLeadMinutes: minutes(1),
      lobbyTimeoutMinutes: minutes(10),
      aloneTimeoutMinutes: minutes(2),
      maxDurationMinutes: minutes(180),
      pollIntervalMinutes: minutes(1),
    })
    .default({
      joinLeadMinutes: 1,
      lobbyTimeoutMinutes: 10,
      aloneTimeoutMinutes: 2,
      maxDurationMinutes: 180,
      pollIntervalMinutes: 1,
    }),
  video: z
    .object({
      // The container's virtual screen is 1920x1080; recordings are cropped from its top-left.
      width: z.number().int().positive().max(1920).multipleOf(2).default(1280),
      height: z.number().int().positive().max(1080).multipleOf(2).default(720),
      fps: z.number().int().positive().default(15),
    })
    .default({ width: 1280, height: 720, fps: 15 }),
});

// .env.example ships keys with empty values; Compose passes those as "", meaning unset.
const blankAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

const envSchema = z.object({
  DASHBOARD_PASSWORD: z.string().min(1, "DASHBOARD_PASSWORD must be set"),
  LLM_API_KEY: blankAsUnset(z.string()),
  CALENDAR_ICS_URL: blankAsUnset(z.url()),
  TZ: blankAsUnset(
    z
      .string()
      .refine(isTimeZone, "TZ must be an IANA time zone such as Asia/Kolkata"),
  ),
});

export class ConfigError extends Error {}

function parseOrThrow<T>(
  schema: z.ZodType<T>,
  input: unknown,
  where: string,
): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
  throw new ConfigError(`Invalid ${where}: ${issues}`);
}

function toLlmConfig(
  llm: z.infer<typeof fileSchema>["llm"],
  apiKey: string | undefined,
): LlmConfig {
  const { maxChunkChars } = llm;
  if (llm.provider === "cli") {
    return { kind: "cli", command: llm.command, maxChunkChars };
  }
  if (llm.provider === "custom") {
    return {
      kind: "http",
      baseUrl: llm.baseUrl,
      apiKey: apiKey ?? null,
      model: llm.model,
      maxChunkChars,
    };
  }
  const preset = PRESETS[llm.provider];
  if (preset.needsKey && !apiKey) {
    throw new ConfigError(
      `LLM_API_KEY must be set in .env for provider "${llm.provider}"`,
    );
  }
  return {
    kind: "http",
    baseUrl: preset.baseUrl,
    apiKey: apiKey ?? null,
    model: llm.model,
    maxChunkChars,
  };
}

export function parseConfig(
  yamlText: string,
  env: Record<string, string | undefined>,
): Config {
  const file = parseOrThrow(fileSchema, parseYaml(yamlText), "config.yaml");
  const secrets = parseOrThrow(envSchema, env, ".env");
  const minute = 60_000;
  return {
    botName: file.botName ?? `Munshi (notetaker for ${file.name})`,
    email: file.email,
    calendarIcsUrl: secrets.CALENDAR_ICS_URL ?? null,
    captionLanguage: file.captionLanguage,
    dataDir: file.dataDir,
    upload: file.upload,
    llm: toLlmConfig(file.llm, secrets.LLM_API_KEY),
    dashboard: {
      port: file.dashboard.port,
      password: secrets.DASHBOARD_PASSWORD,
    },
    timing: {
      joinLeadMs: file.timing.joinLeadMinutes * minute,
      lobbyTimeoutMs: file.timing.lobbyTimeoutMinutes * minute,
      aloneTimeoutMs: file.timing.aloneTimeoutMinutes * minute,
      maxDurationMs: file.timing.maxDurationMinutes * minute,
      pollIntervalMs: file.timing.pollIntervalMinutes * minute,
    },
    video: file.video,
    timeZone: secrets.TZ ?? "UTC",
  };
}

export function loadConfig(path: string): Config {
  return parseConfig(readFileSync(path, "utf8"), process.env);
}
