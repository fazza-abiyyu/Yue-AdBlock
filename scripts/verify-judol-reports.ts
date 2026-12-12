/**
 * Scheduled judol-report verifier/exporter driver.
 *
 * This script never connects to MongoDB and never receives DB credentials.
 * It only talks to the protected Yue-AdBlock endpoints over HTTPS:
 *
 *   export: POST /adblock/judol-reports/verify  (process pending candidates)
 *           GET  /adblock/judol-reports/export  (verified, unexported hosts)
 *           → merges hosts into lists/judol-verified.json
 *   ack:    POST /adblock/judol-reports/export/ack (after the commit landed)
 *
 * Run by .github/workflows/verify-judol-reports.yml on a schedule.
 * Env: YUE_ADBLOCK_BASE_URL (default https://yue.v-va.cc),
 *      YUE_ADBLOCK_SYNC_SECRET (or SYNC_SECRET).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const LIST_PATH = join(ROOT, 'lists/judol-verified.json');
const BASE_URL = (
  process.env.YUE_ADBLOCK_BASE_URL ??
  process.env.ADBLOCK_BASE_URL ??
  'https://yue.v-va.cc'
).replace(/\/$/, '');
const SECRET = process.env.YUE_ADBLOCK_SYNC_SECRET ?? process.env.SYNC_SECRET;

if (!SECRET) {
  console.error('YUE_ADBLOCK_SYNC_SECRET (or SYNC_SECRET) is required');
  process.exit(1);
}

interface ODataItem<T> {
  value: T;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'x-sync-key': SECRET as string,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(
      `${init?.method ?? 'GET'} ${path} failed: HTTP ${res.status} ${await res.text()}`,
    );
  }
  const body = (await res.json()) as ODataItem<T>;
  return body.value;
}

function readList(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(LIST_PATH, 'utf-8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

async function exportStep(): Promise<void> {
  const summary = await call<{ verifiedHosts: string[]; processed: number }>(
    '/adblock/judol-reports/verify',
    { method: 'POST', body: JSON.stringify({ limit: 10 }) },
  );
  console.log(
    `[verify] processed=${summary.processed} newlyVerified=${summary.verifiedHosts.length}`,
  );

  const { hosts } = await call<{ hosts: string[] }>('/adblock/judol-reports/export');
  const merged = [...new Set([...readList(), ...hosts])].sort();
  writeFileSync(LIST_PATH, `${JSON.stringify(merged, null, 2)}\n`, 'utf-8');
  console.log(`[export] ${merged.length} verified host(s) in lists/judol-verified.json`);
}

async function ackStep(): Promise<void> {
  const hosts = readList();
  if (hosts.length === 0) {
    console.log('[ack] no hosts to acknowledge');
    return;
  }
  const result = await call<{ exported: number }>('/adblock/judol-reports/export/ack', {
    method: 'POST',
    body: JSON.stringify({ hosts }),
  });
  console.log(`[ack] marked ${result.exported} host(s) exported`);
}

const mode = process.argv[2] ?? 'export';
if (mode === 'export') {
  await exportStep();
} else if (mode === 'ack') {
  await ackStep();
} else {
  console.error(`unknown mode: ${mode} (expected export|ack)`);
  process.exit(1);
}
