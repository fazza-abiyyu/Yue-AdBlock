import { buildHealthModule } from './health/index.js';
import { buildMetadataModule } from './metadata/index.js';
import { buildAdblockModule } from './adblock/index.js';
import { buildJudolModule, type JudolService } from './judol/index.js';

export interface ModuleBuilderDeps {
  judolService?: JudolService;
}

export type ModuleBuilder = (app: any, deps?: ModuleBuilderDeps) => any;

export const moduleBuilders: ModuleBuilder[] = [
  buildHealthModule,
  buildMetadataModule,
  buildAdblockModule,
  (app: any, deps?: ModuleBuilderDeps) => buildJudolModule(app, deps?.judolService),
];
