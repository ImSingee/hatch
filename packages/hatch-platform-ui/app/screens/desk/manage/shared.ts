/** What the sections of the management page get. */
import type { AppManage } from '../../../core/app-manage';
import type { Ctx } from '../../ctx';
import type { ManagedApp } from '../../managed-app';

export type SectionProps = {
  ctx: Ctx;
  managed: ManagedApp;
  app: () => AppManage;
};

/** Its live version runs on this platform. */
export const runs = (app: AppManage): boolean =>
  app.compatibility?.supported ?? false;
