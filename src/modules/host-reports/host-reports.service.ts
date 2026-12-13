import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../infrastructure/config/index.js';
import { ODataError } from '../../lib/exception/index.js';
import gamblingModerateKeywords from '../../../lists/gambling-moderate.json';
import gamblingStrictKeywords from '../../../lists/gambling-strict.json';
import type {
  HostReportCandidateDocument,
  HostReportCandidateStatus,
  HostReportIngestResult,
  HostReportDocument,
  HostReportInput,
  HostReportVerifySummary,
} from './host-reports.interface.js';
import { MongoHostReportsStore, type HostReportsStore } from './host-reports.store.js';

export interface HostReportRateLimits {
  maxRequestsPerHour: number;
  maxReportsPerDay: number;
  maxVerifyPerHour: number;
}

export class HostReportsRateLimitError extends ODataError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('RATE_LIMITED', 'Too many host report requests', 429);
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

class InconclusiveFetchError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

/** Real client IP, taking the first hop of trusted proxy headers. */
export function resolveClientIp(headers: Record<string, string | undefined>): string {
  const forwarded = headers['x-forwarded-for']?.split(',')[0]?.trim();
  return (
    headers['cf-connecting-ip']?.trim() || headers['x-real-ip']?.trim() || forwarded || 'unknown'
  );
}

export function hashClientIp(ip: string): string {
  const secret = config.rateLimitSecret ?? 'yue-adblock-rate-limit';
  return createHmac('sha256', secret).update(ip.trim().toLowerCase()).digest('hex').slice(0, 32);
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (config.mongoUrl) return raw.split(config.mongoUrl).join('<mongo-url>');
  return raw;
}

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
}

/**
 * Hosts already published in the curated host list (lists/verified-hosts.json,
 * which becomes host_domains.txt). Verifier candidates matching this set are
 * ALREADY_EXISTS and skip the fetch/classify step.
 */
export function loadCuratedHostReports(): Set<string> {
  try {
    const path = join(process.cwd(), 'lists', 'verified-hosts.json');
    if (!existsSync(path)) return new Set();
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((v): v is string => typeof v === 'string').map((v) => normalizeHost(v)),
    );
  } catch {
    return new Set();
  }
}

function retryAfterSeconds(resetAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
}

export class HostReportsService {
  private readonly limits: HostReportRateLimits;

  constructor(
    private readonly store: HostReportsStore = new MongoHostReportsStore(),
    limits: Partial<HostReportRateLimits> = {},
    private readonly now: () => Date = () => new Date(),
    private readonly knownHostReportsProvider: () => Set<string> = loadCuratedHostReports,
  ) {
    this.limits = {
      maxRequestsPerHour: limits.maxRequestsPerHour ?? config.hostReports.maxRequestsPerHour,
      maxReportsPerDay: limits.maxReportsPerDay ?? config.hostReports.maxReportsPerDay,
      maxVerifyPerHour: limits.maxVerifyPerHour ?? config.hostReports.maxVerifyPerHour,
    };
  }

  async ingest(reports: HostReportInput[], clientIp: string): Promise<HostReportIngestResult> {
    try {
      await this.store.ensureIndexes();
      await this.consumeReportLimits(clientIp, reports.length);

      const receivedAt = this.now();
      const accepted: string[] = [];
      const duplicates: string[] = [];

      for (const input of reports) {
        const host = normalizeHost(input.host);
        const doc: HostReportDocument = {
          _id: input.reportId,
          host,
          path: input.path && input.path.startsWith('/') ? input.path : '/',
          signals: [...new Set(input.signals)],
          source: input.source,
          ...(input.judolScore !== undefined ? { judolScore: input.judolScore } : {}),
          ...(input.editorialScore !== undefined ? { editorialScore: input.editorialScore } : {}),
          ...(input.detectedAt && !Number.isNaN(Date.parse(input.detectedAt))
            ? { detectedAt: new Date(input.detectedAt) }
            : {}),
          ...(input.appVersion ? { appVersion: input.appVersion } : {}),
          ...(input.ruleHash ? { ruleHash: input.ruleHash } : {}),
          receivedAt,
        };

        const result = await this.store.insertReport(doc);
        if (result === 'accepted') {
          accepted.push(doc._id);
          await this.store.upsertCandidateFromReport(doc);
        } else {
          duplicates.push(doc._id);
          // Recovery path: a previous attempt may have inserted the report
          // but failed before creating the candidate aggregate.
          if (!(await this.store.hasCandidate(host))) {
            await this.store.upsertCandidateFromReport(doc);
          }
        }
      }
      return { accepted, duplicates };
    } catch (err) {
      if (err instanceof HostReportsRateLimitError) throw err;
      console.error('[HostReports] ingest failed:', sanitizeErrorMessage(err));
      throw new ODataError('SERVICE_UNAVAILABLE', 'Host reports store unavailable', 503);
    }
  }

