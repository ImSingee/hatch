/** How far a deployment is, in words. */
import { t } from 'nsh/i18n';
import type { BadgeProps } from '@hatch/ui';

export function deploymentBadge(state: string): BadgeProps {
  switch (state) {
    case 'queued':
      return { label: t('builder.status.queued') };
    case 'awaiting_artifact':
      return { label: t('builder.status.awaitingArtifact') };
    case 'building':
      return { label: t('builder.status.building'), tone: 'info', dot: true };
    case 'verifying':
      return { label: t('builder.status.verifying'), tone: 'info', dot: true };
    case 'releasing':
      return { label: t('builder.status.releasing'), tone: 'info', dot: true };
    case 'ready':
      return { label: t('appDeployments.ready'), tone: 'success' };
    case 'failed':
      return { label: t('appDeployments.failed'), tone: 'danger' };
    case 'canceled':
      return { label: t('appDeployments.canceled') };
    case 'superseded':
      return { label: t('appDeployments.superseded') };
    default:
      return { label: state };
  }
}
