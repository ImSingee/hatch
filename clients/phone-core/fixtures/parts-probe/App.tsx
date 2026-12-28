/**
 * Test fixture of the native clients' engine tests (clients/ios,
 * clients/android): a signed package that needs every optional runtime part NSH 0.11.0 records (`nsh publish` lists them:
 * diff, editor, emoji-picker, plot, rich-editor, term). An engine without
 * one refuses the package ("it needs the runtime part `…`"); this one runs,
 * draws a plot, and says so. It then waits for changes to a table of its own.
 */
import { host, mount, Text, View } from 'nsh';
import { DiffView, Editor, EmojiPicker, RichEditor, Terminal } from 'nsh/base';
import { Line, Plot } from 'nsh/base/plot';

// Each part's component, so the build records every part.
const parts: unknown[] = [DiffView, Editor, EmojiPicker, RichEditor, Terminal];

const rows = [
  { day: 1, steps: 3 },
  { day: 2, steps: 5 },
  { day: 3, steps: 4 },
];

mount(() => (
  <View style={{ flex: 1 }}>
    <Text>{`parts probe (${parts.length + 1} parts)`}</Text>
    <Plot data={rows} x="day" y="steps" style={{ height: 120 }}>
      <Line data={rows} x="day" y="steps" />
    </Plot>
  </View>
));
void host.call('hatch.theme.get', {});
void host.call('hatch.data.events', { table: 'beds', since: 0 });
