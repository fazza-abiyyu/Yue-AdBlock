/**
 * RuleStore — in-memory cache of compiled filter rules.
 *
 * Vercel's filesystem is read-only at runtime, so synced rules can't be
 * written to public/adblock/rules/. Instead the pipeline result is cached
 * here; AdblockService and MetadataService consult it before falling back
 * to the static files on disk.
 *
 * Sync is triggered explicitly via GET /adblock/sync (cron-job.org etc.)
 * and lazily in the background on first read.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../infrastructure/config/index.js';
import { buildRules, loadSourcesConfig, type SourcesConfig } from '../../lib/rulesync/engine.js';

interface RuleHash {
  version: number;
  hash: string;
}

export interface SyncSummary {
  files: number;
  bytes: number;
  sourcesOk: number;
  sourcesFailed: number;
  domainsCompiled: number;
  durationMs: number;
  syncedAt: string;
}

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

export class RuleStore {
  private contents = new Map<string, string>();
  private hashes = new Map<string, RuleHash>();
  private syncing: Promise<SyncSummary> | null = null;
  private ensureStarted = false;

  private metadataPath(): string {
    return join(config.publicDir, 'metadata.json');
  }

  private seedVersions(spec: SourcesConfig | null): void {
    if (!spec || !existsSync(this.metadataPath())) return;
    try {
      const meta = JSON.parse(readFileSync(this.metadataPath(), 'utf-8'));
      for (const out of spec.outputs) {
        if (!out.metadataKey) continue;
        const prev = meta?.rules?.[out.metadataKey];
        if (prev && !this.hashes.has(out.metadataKey)) {
          this.hashes.set(out.metadataKey, { version: prev.version ?? 0, hash: prev.hash ?? '' });
        }
      }
    } catch {
      /* ignore */
    }
  }

  /** Kick off a background sync if none has run yet. Never throws. */
  ensureSynced(): void {
    if (this.ensureStarted) return;
    this.ensureStarted = true;
    void this.sync().catch((e) => console.warn('[RuleStore] background sync failed:', e));
  }

  /** Run the pipeline and refresh the cache. Dedupes concurrent calls. */
  sync(): Promise<SyncSummary> {
    if (this.syncing) return this.syncing;

    const started = Date.now();
    this.syncing = (async () => {
      const spec = loadSourcesConfig();
      this.seedVersions(spec);

      const { files, stats } = await buildRules((msg) => console.log(`[RuleStore] ${msg}`));

      let bytes = 0;
      for (const [name, content] of files) {
        this.contents.set(name, content);
        bytes += content.length;
      }

      if (spec) {
        for (const out of spec.outputs) {
          if (!out.metadataKey) continue;
          const content = files.get(out.file);
          if (content === undefined) continue;
          const hash = hashContent(content);
          const prev = this.hashes.get(out.metadataKey);
          this.hashes.set(out.metadataKey, {
            version: prev && prev.hash === hash ? prev.version : (prev?.version ?? 0) + 1,
            hash,
          });
        }
      }

      const summary: SyncSummary = {
        files: files.size,
        bytes,
        sourcesOk: stats.sourcesOk,
        sourcesFailed: stats.sourcesFailed,
        domainsCompiled: stats.domainsCompiled,
        durationMs: Date.now() - started,
        syncedAt: new Date().toISOString(),
      };
      console.log(`[RuleStore] sync done: ${JSON.stringify(summary)}`);
      return summary;
    })().finally(() => {
      this.syncing = null;
    });

    return this.syncing;
  }

  getRuleContent(ruleName: string): string | null {
    this.ensureSynced();
    return this.contents.get(ruleName) ?? null;
  }

  /** metadataKey → {version, hash}, or null if sync hasn't populated it. */
  getRuleHashes(): Map<string, RuleHash> | null {
    this.ensureSynced();
    return this.hashes.size > 0 ? this.hashes : null;
  }

  isSynced(): boolean {
    return this.contents.size > 0;
  }
}

export const ruleStore = new RuleStore();
