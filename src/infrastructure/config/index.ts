import { readFileSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';

let packageName = 'yue-adblock';
try {
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8'));
  packageName = pkg.name ?? 'yue-adblock';
} catch {
  // fallback
}

const publicDir = resolve(process.cwd(), 'public', 'adblock');

const envSchema = z.object({
  APP_NAME: z.string().default(packageName),
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  CORS_ORIGINS: z.string().default('*'),
  SYNC_SECRET: z.string().optional(),
  // MongoDB for host reports. MONGO_URL is the canonical name used by this
  // deployment; MONGODB_URI is accepted as an alias for self-hosters.
  MONGO_URL: z.string().optional(),
  MONGODB_URI: z.string().optional(),
  // Optional database name override. When unset, the database is taken from
  // the MONGO_URL path, falling back to `yue-adblock`.
  MONGO_DB_NAME: z.string().optional(),
  // Pepper for HMAC-hashing client IPs in rate-limit keys. Falls back to
  // SYNC_SECRET, then to MONGO_URL, so raw IPs are never stored in reports.
  RATE_LIMIT_SECRET: z.string().optional(),
  HOST_REPORT_MAX_BATCH: z.coerce.number().int().positive().optional(),
  HOST_REPORT_RATE_LIMIT_MAX_REQUESTS_PER_HOUR: z.coerce.number().int().positive().optional(),
  HOST_REPORT_RATE_LIMIT_MAX_REPORTS_PER_DAY: z.coerce.number().int().positive().optional(),
  HOST_REPORT_VERIFY_MAX_PER_HOUR: z.coerce.number().int().positive().optional(),
  // Legacy JUDOL_* env names, still accepted as fallbacks during the rename.
  JUDOL_REPORT_MAX_BATCH: z.coerce.number().int().positive().optional(),
  JUDOL_RATE_LIMIT_MAX_REQUESTS_PER_HOUR: z.coerce.number().int().positive().optional(),
  JUDOL_RATE_LIMIT_MAX_REPORTS_PER_DAY: z.coerce.number().int().positive().optional(),
  JUDOL_VERIFY_MAX_PER_HOUR: z.coerce.number().int().positive().optional(),
});

export type Env = z.infer<typeof envSchema>;
const parsed = envSchema.parse(process.env);

export const config = {
  env: parsed,
  appName: parsed.APP_NAME,
  port: parsed.PORT,
  nodeEnv: parsed.NODE_ENV,
  corsOrigins: parsed.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  syncSecret: parsed.SYNC_SECRET,
  mongoUrl: parsed.MONGO_URL ?? parsed.MONGODB_URI,
  mongoDbName: parsed.MONGO_DB_NAME,
  rateLimitSecret:
    parsed.RATE_LIMIT_SECRET ?? parsed.SYNC_SECRET ?? parsed.MONGO_URL ?? parsed.MONGODB_URI,
  hostReports: {
    maxBatchReports: parsed.HOST_REPORT_MAX_BATCH ?? parsed.JUDOL_REPORT_MAX_BATCH ?? 20,
    maxRequestsPerHour:
      parsed.HOST_REPORT_RATE_LIMIT_MAX_REQUESTS_PER_HOUR ??
      parsed.JUDOL_RATE_LIMIT_MAX_REQUESTS_PER_HOUR ??
      60,
    maxReportsPerDay:
      parsed.HOST_REPORT_RATE_LIMIT_MAX_REPORTS_PER_DAY ??
      parsed.JUDOL_RATE_LIMIT_MAX_REPORTS_PER_DAY ??
      500,
    maxVerifyPerHour:
      parsed.HOST_REPORT_VERIFY_MAX_PER_HOUR ?? parsed.JUDOL_VERIFY_MAX_PER_HOUR ?? 12,
  },
  publicDir,
};
