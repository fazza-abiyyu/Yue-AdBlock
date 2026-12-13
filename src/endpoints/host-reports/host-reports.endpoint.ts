import { z } from 'zod';
import { config } from '../../infrastructure/config/index.js';
import { isValidHostname } from '../../lib/rulesync/engine.js';
import type { RouteConfig } from '../../lib/endpoint/index.js';
import { HOST_REPORT_SOURCES, HOST_REPORT_SIGNALS } from '../../modules/host-reports/host-reports.interface.js';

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
    signals: z.array(z.enum(HOST_REPORT_SIGNALS)).max(20).default([]),
    source: z.enum(HOST_REPORT_SOURCES).default('CONTENT_SCAN'),
    judolScore: z.number().int().min(0).max(100).optional(),
    editorialScore: z.number().int().min(0).max(100).optional(),
    detectedAt: z.string().datetime().optional(),
    appVersion: z.string().max(32).optional(),
    ruleHash: z.string().max(128).optional(),
  })
  .strict();

const primaryRoutes: RouteConfig[] = [
  {
    method: 'POST',
    path: '/adblock/host-reports',
    handler: 'submitReports',
    tags: ['AdBlock'],
    schema: {
      body: z
        .object({ reports: z.array(reportSchema).min(1).max(config.hostReports.maxBatchReports) })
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
    path: '/adblock/host-reports/verify',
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
    path: '/adblock/host-reports/export',
    handler: 'listExport',
    tags: ['AdBlock'],
    responses: [
      { status: 200, description: 'Verified hosts not yet exported' },
      { status: 401, description: 'Invalid sync key' },
    ],
  },
  {
    method: 'POST',
    path: '/adblock/host-reports/export/ack',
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

// Legacy paths kept as aliases so app versions still calling the old
// endpoints keep working during the transition.
export const hostReportsRoutes: RouteConfig[] = [
  ...primaryRoutes,
  ...primaryRoutes.map((route) => ({
    ...route,
    path: route.path.replace('/adblock/host-reports', '/adblock/judol-reports'),
    hidden: true,
  })),
];
