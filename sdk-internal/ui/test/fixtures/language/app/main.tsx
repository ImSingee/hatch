import { Button, Stack, Text, mount } from '@hatch/ui';
import { host, locale } from 'nsh';
import { addTranslations, setLocale, t } from 'nsh/i18n';

const month = () =>
  new Intl.DateTimeFormat(locale(), {
    day: 'numeric',
    month: 'long',
  }).format(new Date(2026, 11, 22));

function App() {
  return (
    <Stack>
      <Text>{t('hello')}</Text>
      <Text>{`in ${locale()}`}</Text>
      <Text>{month()}</Text>
      <Button label="English" onPress={() => setLocale('en')} />
      <Button
        label="Traditional"
        onPress={() => {
          addTranslations({ 'zh-TW': { hello: '您好' } });
          setLocale('zh-TW');
        }}
      />
      <Button label="American" onPress={() => setLocale('en-US')} />
      <Button label="Simplified" onPress={() => setLocale('zh-Hans-CN')} />
      <Button label="Device" onPress={() => setLocale(null)} />
    </Stack>
  );
}

if (host.params.saved) setLocale(String(host.params.saved));
mount(App);