  async verifyPending(limit: number, clientIp: string): Promise<HostReportVerifySummary> {
    try {
      await this.store.ensureIndexes();
      await this.consumeVerifyLimit(clientIp);

      const bounded = Math.max(1, Math.min(10, Math.trunc(limit) || 5));
      const candidates = await this.store.listPendingCandidates(bounded);
      const summary: HostReportVerifySummary = {
        processed: 0,
        verified: 0,
        rejected: 0,
        alreadyExists: 0,
        inconclusive: 0,
        verifiedHosts: [],
      };
      const knownHosts = new Set([...this.knownHostReportsProvider()].map(normalizeHost));

      for (const candidate of candidates) {
        let outcome: { status: HostReportCandidateStatus; evidence: Record<string, unknown> };
        if (knownHosts.has(candidate._id)) {
          // Matching step: already published in host_domains — no fetch needed.
          outcome = {
            status: 'ALREADY_EXISTS',
            evidence: {
              reason: 'already_in_list',
              source: 'host_domains',
              checkedAt: this.now().toISOString(),
            },
          };
        } else {
          try {
            outcome = await this.checkCandidate(candidate);
          } catch (err) {
            const reason =
              err instanceof InconclusiveFetchError ? err.reason : 'verification_error';
            console.warn(
              `[HostReportsVerify] ${candidate._id} inconclusive (${reason}):`,
              sanitizeErrorMessage(err),
            );
            outcome = { status: 'INCONCLUSIVE', evidence: { reason } };
          }
        }
        await this.store.updateCandidate(candidate._id, outcome.status, outcome.evidence);
        summary.processed += 1;
        if (outcome.status === 'VERIFIED_JUDOL') {
          summary.verified += 1;
          summary.verifiedHosts.push(candidate._id);
        } else if (outcome.status === 'REJECTED') {
          summary.rejected += 1;
        } else if (outcome.status === 'ALREADY_EXISTS') {
          summary.alreadyExists += 1;
        } else {
          summary.inconclusive += 1;
        }
      }
      return summary;
    } catch (err) {
      if (err instanceof HostReportsRateLimitError) throw err;
      console.error('[HostReports] verify failed:', sanitizeErrorMessage(err));
      throw new ODataError('SERVICE_UNAVAILABLE', 'Host reports store unavailable', 503);
    }
  }

  async listVerifiedUnexported(limit = 1000): Promise<string[]> {
    try {
      const bounded = Math.max(1, Math.min(5000, Math.trunc(limit) || 1000));
      const docs = await this.store.listVerifiedUnexported(bounded);
      return docs.map((d) => d._id);
    } catch (err) {
      console.error('[HostReports] export list failed:', sanitizeErrorMessage(err));
      throw new ODataError('SERVICE_UNAVAILABLE', 'Host reports store unavailable', 503);
    }
  }

  async markExported(hosts: string[]): Promise<{ exported: number }> {
    try {
      const normalized = [...new Set(hosts.map(normalizeHost).filter(Boolean))];
      const exported = await this.store.markExported(normalized);
      return { exported };
    } catch (err) {
      console.error('[HostReports] export ack failed:', sanitizeErrorMessage(err));
      throw new ODataError('SERVICE_UNAVAILABLE', 'Host reports store unavailable', 503);
    }
  }

