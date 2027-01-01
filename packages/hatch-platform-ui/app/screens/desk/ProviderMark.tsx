/** A provider's mark: its brand where the catalog knows it, else the one its
 * API type suggests, else a robot. */
import { Canvas, Path2D, View } from 'nsh';
import { Icon, IconRobot } from '@hatch/ui';
import type { ApiType } from '../../core/providers';
import { BRAND_MARKS } from './provider-marks';
import type { BrandMark } from './provider-marks';

/** The ids of one brand: its regions and plans. */
const SAME_BRAND: Readonly<Record<string, string>> = {
  'moonshotai-cn': 'moonshotai',
  'zai-coding-plan': 'zai',
  'zhipuai-coding-plan': 'zhipuai',
};

function brandOf(
  catalogId: string | null,
  apiType?: ApiType,
): BrandMark | null {
  const known = catalogId
    ? BRAND_MARKS[SAME_BRAND[catalogId] ?? catalogId]
    : undefined;
  if (known) return known;
  if (apiType === 'anthropic-messages') return BRAND_MARKS.anthropic;
  return apiType === 'openai-responses' ? BRAND_MARKS.openai : null;
}

export function ProviderMark(props: {
  catalogId: string | null;
  apiType?: ApiType;
  /** In points; 40 unless said. */
  size?: number;
}) {
  const size = () => props.size ?? 40;
  const brand = () => brandOf(props.catalogId, props.apiType);
  return (
    <View
      class={`shrink-0 items-center justify-center overflow-hidden rounded-full ${brand() ? '' : 'bg-primary-tint'}`}
      style={{
        width: size(),
        height: size(),
        backgroundColor: brand()?.ground,
      }}
      importantForAccessibility="no-hide-descendants"
    >
      {brand() ? (
        <Canvas
          class="size-full"
          draw={(cx, { width }) => {
            const mark = brand();
            if (!mark) return;
            const scale = (width / 24) * mark.scale;
            cx.translate(width / 2, width / 2);
            cx.scale(scale, scale);
            cx.translate(-12, -12);
            for (const [outline, color] of mark.paths) {
              cx.fillStyle = color;
              cx.fill(new Path2D(outline), 'evenodd');
            }
          }}
        />
      ) : (
        <Icon icon={IconRobot} size="xl" tone="accent" />
      )}
    </View>
  );
}
