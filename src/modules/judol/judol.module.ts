import type { Elysia } from 'elysia';
import { judolRoutes } from '../../endpoints/judol/judol.endpoint.js';
import { mountRoutes } from '../../lib/endpoint/index.js';
import { JudolController } from './judol.controller.js';
import { JudolService } from './judol.service.js';

export function buildJudolModule(app: Elysia, service: JudolService = new JudolService()): Elysia {
  const controller = new JudolController(service);
  return mountRoutes(app, controller, judolRoutes);
}
