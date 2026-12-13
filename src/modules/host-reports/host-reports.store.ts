import type { Collection } from 'mongodb';
import { getMongoDb } from '../../infrastructure/mongo/index.js';
import type {
  HostReportCandidateDocument,
  HostReportCandidateStatus,
  HostReportDocument,
  RateLimitBucket,
} from './host-reports.interface.js';

export const HOST_REPORT_COLLECTIONS = {
  reports: 'judol_reports',
  candidates: 'judol_candidates',
  rateLimits: 'rate_limits',
} as const;

/**
 * Persistence boundary for host reports. The service depends on this
 * interface so unit tests can inject an in-memory fake instead of a real
 * MongoDB ([MongoHostReportsStore]).
 */
export interface HostReportsStore {
  ensureIndexes(): Promise<void>;
  consumeRateLimit(bucket: string, reportCount: number, expiresAt: Date): Promise<RateLimitBucket>;
  insertReport(report: HostReportDocument): Promise<'accepted' | 'duplicate'>;
  upsertCandidateFromReport(report: HostReportDocument): Promise<void>;
  hasCandidate(host: string): Promise<boolean>;
  listPendingCandidates(limit: number): Promise<HostReportCandidateDocument[]>;
  listVerifiedUnexported(limit: number): Promise<HostReportCandidateDocument[]>;
  updateCandidate(
    host: string,
    status: HostReportCandidateStatus,
    evidence: Record<string, unknown>,
  ): Promise<void>;
  markExported(hosts: string[]): Promise<number>;
}

interface RateLimitDocument {
  _id: string;
  requests: number;
  reports: number;
  expiresAt: Date;
  createdAt: Date;
}

export class MongoHostReportsStore implements HostReportsStore {
  private indexesPromise: Promise<void> | null = null;

  private async reports(): Promise<Collection<HostReportDocument>> {
    const db = await getMongoDb();
    return db.collection<HostReportDocument>(HOST_REPORT_COLLECTIONS.reports);
  }

  private async candidates(): Promise<Collection<HostReportCandidateDocument>> {
    const db = await getMongoDb();
    return db.collection<HostReportCandidateDocument>(HOST_REPORT_COLLECTIONS.candidates);
  }

  private async rateLimits(): Promise<Collection<RateLimitDocument>> {
    const db = await getMongoDb();
    return db.collection<RateLimitDocument>(HOST_REPORT_COLLECTIONS.rateLimits);
  }

  async ensureIndexes(): Promise<void> {
    if (!this.indexesPromise) {
      this.indexesPromise = this.createIndexes().catch((err) => {
        this.indexesPromise = null;
        throw err;
      });
    }
    return this.indexesPromise;
  }

  private async createIndexes(): Promise<void> {
    const [reports, candidates, rateLimits] = await Promise.all([
      this.reports(),
      this.candidates(),
      this.rateLimits(),
    ]);
    await reports.createIndex({ host: 1, receivedAt: -1 });
    await candidates.createIndex({ status: 1, lastReportedAt: 1 });
    await candidates.createIndex({ status: 1, exportedAt: 1 });
    await rateLimits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }

  async consumeRateLimit(
    bucket: string,
    reportCount: number,
    expiresAt: Date,
  ): Promise<RateLimitBucket> {
    await this.ensureIndexes();
    const col = await this.rateLimits();
    const doc = await col.findOneAndUpdate(
      { _id: bucket },
      {
        $inc: { requests: 1, reports: reportCount },
        $setOnInsert: { expiresAt, createdAt: new Date() },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!doc) throw new Error('rate limit counter unavailable');
    return { requests: doc.requests, reports: doc.reports, resetAt: doc.expiresAt };
  }

  async insertReport(report: HostReportDocument): Promise<'accepted' | 'duplicate'> {
    await this.ensureIndexes();
    try {
      await (await this.reports()).insertOne(report);
      return 'accepted';
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) return 'duplicate';
      throw err;
    }
  }

  async upsertCandidateFromReport(report: HostReportDocument): Promise<void> {
    await this.ensureIndexes();
    await (
      await this.candidates()
    ).updateOne(
      { _id: report.host },
      {
        $inc: { reportCount: 1 },
        $min: { firstReportedAt: report.receivedAt },
        $max: { lastReportedAt: report.receivedAt },
        $addToSet: { signals: { $each: report.signals } },
        $set: { lastPath: report.path, updatedAt: report.receivedAt },
        $setOnInsert: { status: 'PENDING' },
      },
      { upsert: true },
    );
  }

  async hasCandidate(host: string): Promise<boolean> {
    const doc = await (await this.candidates()).findOne({ _id: host }, { projection: { _id: 1 } });
    return doc !== null;
  }

  async listPendingCandidates(limit: number): Promise<HostReportCandidateDocument[]> {
    await this.ensureIndexes();
    return (await this.candidates())
      .find({ status: 'PENDING' })
      .sort({ lastReportedAt: 1 })
      .limit(limit)
      .toArray();
  }

  async listVerifiedUnexported(limit: number): Promise<HostReportCandidateDocument[]> {
    await this.ensureIndexes();
    return (await this.candidates())
      .find({ status: 'VERIFIED_JUDOL' })
      .sort({ lastReportedAt: 1 })
      .limit(limit)
      .toArray();
  }

  async updateCandidate(
    host: string,
    status: HostReportCandidateStatus,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    await this.ensureIndexes();
    const now = new Date();
    const set: Record<string, unknown> = { status, evidence, updatedAt: now };
    if (status === 'VERIFIED_JUDOL') set.verifiedAt = now;
    await (await this.candidates()).updateOne({ _id: host }, { $set: set });
  }

  async markExported(hosts: string[]): Promise<number> {
    if (hosts.length === 0) return 0;
    await this.ensureIndexes();
    const now = new Date();
    const res = await (
      await this.candidates()
    ).updateMany(
      { _id: { $in: hosts }, status: 'VERIFIED_JUDOL' },
      { $set: { status: 'EXPORTED', exportedAt: now, updatedAt: now } },
    );
    return res.modifiedCount;
  }
}
