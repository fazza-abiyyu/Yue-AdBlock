import { MongoClient, type Db } from 'mongodb';
import { config } from '../config/index.js';

/**
 * Lazily-connected, cached MongoClient.
 *
 * - One cached connection promise per process (safe for serverless/Bun):
 *   concurrent first requests share a single connect attempt.
 * - A failed attempt clears the cache so the next request can retry instead
 *   of being pinned to a rejected promise forever.
 * - The URI comes only from server-side env (MONGO_URL / MONGODB_URI) and is
 *   never exposed to clients. The MongoDB instance itself must live in the
 *   same private network as this app — see README/design notes.
 */

let clientPromise: Promise<MongoClient> | null = null;

export function isMongoConfigured(): boolean {
  return Boolean(config.mongoUrl);
}

export async function getMongoClient(): Promise<MongoClient> {
  if (!config.mongoUrl) {
    throw new Error('MONGO_URL is not configured');
  }
  if (!clientPromise) {
    const client = new MongoClient(config.mongoUrl, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5_000,
    });
    clientPromise = client.connect().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

export async function getMongoDb(): Promise<Db> {
  const client = await getMongoClient();
  // Database selection, in order: explicit MONGO_DB_NAME env, then the path
  // in MONGO_URL, then the project default `yue-adblock`. The URI may omit a
  // database name (e.g. a bare Atlas SRV string) — without an explicit
  // default the driver would silently land in `test`.
  const pathname = config.mongoUrl ? new URL(config.mongoUrl).pathname : '';
  const uriDbName =
    pathname && pathname !== '/' ? decodeURIComponent(pathname.slice(1)) : undefined;
  const dbName = config.mongoDbName || uriDbName || 'yue-adblock';
  return client.db(dbName);
}

export async function closeMongoClient(): Promise<void> {
  if (!clientPromise) return;
  const pending = clientPromise;
  clientPromise = null;
  try {
    const client = await pending;
    await client.close();
  } catch {
    // Already failing/closed — nothing useful to do on shutdown.
  }
}
