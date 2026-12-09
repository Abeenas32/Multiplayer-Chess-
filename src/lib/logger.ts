import pino, { type Level, type Logger } from "pino";

export interface LoggerConfig {
  level?: Level;
  name?: string;
}

/**
 * One root logger (and therefore one pino-pretty worker thread in dev) for the
 * whole process. Every createLogger() call returns a cheap child of it.
 */
let root: Logger | null = null;

function getRoot(): Logger {
  if (!root) {
    const isDev = process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test";
    root = pino({
      level: "trace", // children pick their own level
      name: "chess",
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
  return root;
}

const LEVELS = new Set(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

/** LOG_LEVEL from the environment overrides per-module defaults. */
function envLevel(): string | undefined {
  const level = process.env.LOG_LEVEL;
  return level && LEVELS.has(level) ? level : undefined;
}

export function createLogger(config: LoggerConfig = {}): Logger {
  const child = getRoot().child(config.name ? { name: config.name } : {});
  child.level = config.level ?? envLevel() ?? "info";
  return child;
}
