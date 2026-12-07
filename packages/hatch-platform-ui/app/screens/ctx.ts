/** What every screen gets: the host, the instance and the user. Apart
 * from `context.ts`, so state modules the unit tests load need no NSH
 * module but `nsh`'s signals. */
import type { Instance } from '../core/instance';
import type { ModelSelection } from '../core/types';
import type { HostApi } from '../host/api';
import type { HostUser } from '../host/contract';

export type Ctx = {
  host: HostApi;
  instance: Instance;
  user: HostUser;
  /** The token requests carry now: the host may replace it (a read
   * follows it). */
  token: () => string;
  /** The model new messages use; `null` when the instance has none. */
  model: () => Promise<ModelSelection | null>;
};
