/**
 * The runtime versions in a refusal of a package built for a newer NSH
 * runtime than the app's (`nsh-package`'s `RuntimeTooOld`, which the iOS and
 * Android runtimes report in their message), or null. Such an App opens
 * again once the person updates the app, not by trying again.
 */
export function runtimeOutdated(
  message: string,
): { needs: string; runtime: string } | null {
  const match =
    /needs runtime (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?) or newer; this runtime is (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?)/.exec(
      message,
    );
  return match ? { needs: match[1], runtime: match[2] } : null;
}
