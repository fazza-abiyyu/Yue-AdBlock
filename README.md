# Yue AdBlock

Remote adblock policy & filter rule server for Yue Browser.

## Structure

```
src/
├── app.ts              # Elysia app factory
├── index.ts            # Entry point — exports createApp() default
├── lib/
│   ├── endpoint/       # Route mounting, schema validation
│   ├── exception/      # ODataError, error handler
│   ├── http/           # CORS middleware
│   └── odata/          # OData response builders
├── infrastructure/
│   └── config/         # Environment config (Zod-validated)
├── modules/
│   ├── health/         # Health check (live, ready)
│   ├── metadata/       # Engine metadata & rule hashes
│   ├── adblock/        # Policy profiles, rule files
│   └── host-reports/  # Domain report intake, MongoDB store, verifier
├── endpoints/          # Route definitions (method + path + handler)
│   ├── health/
│   ├── metadata/
│   ├── adblock/
│   └── host-reports/
└── modules/registry.ts # Module builder registry
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health/live` | Process alive check |
| GET | `/health/ready` | Service readiness check |
| GET | `/adblock/metadata` | Engine version, rule hashes, profiles list |
| GET | `/adblock/policy?profile={name}` | Get policy by profile name |
| GET | `/adblock/profiles` | List all available policy profiles |
| GET | `/adblock/rules/{ruleName}` | Download rule file (e.g., easylist.txt, ad_domains.txt) |
| POST | `/adblock/host-reports` | Submit user-blocked domain reports (rate-limited, `202`/`429`) |
| POST | `/adblock/host-reports/verify` | Verify pending reports server-side (`x-sync-key` required) |
| GET | `/adblock/host-reports/export` | List verified, unexported hosts (`x-sync-key` required) |
| POST | `/adblock/host-reports/export/ack` | Mark hosts as exported after the list commit (`x-sync-key` required) |

## Domain Reports & MongoDB Security

`POST /adblock/host-reports` accepts reports of domains that users chose to
block in the app. Reports are stored in MongoDB
(`judol_reports` / `judol_candidates`) and verified on a schedule through the
protected endpoints above; confirmed hosts are written to
`lists/verified-hosts.json` and published as `host_domains.txt`.

**MongoDB must never be publicly reachable:**

- Run MongoDB on the same private network as this app — e.g. one
  `docker-compose` stack with a `mongo` service that publishes **no `ports:`**
  (internal compose network only), or `bindIp` limited to localhost / a
  private network on a single host. Firewall/security-group rules must reject
  MongoDB traffic (27017) from the internet.
- If you use Atlas, do not allow `0.0.0.0/0` in the network access list — only
  the app's egress / private connectivity. Deployment note: Vercel serverless
  egress is shared and changes over time, so it cannot be allowlisted reliably
  by IP. In practice, "MongoDB unreachable from outside" therefore requires
  the app to run on the same private network as MongoDB (e.g. a VPS +
  docker-compose), or dedicated static egress / private connectivity.
- Keep MongoDB auth enabled with a dedicated least-privilege app user
  (`readWrite` on the Yue-AdBlock database only). The connection is configured
  via `MONGO_URL` (alias `MONGODB_URI`); the database name comes from
  `MONGO_DB_NAME`, then the URI path, then the default `yue-adblock`.
- GitHub Actions holds **no** MongoDB credentials. The
  `verify-host-reports.yml` workflow only triggers the verifier endpoint over
  HTTPS with `YUE_ADBLOCK_SYNC_SECRET`, then writes the export result to git.

Copy the curated local lists (`lists/*.json`) into the MongoDB
`filter_lists` collection (one document per list, idempotent upsert by list
name) with:

```bash
bun scripts/migrate-lists-to-mongo.ts          # dry-run: count + hash
bun scripts/migrate-lists-to-mongo.ts --apply  # write to MongoDB
```

Report rate limiting runs server-side: per hashed client IP (raw IPs are
never stored in report data) there are per-hour request and per-day report
budgets, kept in the MongoDB `rate_limits` collection (TTL index); requests
over budget receive `429` + `Retry-After`. Tune them with
`HOST_REPORT_MAX_BATCH`, `HOST_REPORT_RATE_LIMIT_MAX_REQUESTS_PER_HOUR`,
`HOST_REPORT_RATE_LIMIT_MAX_REPORTS_PER_DAY`, and `HOST_REPORT_VERIFY_MAX_PER_HOUR`
(see `.env.example`).

## Filter Rule Pipeline

Rule files in `public/adblock/rules/` are **generated** — do not edit them directly.

- `scripts/sources.json` — declares each output file: upstream URLs + compile kind
- `lists/*.json` — curated lists (plain JSON arrays, one entry per line). Edit these to add/remove custom rules.
- `scripts/sync-rules.ts` — fetches upstreams, compiles ABP syntax to host patterns, merges curated lists, dedupes, regenerates `metadata.json` (hash + version)

```bash
bun run sync:rules          # run pipeline locally
bun run sync:rules --dry-run   # preview without writing
```

A GitHub Actions cron (`.github/workflows/sync-rules.yml`) runs this daily and auto-commits changes → Vercel redeploys → Yue Browser picks up new hashes on next sync.

### Output kinds

| Kind | Input | Output |
|------|-------|--------|
| `abp-hosts` | ABP filter lists (EasyList, ABPindo, …) | `\|\|domain^` host patterns only — cosmetic/scriptlet/exception rules stripped (the app only uses host blocking) |
| `plain-domains` | Bare domain lists | Sorted, deduped domains |
| `lines` | `lists/*.json` | Verbatim lines (selectors, keywords) |

## Deployment (Vercel)

```bash
vercel --prod
```

`vercel.json` already configured with `bunVersion: "1.x"`.
