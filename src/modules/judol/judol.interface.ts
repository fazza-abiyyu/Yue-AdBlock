export const JUDOL_REPORT_SOURCES = ['CONTENT_SCAN', 'HOST_KEYWORD', 'SEARCH_QUERY'] as const;
export type JudolReportSource = (typeof JUDOL_REPORT_SOURCES)[number];

export const JUDOL_SIGNALS = [
  'CTA_DEPOSIT',
  'CTA_WITHDRAW',
  'CTA_DAFTAR',
  'LOGIN_MEMBER',
  'RTP_LIVE',
  'LINK_ALTERNATIF',
  'BONUS_PROMO',
  'TRANSACTIONAL_PHRASES',
  'KEYWORD_STUFFING',
  'OUTBOUND_JUDOL_LINKS',
  'HOST_KEYWORD',
  'SEARCH_QUERY',
  'FLOATING_CS',
  'PROVIDER_PROMO',
  'MIN_DEPO',
] as const;
export type JudolSignal = (typeof JUDOL_SIGNALS)[number];

export type JudolCandidateStatus =
  'PENDING' | 'VERIFIED_JUDOL' | 'REJECTED' | 'ALREADY_EXISTS' | 'INCONCLUSIVE' | 'EXPORTED';

export interface JudolReportInput {
  reportId: string;
  host: string;
  path: string;
  signals: JudolSignal[];
  source: JudolReportSource;
  judolScore?: number;
  editorialScore?: number;
  detectedAt?: string;
  appVersion?: string;
  ruleHash?: string;
}

export interface JudolReportDocument {
  _id: string;
  host: string;
  path: string;
  signals: JudolSignal[];
  source: JudolReportSource;
  judolScore?: number;
  editorialScore?: number;
  detectedAt?: Date;
  appVersion?: string;
  ruleHash?: string;
  receivedAt: Date;
}

export interface JudolCandidateDocument {
  _id: string;
  reportCount: number;
  signals: string[];
  firstReportedAt: Date;
  lastReportedAt: Date;
  lastPath: string;
  status: JudolCandidateStatus;
  evidence?: Record<string, unknown>;
  verifiedAt?: Date;
  exportedAt?: Date;
  updatedAt: Date;
}

export interface RateLimitBucket {
  requests: number;
  reports: number;
  resetAt: Date;
}

export interface JudolIngestResult {
  accepted: string[];
  duplicates: string[];
}

export interface JudolVerifySummary {
  processed: number;
  verified: number;
  rejected: number;
  alreadyExists: number;
  inconclusive: number;
  verifiedHosts: string[];
}
