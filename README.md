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
│   └── judol/          # Judol report intake, MongoDB store, verifier
├── endpoints/          # Route definitions (method + path + handler)
│   ├── health/
│   ├── metadata/
│   ├── adblock/
│   └── judol/
└── modules/registry.ts # Module builder registry
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health/live` | Process alive check |
| GET | `/health/ready` | Service readiness check |
| GET | `/adblock/metadata` | Engine version, rule hashes, profiles list |
| GET | `/adblock/policy?profile={name}` | Get policy profile (balanced, aggressive, minimal, anti-judol) |
| GET | `/adblock/profiles` | List all available policy profiles |
| GET | `/adblock/rules/{ruleName}` | Download rule file (e.g., easylist.txt, ad_domains.txt) |
| POST | `/adblock/judol-reports` | Submit user-blocked judol domain reports (rate-limited, `202`/`429`) |
| POST | `/adblock/judol-reports/verify` | Verify pending reports server-side (`x-sync-key` required) |
| GET | `/adblock/judol-reports/export` | List verified, unexported hosts (`x-sync-key` required) |
| POST | `/adblock/judol-reports/export/ack` | Mark hosts exported after list commit (`x-sync-key` required) |

## Judol Reports & MongoDB Security

`POST /adblock/judol-reports` menerima laporan domain yang dipilih user
untuk diblokir di aplikasi. Laporan disimpan di MongoDB
(`judol_reports`/`judol_candidates`) dan diverifikasi terjadwal oleh
endpoint terproteksi di atas; host yang terkonfirmasi ditulis ke
`lists/judol-verified.json` dan terbit sebagai `judol_domains.txt`.

**MongoDB tidak boleh dapat diakses dari publik:**

- Jalankan MongoDB di jaringan privat yang sama dengan aplikasi ini, mis.
  satu `docker-compose` dengan service `mongo` **tanpa `ports:`** yang
  dipublikasikan (hanya jaringan internal compose), atau `bindIp`
  localhost/private-network di satu host. Firewall/security-group harus
  menolak port MongoDB (27017) dari internet.
- Kalau memakai Atlas, network access list tidak boleh `0.0.0.0/0` — hanya
  egress aplikasi/private connectivity yang diizinkan. Catatan deployment:
  egress Vercel serverless bersifat shared dan berubah-ubah, sehingga tidak
  bisa di-allowlist per IP secara stabil. Syarat "MongoDB tidak dapat
  diakses dari luar" karena itu pada praktiknya mengharuskan aplikasi
  berjalan di jaringan privat yang sama dengan MongoDB (mis. VPS +
  docker-compose), atau memakai egress statis/private connectivity khusus.
- Auth MongoDB tetap aktif dengan user khusus aplikasi yang least-privilege
  (`readWrite` hanya pada database Yue-AdBlock). Koneksi diatur lewat env
  `MONGO_URL` (alias `MONGODB_URI`); nama database dipilih dari
  `MONGO_DB_NAME`, lalu path di URI, lalu default `yue-adblock`.
- GitHub Actions **tidak** memegang kredensial MongoDB. Workflow
  `verify-judol-reports.yml` hanya memicu endpoint verifier lewat HTTPS
  dengan `YUE_ADBLOCK_SYNC_SECRET`, lalu menulis hasil ekspor ke git.

Curated lists lokal (`lists/*.json`) dapat disalin ke MongoDB collection
`filter_lists` (satu dokumen per list, upsert idempoten per nama list)
dengan:

```bash
bun scripts/migrate-lists-to-mongo.ts          # dry-run: hitung + hash
bun scripts/migrate-lists-to-mongo.ts --apply  # tulis ke MongoDB
```

Rate-limit laporan berjalan di server: per hash IP (IP mentah tidak disimpan
pada data laporan) ada batas request/jam dan laporan/hari yang disimpan di
collection `rate_limits` MongoDB (TTL index); yang lewat batas mendapat
`429` + `Retry-After`. Nilainya dapat diatur lewat env
`JUDOL_REPORT_MAX_BATCH`, `JUDOL_RATE_LIMIT_MAX_REQUESTS_PER_HOUR`,
`JUDOL_RATE_LIMIT_MAX_REPORTS_PER_DAY`, dan `JUDOL_VERIFY_MAX_PER_HOUR`
(lihat `.env.example`).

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
| `abp-hosts` | ABP filter lists (EasyList, ABPindo, …) | `||domain^` host patterns only — cosmetic/scriptlet/exception rules stripped (the app only uses host blocking) |
| `plain-domains` | Bare domain lists | Sorted, deduped domains |
| `lines` | `lists/*.json` | Verbatim lines (selectors, keywords) |

## Deployment (Vercel)

```bash
vercel --prod
```

`vercel.json` already configured with `bunVersion: "1.x"`.
