/**
 * The weight an `Accept-Encoding` header gives a content coding: listed by
 * name or by `*`, between 0 (refused) and 1 (RFC 9110, section 12.5.3).
 */
export function codingWeights(
  header: string | null,
): (coding: string) => number {
  const quality = new Map<string, number>();
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params
      .map((param) => /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param)?.[1])
      .find((value) => value !== undefined);
    quality.set(name.trim(), q === undefined ? 1 : Number(q));
  }
  return (coding) => {
    // `identity` is acceptable unless excluded by name or by `*;q=0`.
    const fallback = coding === 'identity' ? 1 : 0;
    const q = quality.get(coding) ?? quality.get('*') ?? fallback;
    return Number.isFinite(q) ? q : 0;
  };
}