  private async consumeReportLimits(clientIp: string, reportCount: number): Promise<void> {
    const now = this.now();
    const hash = hashClientIp(clientIp);

    const hourStart = new Date(now);
    hourStart.setUTCMinutes(0, 0, 0);
    const hourExpires = new Date(hourStart.getTime() + 60 * 60 * 1000);
    const hour = await this.store.consumeRateLimit(
      `reports:hour:${hash}:${hourStart.toISOString()}`,
      reportCount,
      hourExpires,
    );
    if (hour.requests > this.limits.maxRequestsPerHour) {
      throw new HostReportsRateLimitError(retryAfterSeconds(hour.resetAt, now));
    }

    const dayStart = startOfUtcDay(now);
    const dayExpires = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    const day = await this.store.consumeRateLimit(
      `reports:day:${hash}:${dayStart.toISOString()}`,
      reportCount,
      dayExpires,
    );
    if (day.reports > this.limits.maxReportsPerDay) {
      throw new HostReportsRateLimitError(retryAfterSeconds(day.resetAt, now));
    }
  }

  private async consumeVerifyLimit(clientIp: string): Promise<void> {
    const now = this.now();
    const hash = hashClientIp(clientIp);
    const hourStart = new Date(now);
    hourStart.setUTCMinutes(0, 0, 0);
    const expires = new Date(hourStart.getTime() + 60 * 60 * 1000);
    const bucket = await this.store.consumeRateLimit(
      `verify:${hash}:${hourStart.toISOString()}`,
      0,
      expires,
    );
    if (bucket.requests > this.limits.maxVerifyPerHour) {
      throw new HostReportsRateLimitError(retryAfterSeconds(bucket.resetAt, now));
    }
  }

