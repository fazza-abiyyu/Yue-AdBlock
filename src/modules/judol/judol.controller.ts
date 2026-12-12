import { timingSafeEqual } from 'node:crypto';
import { config } from '../../infrastructure/config/index.js';
import type { HandlerContext } from '../../lib/endpoint/index.js';
import { ODataError } from '../../lib/exception/index.js';
import { ODataResponse } from '../../lib/odata/index.js';
import type { JudolReportInput } from './judol.interface.js';
import { JudolRateLimitError, JudolService, resolveClientIp } from './judol.service.js';

export class JudolController {
  constructor(private readonly judolService: JudolService) {}

  async submitReports(ctx: HandlerContext) {
    const body = ctx.body as { reports: JudolReportInput[] };
    const clientIp = resolveClientIp(ctx.headers);
    try {
      const result = await this.judolService.ingest(body.reports, clientIp);
      ctx.set.status = 202;
      return ODataResponse.item(result).context('$metadata#EntitySet').build();
    } catch (err) {
      if (err instanceof JudolRateLimitError) {
        ctx.set.headers = {
          ...(ctx.set.headers ?? {}),
          'Retry-After': String(err.retryAfterSeconds),
        };
      }
      throw err;
    }
  }

  async verifyReports(ctx: HandlerContext) {
    this.assertSyncSecret(ctx);
    const body = (ctx.body ?? {}) as { limit?: number };
    const summary = await this.judolService.verifyPending(
      body.limit ?? 5,
      resolveClientIp(ctx.headers),
    );
    ctx.set.status = 200;
    return ODataResponse.item(summary).context('$metadata#EntitySet').build();
  }

  async listExport(ctx: HandlerContext) {
    this.assertSyncSecret(ctx);
    const hosts = await this.judolService.listVerifiedUnexported(1000);
    ctx.set.status = 200;
    return ODataResponse.item({ hosts }).context('$metadata#EntitySet').build();
  }

  async ackExport(ctx: HandlerContext) {
    this.assertSyncSecret(ctx);
    const body = ctx.body as { hosts: string[] };
    const result = await this.judolService.markExported(body.hosts);
    ctx.set.status = 200;
    return ODataResponse.item(result).context('$metadata#EntitySet').build();
  }

  private assertSyncSecret(ctx: HandlerContext): void {
    const secret = config.syncSecret;
    if (!secret) throw new ODataError('NOT_FOUND', 'Route not found', 404);

    const provided =
      ctx.headers?.['x-sync-key'] ?? ctx.headers?.['authorization']?.replace(/^Bearer\s+/i, '');
    const a = Buffer.from(String(provided ?? ''));
    const b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ODataError('UNAUTHORIZED', 'Invalid sync key', 401);
    }
  }
}
