/** The weights an `Accept-Encoding` header lists, by coding or `*`. */
function listedWeights(header: string | null): Map<string, number> {
  const weights = new Map<string, number>();
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params
      .map((param) => /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param)?.[1])
      .find((value) => value !== undefined);
    const weight = q === undefined ? 1 : Number(q);
    weights.set(name.trim(), Number.isFinite(weight) ? weight : 0);
  }
  return weights;
}

/**
 * Whether an `Accept-Encoding` header accepts a content coding: listed by
 * name or `*`, with a quality above zero (RFC 9110, section 12.5.3).
 */
export function acceptedCodings(
  header: string | null,
): (coding: string) => boolean {
  const weights = listedWeights(header);
  return (coding) => {
    // `identity` is acceptable unless excluded by name or by `*;q=0`.
    const fallback = coding === 'identity' ? 1 : 0;
    return (weights.get(coding) ?? weights.get('*') ?? fallback) > 0;
  };
}

/**
 * The offered coding the client prefers; the first offered wins a tie.
 * Undefined, for the plain answer, when it accepts none or lists `identity`
 * with a higher weight. The static files follow the same rule
 * (`patches/nitro@*.patch`).
 */
export function preferredCoding<Coding extends string>(
  header: string | null,
  offered: readonly Coding[],
): Coding | undefined {
  const weights = listedWeights(header);
  const weightOf = (coding: string) =>
    weights.get(coding) ?? weights.get('*') ?? 0;
  const [best] = offered
    .filter((coding) => weightOf(coding) > 0)
    .sort((a, b) => weightOf(b) - weightOf(a));
  return best && weightOf(best) >= (weights.get('identity') ?? 0)
    ? best
    : undefined;
}
