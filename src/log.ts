export type LogLevel = "info" | "warn" | "error";
export type Log = (
  level: LogLevel,
  msg: string,
  ctx?: Record<string, unknown>,
) => void;

/** One JSON line per event. Callers must not pass secrets in ctx. */
export const log: Log = (level, msg, ctx = {}) => {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    msg,
    ...ctx,
  });
  if (level === "info") process.stdout.write(`${line}\n`);
  else process.stderr.write(`${line}\n`);
};
