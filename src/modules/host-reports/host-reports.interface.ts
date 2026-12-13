export const HOST_REPORT_SOURCES = ['CONTENT_SCAN', 'HOST_KEYWORD', 'SEARCH_QUERY'] as const;
export type HostReportSource = (typeof HOST_REPORT_SOURCES)[number];

export const HOST_REPORT_SIGNALS = [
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
export type HostReportSignal = (typeof HOST_REPORT_SIGNALS)[number];

export type HostReportCandidateStatus =
  'PENDING' | 'VERIFIED_JUDOL' | 'REJECTED' | 'ALREADY_EXISTS' | 'INCONCLUSIVE' | 'EXPORTED';

export interface HostReportInput {
  reportId: string;
  host: string;
  path: string;
  signals: HostReportSignal[];
  source: HostReportSource;
  judolScore?: number;
  editorialScore?: number;
  detectedAt?: string;
  appVersion?: string;
  ruleHash?: string;
}

export interface HostReportDocument {
  _id: string;
  host: string;
  path: string;
  signals: HostReportSignal[];
  source: HostReportSource;
  judolScore?: number;
  editorialScore?: number;
  detectedAt?: Date;
  appVersion?: string;
  ruleHash?: string;
  receivedAt: Date;
}

export interface HostReportCandidateDocument {
  _id: string;
  reportCount: number;
  signals: string[];
  firstReportedAt: Date;
  lastReportedAt: Date;
  lastPath: string;
  status: HostReportCandidateStatus;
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

export interface HostReportIngestResult {
  accepted: string[];
  duplicates: string[];
}

export interface HostReportVerifySummary {
  processed: number;
  verified: number;
  rejected: number;
  alreadyExists: number;
  inconclusive: number;
  verifiedHosts: string[];
}
