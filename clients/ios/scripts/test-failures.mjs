// Prints why the tests of a result bundle failed, which `xcodebuild -quiet`
// leaves out of its output: every failed assertion with its file and line,
// and how long its test ran.
//
//   node test-failures.mjs <bundle.xcresult>
import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../..', import.meta.url));

const [bundle] = process.argv.slice(2);
const { testNodes } = JSON.parse(
  execFileSync(
    'xcrun',
    ['xcresulttool', 'get', 'test-results', 'tests', '--path', bundle],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  ),
);

/** What failed and where. */
const said = ({ name, sourceLocation: at }) =>
  at ? `${relative(repository, at.filePath)}:${at.lineNumber}: ${name}` : name;

/** The messages under a node; a device or a repetition may be in between. */
const messages = (node) =>
  (node.children ?? []).flatMap((child) =>
    child.nodeType === 'Failure Message' ? [said(child)] : messages(child),
  );

const report = (node) => {
  if (node.nodeType !== 'Test Case')
    return (node.children ?? []).forEach(report);
  if (node.result !== 'Failed') return;
  console.log(
    `\n${node.nodeIdentifier ?? node.name} failed after ${node.duration ?? '?'}:`,
  );
  const reasons = messages(node);
  if (!reasons.length) reasons.push('no message in the result bundle');
  for (const reason of reasons)
    console.log(`  ${reason.replaceAll('\n', '\n  ')}`);
};
testNodes.forEach(report);
