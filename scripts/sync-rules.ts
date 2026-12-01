/**
 * sync-rules.ts — CLI wrapper for the rulesync engine.
 *
 * Fetches upstream lists, compiles them, merges lists/*.json, writes changed
 * files to public/adblock/rules/, and regenerates metadata.json.
 *
 * Run: bun run sync:rules
 * Flags: --dry-run prints what would change without writing files.
 *
 * Note: the deployed server does the same thing in-memory via
 * GET /adblock/sync — this script is for local runs / CI.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildRules, loadSourcesConfig } from '../src/lib/rulesync/engine.js';

const ROOT = resolve(import.meta.dir, '..');
const RULES_DIR = join(ROOT, 'public/adblock/rules');
const METADATA_PATH = join(ROOT, 'public/adblock/metadata.json');

const DRY_RUN = process.argv.includes('--dry-run');

interface MetadataFile {
  lastUpdated?: string;
  updatedAt?: string;
  rules?: Record<string, { version: number; hash: string }>;
  [key: string]: unknown;
}

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

async function main() {
  const spec = loadSourcesConfig();
  if (!spec) {
    console.error('scripts/sources.json not found');
    process.exit(1);
  }

  console.log(`sync-rules ${DRY_RUN ? '(dry-run) ' : ''}— ${spec.outputs.length} outputs\n`);

  const { files } = await buildRules((msg) => console.log(`  ${msg}`));

  mkdirSync(RULES_DIR, { recursive: true });
  const metadata: MetadataFile = existsSync(METADATA_PATH)
    ? JSON.parse(readFileSync(METADATA_PATH, 'utf-8'))
    : {};
  metadata.rules ??= {};

  let changed = 0;

  for (const out of spec.outputs) {
    const content = files.get(out.file);
    if (content === undefined) {
      console.log(`→ ${out.file}: skipped (upstream failed, no custom data)\n`);
      continue;
    }

    const outPath = join(RULES_DIR, out.file);
    const oldContent = existsSync(outPath) ? readFileSync(outPath, 'utf-8') : null;

    if (oldContent === content) {
      console.log(`→ ${out.file}: unchanged\n`);
    } else {
      changed++;
      console.log(
        `→ ${out.file}: ${DRY_RUN ? 'would write' : 'write'} ${content.length} bytes (was ${oldContent?.length ?? 0})`,
      );
      if (!DRY_RUN) writeFileSync(outPath, content);
    }

    if (out.metadataKey) {
      const hash = hashContent(content);
      const prev = metadata.rules[out.metadataKey];
      const version = prev && prev.hash === hash ? prev.version : (prev?.version ?? 0) + 1;
      metadata.rules[out.metadataKey] = { version, hash };
      console.log(`  hash=${hash} version=${version}`);
    }
    console.log('');
  }

  const now = new Date().toISOString();
  metadata.lastUpdated = now;
  metadata.updatedAt = now;

  const metaContent = JSON.stringify(metadata, null, 2) + '\n';
  const oldMeta = existsSync(METADATA_PATH) ? readFileSync(METADATA_PATH, 'utf-8') : null;
  if (oldMeta !== metaContent) {
    changed++;
    console.log(`${DRY_RUN ? 'would update' : 'update'} metadata.json`);
    if (!DRY_RUN) writeFileSync(METADATA_PATH, metaContent);
  }

  console.log(`\nDone. ${changed} file(s) ${DRY_RUN ? 'would change' : 'changed'}.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
