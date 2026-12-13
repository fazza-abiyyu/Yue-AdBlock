/**
 * rulesync engine — shared filter-list pipeline.
 *
 * Used by both the CLI (scripts/sync-rules.ts, writes files to disk) and the
 * runtime sync endpoint (/adblock/sync, keeps results in memory).
 *
 * Reads scripts/sources.json for upstream URLs + compile kinds, merges curated
 * lists from lists/*.json, and returns a Map<filename, content>.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface OutputSpec {
  file: string;
  metadataKey: string | null;
  kind: 'abp-hosts' | 'plain-domains' | 'lines';
  description?: string;
  upstreams: string[];
  customList: string | null;
}

export interface SourcesConfig {
  timeoutMs: number;
  userAgent: string;
  outputs: OutputSpec[];
}

export interface SyncStats {
  sourcesOk: number;
  sourcesFailed: number;
  domainsCompiled: number;
}

const ROOT = process.cwd();
const SOURCES_PATH = join(ROOT, 'scripts/sources.json');

export function loadSourcesConfig(): SourcesConfig | null {
  if (!existsSync(SOURCES_PATH)) return null;
  return JSON.parse(readFileSync(SOURCES_PATH, 'utf-8')) as SourcesConfig;
}

// ---------------------------------------------------------------------------
// Domain extraction — mirrors Atomic's extractDomainFromAdBlockPattern()
// (AdBlockEngine.kt) so compiled output matches what the app would parse.
// ---------------------------------------------------------------------------

export function isValidHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  if (!host.includes('.')) return false;
  if (host.startsWith('.') || host.endsWith('.')) return false;
  if (host.includes('..')) return false;
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  const labels = host.split('.');
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  return true;
}

export function extractDomain(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('#')) return null;
  if (trimmed.startsWith('@@')) return null;
  if (trimmed.includes('##') || trimmed.includes('###')) return null;

  // $popup rules are navigation-scoped (block popups *to* this host from
  // specific source pages), not host-scoped blocks. Extracting them as plain
  // host patterns turned e.g. ||shopee.co.id^$popup into a global block of
  // shopee.co.id itself. Popup handling lives in the client, so skip here.
  const dollarIdx = trimmed.indexOf('$');
  if (dollarIdx >= 0) {
    const options = trimmed
      .slice(dollarIdx + 1)
      .split(',')
      .map((s) => s.trim().toLowerCase());
    if (options.includes('popup')) return null;
  }

  const raw = trimmed.split('$')[0];
  if (!raw) return null;

  let domain: string | null = null;
  if (raw.startsWith('||') && raw.endsWith('^')) {
    const d = raw.slice(2, -1);
    if (d.includes('/') || d.includes('*') || d.includes('?')) return null;
    domain = d;
  } else if (raw.startsWith('|https://') || raw.startsWith('|http://')) {
    try {
      domain = new URL(raw.slice(1)).hostname;
    } catch {
      return null;
    }
  } else if (raw.startsWith('|') && raw.endsWith('^')) {
    const d = raw.slice(1, -1);
    if (d.includes('/') || d.includes('*')) return null;
    domain = d;
  } else if (raw.endsWith('^') && !raw.startsWith('|') && !raw.startsWith('||')) {
    const d = raw.slice(0, -1);
    if (d.includes('/') || d.includes('*') || d.includes('?')) return null;
    domain = d;
  } else if (
    !raw.startsWith('|') &&
    !raw.startsWith('||') &&
    !raw.startsWith('*') &&
    !raw.includes('/') &&
    raw.includes('.') &&
    !raw.includes('*') &&
    !raw.includes('?') &&
    !raw.includes(':') &&
    !raw.includes('^')
  ) {
    domain = raw;
  }

  if (!domain) return null;
  const lower = domain.toLowerCase();
  return isValidHostname(lower) ? lower : null;
}

// ---------------------------------------------------------------------------
// Fetching & list loading
// ---------------------------------------------------------------------------

async function fetchText(url: string, timeoutMs: number, userAgent: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'user-agent': userAgent },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export function readCustomList(path: string | null): string[] {
  if (!path) return [];
  const full = join(ROOT, path);
  if (!existsSync(full)) return [];
  const arr = JSON.parse(readFileSync(full, 'utf-8'));
  if (!Array.isArray(arr)) return [];
  return arr.map((s) => String(s).trim()).filter(Boolean);
}

function normalizeDomainEntry(entry: string): string | null {
  return (
    extractDomain(entry) ?? (isValidHostname(entry.toLowerCase()) ? entry.toLowerCase() : null)
  );
}

// ---------------------------------------------------------------------------
// Builders per kind
// ---------------------------------------------------------------------------

async function buildDomains(
  spec: OutputSpec,
  config: SourcesConfig,
  emit: (d: string) => string,
  stats: SyncStats,
): Promise<{ content: string; sourcesOk: number }> {
  const domains = new Set<string>();
  let sourcesOk = 0;

  for (const url of spec.upstreams) {
    try {
      const text = await fetchText(url, config.timeoutMs, config.userAgent);
      let added = 0;
      for (const line of text.split('\n')) {
        const d = extractDomain(line);
        if (d && !domains.has(d)) {
          domains.add(d);
          added++;
        }
      }
      stats.domainsCompiled += added;
      sourcesOk++;
    } catch {
      stats.sourcesFailed++;
    }
  }

  for (const entry of readCustomList(spec.customList)) {
    const d = normalizeDomainEntry(entry);
    if (d) domains.add(d);
  }

  const content = domains.size ? [...domains].sort().map(emit).join('\n') + '\n' : '';
  return { content, sourcesOk };
}

function buildLines(spec: OutputSpec): { content: string } {
  const lines = readCustomList(spec.customList);
  return { content: lines.length ? lines.join('\n') + '\n' : '' };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Run the full pipeline. Returns Map<ruleFileName, fileContent>.
 * Files whose upstreams all fail AND have no custom list are omitted
 * (caller keeps whatever it already had).
 */
export async function buildRules(
  onProgress?: (msg: string) => void,
): Promise<{ files: Map<string, string>; stats: SyncStats }> {
  const config = loadSourcesConfig();
  const files = new Map<string, string>();
  const stats: SyncStats = { sourcesOk: 0, sourcesFailed: 0, domainsCompiled: 0 };

  if (!config) {
    onProgress?.('sources.json not found — nothing to do');
    return { files, stats };
  }

  for (const spec of config.outputs) {
    let result: { content: string; sourcesOk: number };

    if (spec.kind === 'lines') {
      result = { ...buildLines(spec), sourcesOk: 0 };
    } else {
      const emit = spec.kind === 'abp-hosts' ? (d: string) => `||${d}^` : (d: string) => d;
      result = await buildDomains(spec, config, emit, stats);
      stats.sourcesOk += result.sourcesOk;
    }

    const hasCustom = readCustomList(spec.customList).length > 0;
    if (spec.upstreams.length > 0 && result.sourcesOk === 0 && !hasCustom) {
      onProgress?.(`${spec.file}: all upstreams failed, skipped`);
      continue;
    }

    files.set(spec.file, result.content);
    onProgress?.(`${spec.file}: ${result.content.length} bytes`);
  }

  return { files, stats };
}
