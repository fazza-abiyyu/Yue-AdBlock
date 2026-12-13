import type { HandlerContext } from '../../lib/endpoint/index.js';
import { AdblockService } from './adblock.service.js';
import { ruleStore } from './rule-store.js';
import { config } from '../../infrastructure/config/index.js';
import { ODataError } from '../../lib/exception/index.js';
import { ODataResponse } from '../../lib/odata/index.js';
import { timingSafeEqual } from 'node:crypto';

export class AdblockController {
  constructor(private readonly adblockService: AdblockService) {}

  getPolicy(ctx: HandlerContext) {
    const profile = (ctx.query?.profile as string) ?? 'balanced';
    const policy = this.adblockService.getPolicy(profile);
    if (!policy)
      throw new ODataError('POLICY_NOT_FOUND', `Policy profile '${profile}' not found`, 404);
    ctx.set.status = 200;
    return ODataResponse.item(policy).context('$metadata#EntitySet').build();
  }

  getProfiles(ctx: HandlerContext) {
    const profiles = this.adblockService.listProfiles();
    ctx.set.status = 200;
    return ODataResponse.collection(profiles).context('$metadata#EntitySet').build();
  }

  getRule(ctx: HandlerContext) {
    const params = (ctx as unknown as { params: Record<string, string> }).params;
    const ruleName = params?.ruleName ?? '';
    const content = this.adblockService.getRuleContent(ruleName);
    if (content === null)
      throw new ODataError('RULE_NOT_FOUND', `Rule file '${ruleName}' not found`, 404);
    ctx.set.headers = { 'Content-Type': 'text/plain; charset=utf-8' };
    ctx.set.status = 200;
    return content;
  }

  async syncRules(ctx: HandlerContext) {
    const secret = config.syncSecret;
    if (!secret) throw new ODataError('NOT_FOUND', 'Route not found', 404);

    const provided =
      ctx.query?.key ??
      ctx.headers?.['x-sync-key'] ??
      ctx.headers?.['authorization']?.replace(/^Bearer\s+/i, '');

    const a = Buffer.from(String(provided ?? ''));
    const b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ODataError('UNAUTHORIZED', 'Invalid sync key', 401);
    }

    const summary = await ruleStore.sync();
    ctx.set.status = 200;
    return ODataResponse.item(summary).context('$metadata#EntitySet').build();
  }

  private getPath(ctx: HandlerContext): string {
    return (ctx as unknown as { path?: string }).path ?? '/';
  }
}
