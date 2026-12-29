import { z } from "zod";

const envSchema = z.strictObject({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_PRIVATE_KEY: z.string().min(1),
  JWT_PUBLIC_KEY: z.string().min(1),
  ALLOWED_ORIGINS: z.string().optional(),
  INSTANCE_ID: z.string().optional(),
  // Set only if the proxy in front always overwrites this header; clients can fake it otherwise
  CLIENT_IP_HEADER: z.string().optional(),
  // Needed to read /metrics; without it the page is off in production
  METRICS_TOKEN: z.string().min(16).optional(),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validate a process environment. Unknown keys on `source` are ignored so a
 * full `process.env` object (which is not a strict record) can be passed in.
 * Missing optional keys receive schema defaults.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const candidate = {
    NODE_ENV: source.NODE_ENV,
    HOST: source.HOST,
    PORT: source.PORT,
    LOG_LEVEL: source.LOG_LEVEL,
    DATABASE_URL: source.DATABASE_URL,
    REDIS_URL: source.REDIS_URL,
    JWT_PRIVATE_KEY: source.JWT_PRIVATE_KEY,
    JWT_PUBLIC_KEY: source.JWT_PUBLIC_KEY,
    ALLOWED_ORIGINS: source.ALLOWED_ORIGINS,
    INSTANCE_ID: source.INSTANCE_ID,
    CLIENT_IP_HEADER: source.CLIENT_IP_HEADER,
    METRICS_TOKEN: source.METRICS_TOKEN,
  };

  const parsed = envSchema.safeParse(candidate);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment: ${details}`);
  }

  return parsed.data;
}
