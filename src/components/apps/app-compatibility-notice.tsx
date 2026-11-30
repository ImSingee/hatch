import type { AppCompatibility } from '~/app-compatibility';
import { CompatibilityNotice } from '~components/deployments/compatibility-notice';

export function AppCompatibilityNotice({
  compatibility,
  appId,
}: {
  compatibility: AppCompatibility | null;
  appId?: string;
}) {
  return <CompatibilityNotice compatibility={compatibility} appId={appId} />;
}
