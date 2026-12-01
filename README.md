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
│   └── adblock/        # Policy profiles, rule files
├── endpoints/          # Route definitions (method + path + handler)
│   ├── health/
│   ├── metadata/
│   └── adblock/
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
