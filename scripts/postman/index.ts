import type { CustomScenario } from '../generate-postman.js';

export const healthScenarios: Record<string, CustomScenario[]> = {};

export const adblockScenarios: Record<string, CustomScenario[]> = {
  'GET /adblock/rules/:ruleName': [
    {
      name: 'GET /adblock/rules/ad_domains.txt — success',
      params: { ruleName: 'ad_domains.txt' },
      expect: { status: 200 },
      tests: [
        'pm.expect(pm.response.headers.get("content-type")).to.include("text/plain")',
        'pm.expect(pm.response.text()).to.have.length.above(0)',
      ],
    },
    {
      name: 'GET /adblock/rules/nonexistent.txt — 404',
      params: { ruleName: 'nonexistent.txt' },
      expect: { status: 404 },
    },
  ],
  // Requires SYNC_SECRET on the server (CI sets it to the collection's
  // `syncKey` variable value, `test-sync-secret`).
  'GET /adblock/sync': [
    {
      name: 'GET /adblock/sync — success',
      headers: { 'x-sync-key': '{{syncKey}}' },
      expect: { status: 200 },
    },
    {
      name: 'GET /adblock/sync — 401 invalid sync key',
      headers: { 'x-sync-key': 'wrong-sync-key' },
      expect: { status: 401 },
    },
  ],
};

/**
 * Host report endpoints. These run against a throwaway MongoDB with
 * SYNC_SECRET=test-sync-secret and tight rate limits
 * (HOST_REPORT_RATE_LIMIT_MAX_REQUESTS_PER_HOUR=1, HOST_REPORT_VERIFY_MAX_PER_HOUR=1 —
 * see the Newman Integration job in .github/workflows/ci.yml), so the
 * scenario ORDER matters: the success scenario consumes the single allowed
 * request and the rate-limit scenario right after it expects 429. The 401
 * scenarios send an invalid key; auth is checked before rate limiting, so
 * they do not consume the budget.
 */
export const hostReportScenarios: Record<string, CustomScenario[]> = {
  'POST /adblock/host-reports': [
    {
      name: 'POST /adblock/host-reports — 202 accepted',
      body: {
        reports: [
          {
            reportId: '11111111-1111-4111-8111-111111111111',
            host: 'mirror88.xyz',
            path: '/home',
            signals: ['CTA_DEPOSIT', 'RTP_LIVE'],
            source: 'CONTENT_SCAN',
            judolScore: 85,
            editorialScore: 5,
          },
        ],
      },
      expect: { status: 202 },
    },
    {
      name: 'POST /adblock/host-reports — 429 rate limited (limit=1/hr in CI)',
      body: {
        reports: [
          {
            reportId: '22222222-2222-4222-8222-222222222222',
            host: 'lain88.xyz',
            path: '/home',
            signals: ['CTA_DEPOSIT'],
            source: 'CONTENT_SCAN',
          },
        ],
      },
      expect: { status: 429 },
      tests: ['pm.expect(pm.response.headers.get("Retry-After")).to.not.be.null'],
    },
  ],
  'POST /adblock/host-reports/verify': [
    {
      name: 'POST /adblock/host-reports/verify — 200 summary',
      headers: { 'x-sync-key': '{{syncKey}}' },
      body: { limit: 5 },
      expect: { status: 200 },
    },
    {
      name: 'POST /adblock/host-reports/verify — 401 invalid sync key',
      headers: { 'x-sync-key': 'wrong-sync-key' },
      body: { limit: 5 },
      expect: { status: 401 },
    },
    {
      name: 'POST /adblock/host-reports/verify — 429 rate limited (limit=1/hr in CI)',
      headers: { 'x-sync-key': '{{syncKey}}' },
      body: { limit: 5 },
      expect: { status: 429 },
      tests: ['pm.expect(pm.response.headers.get("Retry-After")).to.not.be.null'],
    },
  ],
  'GET /adblock/host-reports/export': [
    {
      name: 'GET /adblock/host-reports/export — 200',
      headers: { 'x-sync-key': '{{syncKey}}' },
      expect: { status: 200 },
    },
    {
      name: 'GET /adblock/host-reports/export — 401 invalid sync key',
      headers: { 'x-sync-key': 'wrong-sync-key' },
      expect: { status: 401 },
    },
  ],
  'POST /adblock/host-reports/export/ack': [
    {
      name: 'POST /adblock/host-reports/export/ack — 200',
      headers: { 'x-sync-key': '{{syncKey}}' },
      body: { hosts: ['mirror88.xyz'] },
      expect: { status: 200 },
    },
    {
      name: 'POST /adblock/host-reports/export/ack — 401 invalid sync key',
      headers: { 'x-sync-key': 'wrong-sync-key' },
      body: { hosts: ['mirror88.xyz'] },
      expect: { status: 401 },
    },
  ],
};

export const metadataScenarios: Record<string, CustomScenario[]> = {};