  private async checkCandidate(candidate: HostReportCandidateDocument): Promise<{
    status: HostReportCandidateStatus;
    evidence: Record<string, unknown>;
  }> {
    const { html } = await fetchCandidatePage(candidate);
    const classified = classifyHostReportPage(html);
    return {
      status: classified.status,
      evidence: {
        reason:
          classified.status === 'VERIFIED_JUDOL'
            ? 'server_classification'
            : classified.status === 'REJECTED'
              ? 'editorial_content'
              : 'insufficient_evidence',
        signals: classified.signals,
        transactionalGroups: classified.transactionalGroups,
        strictKeywordHits: classified.strictKeywordHits,
        moderateKeywordHits: classified.moderateKeywordHits,
        textLength: classified.textLength,
        editorial: classified.editorial,
        directMemberGate: classified.directMemberGate,
        gamblingContextSignals: classified.gamblingContextSignals,
        checkedAt: this.now().toISOString(),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Server-side classification (simplified, no JS execution of target page)
// ---------------------------------------------------------------------------

const TRANSACTIONAL_GROUPS: Record<string, RegExp[]> = {
  CTA_DEPOSIT: [
    /\bdeposit\b/,
    /\bmin(?:imum)?\s*depo/,
    /deposit\s*(pulsa|qris|dana|ovo|gopay|bank)/,
    /充值|存款|入金/,
    /ฝากเงิน|ငွေသွင်း|nạp\s*tiền/,
  ],
  CTA_WITHDRAW: [
    /\bwithdraw\b/,
    /\bwd\s*(cair|cepat|tanpa\s*ribet)/,
    /提款|取款|出金/,
    /ถอนเงิน|ငွေထုတ်|pengeluaran|rút\s*tiền/,
  ],
  RTP_LIVE: [/rtp\s*(live|slot|pola)/, /pola\s*(gacor|slot)/],
  LINK_ALTERNATIF: [
    /link\s*alternatif/,
    /link\s*daftar/,
    /备用网址|永久网址/,
    /เว็บตรง|ทางเข้า|link\s*vào/,
  ],
  BONUS_PROMO: [
    /bonus\s*(new\s*member|member\s*baru|100%)/,
    /garansi\s*kekalahan/,
    /红利|返水|免费试玩/,
    /โบนัส|โปรโมชั่น|ဘောနပ်စ်|khuyến\s*mãi|thưởng|bonus\s*alu-aluan|cashback/,
  ],
  CTA_DAFTAR: [
    /daftar\s*sekarang/,
    /\bdaftar\b[^\n]{0,60}\b(slot|judi|togel|casino)\b/,
    /注册/,
    /สมัครสมาชิก|စာရင်းသွင်း|အကောင့်ဖွင့်|đăng\s*ký|sign\s*up|daftar\s*masuk/,
  ],
};

export interface HostReportClassification {
  status: HostReportCandidateStatus;
  signals: string[];
  transactionalGroups: number;
  strictKeywordHits: number;
  moderateKeywordHits: number;
  textLength: number;
  editorial: {
    newsSchema: boolean;
    articleTag: boolean;
    bylineOrDate: boolean;
    strong: boolean;
  };
  directMemberGate: boolean;
  gamblingContextSignals: number;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyHostReportPage(html: string): HostReportClassification {
  const text = htmlToText(html);
  const lowerText = text.toLowerCase();
  const haystack = `${html.toLowerCase()} ${lowerText}`;

  const signals: string[] = [];
  let transactionalGroups = 0;
  for (const [signal, patterns] of Object.entries(TRANSACTIONAL_GROUPS)) {
    if (patterns.some((re) => re.test(lowerText))) {
      signals.push(signal);
      transactionalGroups += 1;
    }
  }

  const strict = gamblingStrictKeywords;
  const moderate = gamblingModerateKeywords;
  const strictKeywordHits = strict.filter((k) => haystack.includes(k.toLowerCase())).length;
  const moderateKeywordHits = moderate.filter((k) => lowerText.includes(k.toLowerCase())).length;

  const newsSchema = /"@type"\s*:\s*"(NewsArticle|Article)"/i.test(html);
  const articleTag = /<article[\s>]/i.test(html);
  const bylineOrDate =
    /(penulis|oleh|author|by)\b/i.test(html) &&
    /\b(20\d\d[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\s+(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)|\d{4})/i.test(
      text,
    );
  const strong =
    ((newsSchema || articleTag) && text.length >= 2500) || (text.length >= 8000 && bylineOrDate);

  // Direct member-gate pages (e.g. a Chinese register form with no landing
  // content): password form + register/login CTA + regional gambling context
  // in ID/TH/MY/CN/MM/VN/EN. Mirrors the client-side classifier.
  const hasPasswordInput =
    /type\s*=\s*["']password["']/i.test(html) ||
    /密码|kata\s*sandi|mật\s*khẩu|รหัสผ่าน|စကားဝှက်|password/i.test(html);
  const hasMemberCta =
    /注册|登录|daftar|sign\s*up|log\s*in|\blogin\b|สมัคร|เข้าสู่ระบบ|စာရင်းသွင်း|အကောင့်ဖွင့်|လော့ဂ်အင်|đăng\s*ký|đăng\s*nhập|daftar\s*masuk|log\s*masuk/i.test(
      haystack,
    );
  const gamblingContextPresent =
    /老虎机|赌场|娱乐城|百家乐|轮盘|投注|下注|竞猜|电子游艺|捕鱼|游戏币|สล็อต|คาสิโน|พนัน|เดิมพัน|แทงบอล|เว็บตรง|လောင်းကစား|စလော့|ကာစီနို|pertaruhan|perjudian|kasino|sòng\s*bạc|máy\s*đánh\s*bạc|cược|cá\s*độ|nhà\s*cái|hũ\s*vàng|casino|betting|sportsbook|jackpot|roulette|baccarat|poker|gambling/i.test(
      haystack,
    );
  let gamblingContextSignals = 0;
  if (gamblingContextPresent) gamblingContextSignals += 1;
  if (
    (haystack.includes('idr') && haystack.includes('+62')) ||
    haystack.includes('+66') ||
    haystack.includes('บาท') ||
    haystack.includes('+95') ||
    haystack.includes('ကျပ်') ||
    haystack.includes('+60') ||
    /\brm\s*\d/.test(haystack) ||
    haystack.includes('+84') ||
    haystack.includes('vnđ') ||
    haystack.includes('₫')
  ) {
    gamblingContextSignals += 1;
  }
  if (/18\s*岁|18\+|over\s*18|年满\s*18|อายุ\s*18|18\s*tuổi|trên\s*18|အသက်\s*၁၈/.test(haystack)) {
    gamblingContextSignals += 1;
  }
  if (
    /客服|customer\s*service|live\s*chat|telegram|whatsapp|บริการลูกค้า|แอดมิน|ဖောက်သည်ဝန်ဆောင်မှု|chăm\s*sóc\s*khách\s*hàng/.test(
      haystack,
    )
  ) {
    gamblingContextSignals += 1;
  }
  if (
    /免费试玩|free\s*trial|free\s*play|ทดลองเล่นฟรี|အခမဲ့စမ်းသပ်|percubaan\s*percuma|chơi\s*thử\s*miễn\s*phí|dùng\s*thử\s*miễn\s*phí/.test(
      haystack,
    )
  ) {
    gamblingContextSignals += 1;
  }
  const directMemberGate = hasPasswordInput && hasMemberCta;

  let status: HostReportCandidateStatus = 'INCONCLUSIVE';
  if (strong && transactionalGroups === 0) {
    status = 'REJECTED';
  } else if (
    (transactionalGroups >= 2 && (strictKeywordHits > 0 || moderateKeywordHits >= 2)) ||
    transactionalGroups >= 3 ||
    (directMemberGate &&
      gamblingContextSignals >= 2 &&
      (gamblingContextPresent || strictKeywordHits > 0 || moderateKeywordHits >= 2))
  ) {
    status = 'VERIFIED_JUDOL';
  }

  return {
    status,
    signals,
    transactionalGroups,
    strictKeywordHits,
    moderateKeywordHits,
    textLength: text.length,
    editorial: { newsSchema, articleTag, bylineOrDate, strong },
    directMemberGate,
    gamblingContextSignals,
  };
}

// ---------------------------------------------------------------------------
// SSRF-guarded fetch of candidate pages (verifier only)
// ---------------------------------------------------------------------------

const MAX_REDIRECTS = 5;
const MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

export function isPublicIp(address: string): boolean {
  const value = address.trim().toLowerCase();
  if (value.includes(':')) return isPublicIpv6(value);
  return isPublicIpv4(value);
}

function isPublicIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if ((a === 198 && b === 51) || (a === 203 && b === 0)) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIpv6(value: string): boolean {
  if (value === '::1' || value === '::') return false;
  if (value.startsWith('fe80:') || value.startsWith('ff')) return false;
  if (value.startsWith('2001:db8:') || value.startsWith('2001:db8::')) return false;
  const firstHextet = Number.parseInt(value.split(':')[0] || '0', 16);
  if (firstHextet >= 0xfc00 && firstHextet <= 0xfdff) return false;
  const mapped = value.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPublicIpv4(mapped[1]);
  return true;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.toLowerCase();
  if (/^[0-9.]+$/.test(host) || host.includes(':')) {
    if (!isPublicIp(host)) throw new InconclusiveFetchError('non_public_ip_literal');
    return;
  }
  let records: { address: string }[];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new InconclusiveFetchError('dns_lookup_failed');
  }
  if (records.length === 0) throw new InconclusiveFetchError('dns_no_records');
  if (records.some((r) => !isPublicIp(r.address))) {
    throw new InconclusiveFetchError('dns_resolves_to_non_public_ip');
  }
}

async function fetchCandidatePage(
  candidate: HostReportCandidateDocument,
): Promise<{ html: string; finalUrl: string }> {
  let url = new URL(candidate.lastPath || '/', `https://${candidate._id}`);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new InconclusiveFetchError('unsupported_protocol');
    }
    if (url.username || url.password) throw new InconclusiveFetchError('url_credentials');
    await assertPublicHost(url.hostname);

    let res: Response;
    try {
      res = await fetch(url, {
        redirect: 'manual',
        headers: {
          'user-agent': 'Yue-AdBlock-Verifier/1.0 (+https://github.com/fazza-abiyyu/Yue-AdBlock)',
          accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new InconclusiveFetchError('fetch_failed');
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new InconclusiveFetchError('redirect_without_location');
      if (hop === MAX_REDIRECTS) throw new InconclusiveFetchError('too_many_redirects');
      url = new URL(location, url);
      continue;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      throw new InconclusiveFetchError('non_html_response');
    }
    if (!res.body) throw new InconclusiveFetchError('empty_response');

    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new InconclusiveFetchError('response_too_large');
      }
      chunks.push(value);
    }
    const html = new TextDecoder('utf-8').decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    return { html, finalUrl: url.toString() };
  }
  throw new InconclusiveFetchError('too_many_redirects');
}
