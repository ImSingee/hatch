// Picks the Simulator the tests run on from `xcrun simctl list -j` on stdin:
// the first iPhone of the newest iOS the selected Xcode can use, which is none
// newer than its SDK. Prints its UDID, then its name and iOS version.
//
//   xcrun simctl list -j | node simulator.mjs <SDK version>
import { readFileSync } from 'node:fs';

/** Negative when version `a` is the older one; compares `parts` numbers. */
const compare = (a, b, parts) => {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let at = 0; at < parts; at++) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference) return difference;
  }
  return 0;
};

const [sdk] = process.argv.slice(2);
const { runtimes, devices } = JSON.parse(readFileSync(0, 'utf8'));
const [picked] = runtimes
  .filter(
    ({ platform, isAvailable, version }) =>
      platform === 'iOS' && isAvailable && compare(version, sdk, 2) <= 0,
  )
  .sort((a, b) => compare(b.version, a.version, 3))
  .flatMap(({ identifier, version }) =>
    (devices[identifier] ?? [])
      // The tests expect a phone with one screen.
      .filter(
        ({ name, isAvailable }) => isAvailable && /^iPhone (?!Duo)/.test(name),
      )
      .map(({ udid, name }) => `${udid} ${name}, iOS ${version}`),
  );
if (picked) console.log(picked);
