import type { Elysia } from 'elysia';
import { hostReportsRoutes } from '../../endpoints/host-reports/host-reports.endpoint.js';
import { mountRoutes } from '../../lib/endpoint/index.js';
import { HostReportsController } from './host-reports.controller.js';
import { HostReportsService } from './host-reports.service.js';

export function buildHostReportsModule(app: Elysia, service: HostReportsService = new HostReportsService()): Elysia {
  const controller = new HostReportsController(service);
  return mountRoutes(app, controller, hostReportsRoutes);
}
