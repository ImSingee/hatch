import {
  Button,
  Card,
  EmptyState,
  IconButton,
  IconRefresh,
  ListDetailPage,
  mount,
  signal,
} from '@hatch/ui';
import {
  DetailThemeContext,
  ThemeScope,
  defineTheme,
} from '@hatch/ui/surfaces';

const NIGHT = {
  cssVars: {
    light: {
      background: '#101010',
      'surface-window': '#111111',
      card: '#202020',
      foreground: '#F0F0F0',
      'muted-foreground': '#C0C0C0',
      primary: '#FFAA00',
      'primary-foreground': '#000000',
      'primary-pressed': '#CC8800',
    },
  },
};

const themed = signal<string | null>(null);

/** A shell UI: one card in a theme of its own, and a list whose detail is
 * in it where it has the whole width. */
function App() {
  return (
    <DetailThemeContext.Provider value={() => themed()}>
      <ListDetailPage
        title="Theme"
        items={['one']}
        getKey={(item) => item}
        renderItem={(item) => ({ title: item })}
        detailTitle={() => 'Night'}
        renderDetail={() => (
          <>
            <Button label="Save" kind="primary" />
            <Button
              label="Define"
              onPress={() => {
                defineTheme('night', NIGHT);
                themed.set('night');
              }}
            />
            <Button label="Leave" onPress={() => themed.set(null)} />
            <ThemeScope theme={themed}>
              <Card
                title="Harvest"
                actions={<IconButton icon={IconRefresh} label="Again" />}
              >
                <EmptyState
                  title="Nothing here"
                  description="Yet"
                  action={{ label: 'Try', onPress: () => undefined }}
                />
              </Card>
            </ThemeScope>
          </>
        )}
      />
    </DetailThemeContext.Provider>
  );
}

mount(App);
