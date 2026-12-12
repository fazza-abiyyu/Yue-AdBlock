/**
 * Migrate curated lists (lists/*.json) into MongoDB.
 *
 * Each file becomes one document in the `filter_lists` collection:
 *   { _id: "<list-name>", entries: [...], count, contentHash, sourceFile,
 *     migratedAt, updatedAt, createdAt }
 *
 * The upsert is keyed by list name, so re-running the script is idempotent:
 * it updates the entries/hash in place and never duplicates documents.
 *
 * Usage:
 *   bun scripts/migrate-lists-to-mongo.ts            # dry-run (default)
 *   bun scripts/migrate-lists-to-mongo.ts --apply    # write to MongoDB
 *
 * Connection uses the same MONGO_URL / MONGO_DB_NAME config as the server
 * (src/infrastructure/mongo). The local lists/*.json files are left in place:
 * the rulesync pipeline still reads them as its source of truth for now;
 * this migration seeds MongoDB as the managed copy.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { closeMongoClient, getMongoDb } from '../src/infrastructure/mongo/index.js';

const ROOT = resolve(import.meta.dir, '..');
const LISTS_DIR = join(ROOT, 'lists');
const COLLECTION = 'filter_lists';
const APPLY = process.argv.includes('--apply');

interface ListDocument {
  _id: string;
  entries: string[];
  count: number;
  contentHash: string;
  sourceFile: string;
  migratedAt: Date;
  updatedAt: Date;
  createdAt: Date;
}

function loadList(file: string): { name: string; entries: string[]; sourceFile: string } {
  const sourceFile = `lists/${file}`;
  const raw = JSON.parse(readFileSync(join(LISTS_DIR, file), 'utf-8')) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error(`${sourceFile}: expected a JSON array`);
  }
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error(`${sourceFile}: entry is not a string: ${JSON.stringify(item)}`);
    }
    const value = item.trim();
    if (value && !seen.has(value)) {
      seen.add(value);
      entries.push(value);
    }
  }
  return { name: file.replace(/\.json$/, ''), entries, sourceFile };
}

function contentHash(entries: string[]): string {
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

const files = readdirSync(LISTS_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();
const lists = files.map(loadList);
const totalEntries = lists.reduce((sum, l) => sum + l.entries.length, 0);

console.log(
  APPLY
    ? `Migrating ${lists.length} list(s) (${totalEntries} entries) to MongoDB...\n`
    : `Dry-run: would migrate ${lists.length} list(s) (${totalEntries} entries). ` +
        `Re-run with --apply to write.\n`,
);

for (const list of lists) {
  console.log(
    `  ${list.name}: ${list.entries.length} entries sha256=${contentHash(list.entries).slice(0, 12)}`,
  );
}

if (!APPLY) {
  process.exit(0);
}

const db = await getMongoDb();
const col = db.collection<ListDocument>(COLLECTION);
const now = new Date();

for (const list of lists) {
  await col.updateOne(
    { _id: list.name },
    {
      $set: {
        entries: list.entries,
        count: list.entries.length,
        contentHash: contentHash(list.entries),
        sourceFile: list.sourceFile,
        migratedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );
}

const stored = await col.countDocuments();
console.log(
  `\nDone. Database: ${db.databaseName}, collection: ${COLLECTION}, documents: ${stored}.`,
);

await closeMongoClient();
