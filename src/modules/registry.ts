import { buildHealthModule } from './health/index.js';
import { buildMetadataModule } from './metadata/index.js';
import { buildAdblockModule } from './adblock/index.js';
import { buildHostReportsModule, type HostReportsService } from './host-reports/index.js';

export interface ModuleBuilderDeps {
  hostReportsService?: HostReportsService;
}

export type ModuleBuilder = (app: any, deps?: ModuleBuilderDeps) => any;

export const moduleBuilders: ModuleBuilder[] = [
  buildHealthModule,
  buildMetadataModule,
  buildAdblockModule,
  (app: any, deps?: ModuleBuilderDeps) => buildHostReportsModule(app, deps?.hostReportsService),
];
