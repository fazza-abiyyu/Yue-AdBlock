import { z } from 'zod';
import { config } from '../../infrastructure/config/index.js';
import { isValidHostname } from '../../lib/rulesync/engine.js';
import type { RouteConfig } from '../../lib/endpoint/index.js';
import { JUDOL_REPORT_SOURCES, JUDOL_SIGNALS } from '../../modules/judol/judol.interface.js';

const hostnameSchema = z
  .string()
  .trim()
  .transform((v) =>
    v
      .toLowerCase()
      .replace(/\.$/, '')
      .replace(/^www\./, ''),
  )
  .refine((v) => isValidHostname(v), { message: 'invalid hostname' });

const reportSchema = z
  .object({
    reportId: z.string().uuid(),
    host: hostnameSchema,
    path: z
      .string()
      .max(512)
      .regex(/^\/(?!\/)[^\s?#]*$/, 'path must be an absolute path without query/fragment')
      .default('/'),
    signals: z.array(z.enum(JUDOL_SIGNALS)).max(20).default([]),
    source: z.enum(JUDOL_REPORT_SOURCES).default('CONTENT_SCAN'),
    judolScore: z.number().int().min(0).max(100).optional(),
    editorialScore: z.number().int().min(0).max(100).optional(),
    detectedAt: z.string().datetime().optional(),
    appVersion: z.string().max(32).optional(),
    ruleHash: z.string().max(128).optional(),
  })
  .strict();

export const judolRoutes: RouteConfig[] = [
  {
    method: 'POST',
    path: '/adblock/judol-reports',
    handler: 'submitReports',
    tags: ['AdBlock'],
    schema: {
      body: z
        .object({ reports: z.array(reportSchema).min(1).max(config.judol.maxBatchReports) })
        .strict(),
    },
    responses: [
      { status: 202, description: 'Reports accepted (or duplicates acknowledged)' },
      { status: 429, description: 'Rate limited' },
      { status: 503, description: 'Report store unavailable' },
    ],
  },
  {
    method: 'POST',
    path: '/adblock/judol-reports/verify',
    handler: 'verifyReports',
    tags: ['AdBlock'],
    schema: {
      body: z
        .object({ limit: z.number().int().min(1).max(10).optional() })
        .strict()
        .optional(),
    },
    responses: [
      { status: 200, description: 'Verification summary' },
      { status: 401, description: 'Invalid sync key' },
      { status: 429, description: 'Rate limited' },
    ],
  },
  {
    method: 'GET',
    path: '/adblock/judol-reports/export',
    handler: 'listExport',
    tags: ['AdBlock'],
    responses: [
      { status: 200, description: 'Verified hosts not yet exported' },
      { status: 401, description: 'Invalid sync key' },
    ],
  },
  {
    method: 'POST',
    path: '/adblock/judol-reports/export/ack',
    handler: 'ackExport',
    tags: ['AdBlock'],
    schema: {
      body: z.object({ hosts: z.array(hostnameSchema).max(5000) }).strict(),
    },
    responses: [
      { status: 200, description: 'Hosts marked exported' },
      { status: 401, description: 'Invalid sync key' },
    ],
  },
];
