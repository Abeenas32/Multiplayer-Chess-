import pino, { type Level, type Logger } from "pino";

export interface LoggerConfig {
  level?: Level;
  name?: string;
}

export function createLogger(config: LoggerConfig = {}): Logger {
  return pino({
    level: config.level ?? "info",
    name: config.name ?? "chess",
    base: { service: "chess-backend" },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
