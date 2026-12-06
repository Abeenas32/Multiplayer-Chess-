import pino, { type Level, type Logger } from "pino";

export interface LoggerConfig {
  level?: Level;
  name?: string;
}

export function createLogger(config: LoggerConfig = {}): Logger {
  const isDev = process.env.NODE_ENV !== "production";
  return pino({
    level: config.level ?? "info",
    name: config.name ?? "chess",
    base: { service: "chess-backend" },
    timestamp: pino.stdTimeFunctions.isoTime,
    transport: isDev
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
            ignore: "pid,hostname",
          },
        }
      : undefined,
  });
}
