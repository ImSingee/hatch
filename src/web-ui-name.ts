/** The names of the two web UIs (`docs/web-ui.md`), as `HATCH_WEB_UI` and
 * the browser's choice spell them. */
export const WEB_UIS = ['react', 'nsh'] as const;
export type WebUi = (typeof WEB_UIS)[number];

export function isWebUi(value: unknown): value is WebUi {
  return WEB_UIS.some((ui) => ui === value);
}
