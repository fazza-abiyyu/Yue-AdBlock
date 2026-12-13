import { describe, expect, test } from 'bun:test';
import { createApp } from '../../app.js';
import { FakeHostReportsStore } from './host-reports.service.spec.js';
import { HostReportsService } from './host-reports.service.js';

const validBody = {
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
};

function makeApp(limits?: ConstructorParameters<typeof HostReportsService>[1]) {
  const store = new FakeHostReportsStore();
  const service = new HostReportsService(store, limits);
  return { app: createApp({ hostReportsService: service }), store };
}

function postReports(body: unknown, ip = '203.0.113.10') {
  return new Request('http://localhost/adblock/host-reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

describe('Host Reports Endpoints (Integration)', () => {
  test('POST accepts a valid report batch with 202', async () => {
    const { app } = makeApp();
    const res = await app.handle(postReports(validBody));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.value.accepted).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(body.value.duplicates).toEqual([]);
  });

  test('POST resending the same reportId returns it as duplicate', async () => {
    const { app } = makeApp();
    await app.handle(postReports(validBody));
    const res = await app.handle(postReports(validBody));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.value.duplicates).toEqual(['11111111-1111-4111-8111-111111111111']);
  });

  test('POST rejects an IP-literal host with 400', async () => {
    const { app } = makeApp();
    const res = await app.handle(
      postReports({ reports: [{ ...validBody.reports[0], host: '127.0.0.1' }] }),
    );
    expect(res.status).toBe(400);
  });

  test('POST rate-limits subsequent batches from the same IP with 429 + Retry-After', async () => {
    const { app } = makeApp({
      maxRequestsPerHour: 1,
      maxReportsPerDay: 500,
      maxVerifyPerHour: 12,
    });
    const first = await app.handle(postReports(validBody));
    expect(first.status).toBe(202);

    const second = await app.handle(
      postReports(
        {
          reports: [
            {
              ...validBody.reports[0],
              reportId: '22222222-2222-4222-8222-222222222222',
              host: 'lain88.xyz',
            },
          ],
        },
        '203.0.113.10',
      ),
    );
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
