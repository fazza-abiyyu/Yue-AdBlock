import { describe, expect, test } from 'bun:test';
import type {
  HostReportCandidateDocument,
  HostReportDocument,
  HostReportInput,
  RateLimitBucket,
} from './host-reports.interface.js';
import {
  HostReportsRateLimitError,
  HostReportsService,
  classifyHostReportPage,
  isPublicIp,
  resolveClientIp,
} from './host-reports.service.js';
import type { HostReportsStore } from './host-reports.store.js';

export class FakeHostReportsStore implements HostReportsStore {
  reports = new Map<string, HostReportDocument>();
  candidates = new Map<string, HostReportCandidateDocument>();
  buckets = new Map<string, RateLimitBucket>();

  async ensureIndexes(): Promise<void> {}

  async consumeRateLimit(
    bucket: string,
    reportCount: number,
    expiresAt: Date,
  ): Promise<RateLimitBucket> {
    const cur = this.buckets.get(bucket) ?? { requests: 0, reports: 0, resetAt: expiresAt };
    cur.requests += 1;
    cur.reports += reportCount;
    cur.resetAt = expiresAt;
    this.buckets.set(bucket, cur);
    return { ...cur };
  }

  async insertReport(report: HostReportDocument): Promise<'accepted' | 'duplicate'> {
    if (this.reports.has(report._id)) return 'duplicate';
    this.reports.set(report._id, report);
    return 'accepted';
  }

  async upsertCandidateFromReport(report: HostReportDocument): Promise<void> {
    const existing = this.candidates.get(report.host);
    if (!existing) {
      this.candidates.set(report.host, {
        _id: report.host,
        reportCount: 1,
        signals: [...report.signals],
        firstReportedAt: report.receivedAt,
        lastReportedAt: report.receivedAt,
        lastPath: report.path,
        status: 'PENDING',
        updatedAt: report.receivedAt,
      });
      return;
    }
    existing.reportCount += 1;
    existing.signals = [...new Set([...existing.signals, ...report.signals])];
    existing.lastReportedAt = report.receivedAt;
    existing.lastPath = report.path;
    existing.updatedAt = report.receivedAt;
  }

  async hasCandidate(host: string): Promise<boolean> {
    return this.candidates.has(host);
  }

  async listPendingCandidates(limit: number): Promise<HostReportCandidateDocument[]> {
    return [...this.candidates.values()].filter((c) => c.status === 'PENDING').slice(0, limit);
  }

  async listVerifiedUnexported(limit: number): Promise<HostReportCandidateDocument[]> {
    return [...this.candidates.values()]
      .filter((c) => c.status === 'VERIFIED_JUDOL')
      .slice(0, limit);
  }

  async updateCandidate(
    host: string,
    status: HostReportCandidateDocument['status'],
    evidence: Record<string, unknown>,
  ): Promise<void> {
    const candidate = this.candidates.get(host);
    if (!candidate) return;
    candidate.status = status;
    candidate.evidence = evidence;
    candidate.updatedAt = new Date();
  }

  async markExported(hosts: string[]): Promise<number> {
    let count = 0;
    for (const host of hosts) {
      const candidate = this.candidates.get(host);
      if (candidate?.status === 'VERIFIED_JUDOL') {
        candidate.status = 'EXPORTED';
        candidate.exportedAt = new Date();
        count += 1;
      }
    }
    return count;
  }
}

const report = (overrides: Partial<HostReportInput> = {}): HostReportInput => ({
  reportId: '11111111-1111-4111-8111-111111111111',
  host: 'mirror88.xyz',
  path: '/home',
  signals: ['CTA_DEPOSIT', 'RTP_LIVE'],
  source: 'CONTENT_SCAN',
  judolScore: 85,
  editorialScore: 5,
  ...overrides,
});

describe('HostReportsService.ingest', () => {
  test('accepts a report, creates candidate, and treats resend as duplicate', async () => {
    const store = new FakeHostReportsStore();
    const service = new HostReportsService(store);

    const first = await service.ingest([report()], '203.0.113.10');
    expect(first.accepted).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(first.duplicates).toEqual([]);
    expect(store.candidates.get('mirror88.xyz')?.reportCount).toBe(1);

    const second = await service.ingest([report()], '203.0.113.10');
    expect(second.accepted).toEqual([]);
    expect(second.duplicates).toEqual(['11111111-1111-4111-8111-111111111111']);
    // Duplicate must not double-count the candidate.
    expect(store.candidates.get('mirror88.xyz')?.reportCount).toBe(1);
  });

  test('rate-limits by client IP', async () => {
    const store = new FakeHostReportsStore();
    const service = new HostReportsService(store, {
      maxRequestsPerHour: 1,
      maxReportsPerDay: 500,
      maxVerifyPerHour: 12,
    });

    await service.ingest([report()], '203.0.113.10');
    let thrown: unknown;
    try {
      await service.ingest(
        [report({ reportId: '22222222-2222-4222-8222-222222222222', host: 'lain88.xyz' })],
        '203.0.113.10',
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HostReportsRateLimitError);

    // A different IP still has its own budget.
    const other = await service.ingest(
      [report({ reportId: '33333333-3333-4333-8333-333333333333', host: 'beda88.xyz' })],
      '198.51.100.9',
    );
    expect(other.accepted).toHaveLength(1);
  });

  test('verifyPending marks hosts already in the host list as ALREADY_EXISTS without fetching', async () => {
    const store = new FakeHostReportsStore();
    const service = new HostReportsService(
      store,
      {},
      () => new Date(),
      () => new Set(['mirror88.xyz']),
    );
    await service.ingest([report()], '203.0.113.10');

    const summary = await service.verifyPending(5, '203.0.113.10');
    expect(summary.processed).toBe(1);
    expect(summary.alreadyExists).toBe(1);
    expect(summary.verified).toBe(0);
    const candidate = store.candidates.get('mirror88.xyz');
    expect(candidate?.status).toBe('ALREADY_EXISTS');
    expect(candidate?.evidence).toMatchObject({ reason: 'already_in_list' });
  });

  test('verifyPending with no candidates is a no-op summary', async () => {
    const service = new HostReportsService(new FakeHostReportsStore());
    const summary = await service.verifyPending(5, '203.0.113.10');
    expect(summary).toEqual({
      processed: 0,
      verified: 0,
      rejected: 0,
      alreadyExists: 0,
      inconclusive: 0,
      verifiedHosts: [],
    });
  });
});

describe('classifyHostReportPage', () => {
  test('verifies a gambling landing page', () => {
    const html = `<html><head><title>Slot88 Gacor</title></head><body>
      <h1>Situs Judi Slot88 Gacor Hari Ini</h1>
      <p>Deposit pulsa tanpa potongan, min depo 10rb. RTP live slot gacor, pola gacor maxwin scatter.</p>
      <a href="/daftar">Daftar Sekarang</a> <a href="/x">Link Alternatif</a>
      <p>Bonus new member 100%, garansi kekalahan, withdraw cepat wd cair.</p>
    </body></html>`;
    const result = classifyHostReportPage(html);
    expect(result.status).toBe('VERIFIED_JUDOL');
    expect(result.transactionalGroups).toBeGreaterThanOrEqual(3);
  });

  test('rejects (allows) a news article discussing risky hosts', () => {
    const paragraph =
      'Polisi membongkar jaringan judi online yang beroperasi dari sebuah gudang di kota ini. ' +
      'Para tersangka diduga meraup keuntungan besar dari praktik ilegal tersebut selama berbulan-bulan. ' +
      'Barang bukti berupa belasan unit komputer dan catatan transaksi disita dari lokasi penggerebekan. ';
    const html = `<html><head>
      <script type="application/ld+json">{"@type":"NewsArticle","headline":"Razia Judi Online"}</script>
      </head><body><article><h1>Razia Judi Online</h1>
      <p>Penulis: Redaksi — 12 Desember 2026</p><p>${paragraph.repeat(30)}</p>
      </article></body></html>`;
    const result = classifyHostReportPage(html);
    expect(result.editorial.strong).toBe(true);
    expect(result.status).toBe('REJECTED');
  });

  test('verifies a direct Chinese register page targeting Indonesia', () => {
    const html = `<html><body>
      <div>注册 登录</div>
      <input type="tel" placeholder="+62">
      <input type="text" placeholder="请输入密码">
      <div>IDR1000:1(印尼盾)</div>
      <p>币种影响游戏币种和支付方式，且不能修改哦！</p>
      <p>我已满18岁,已阅读并同意《用户协议》</p>
      <button>注册</button>
      <a href="/service">联系客服</a><a href="/trial">免费试玩</a>
    </body></html>`;
    const result = classifyHostReportPage(html);
    expect(result.directMemberGate).toBe(true);
    expect(result.gamblingContextSignals).toBeGreaterThanOrEqual(2);
    expect(result.status).toBe('VERIFIED_JUDOL');
  });

  test('ambiguous minimal page stays inconclusive', () => {
    const result = classifyHostReportPage('<html><body><h1>Selamat datang</h1></body></html>');
    expect(result.status).toBe('INCONCLUSIVE');
  });
});

describe('helpers', () => {
  test('isPublicIp rejects private/reserved ranges', () => {
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('203.0.113.10')).toBe(false);
    expect(isPublicIp('10.0.0.1')).toBe(false);
    expect(isPublicIp('192.168.1.1')).toBe(false);
    expect(isPublicIp('127.0.0.1')).toBe(false);
    expect(isPublicIp('169.254.169.254')).toBe(false);
    expect(isPublicIp('::1')).toBe(false);
    expect(isPublicIp('fe80::1')).toBe(false);
    expect(isPublicIp('2606:4700:4700::1111')).toBe(true);
  });

  test('resolveClientIp picks first forwarded hop', () => {
    expect(resolveClientIp({ 'x-forwarded-for': '203.0.113.10, 70.41.3.18' })).toBe('203.0.113.10');
    expect(resolveClientIp({ 'cf-connecting-ip': '198.51.100.9' })).toBe('198.51.100.9');
    expect(resolveClientIp({})).toBe('unknown');
  });
});
