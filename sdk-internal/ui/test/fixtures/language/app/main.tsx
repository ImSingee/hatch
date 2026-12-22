import { Button, Stack, Text, mount } from '@hatch/ui';
import { host, locale } from 'nsh';
import { addTranslations, setLocale, t } from 'nsh/i18n';

function App() {
  return (
    <Stack>
      <Text>{t('hello')}</Text>
      <Text>{`in ${locale()}`}</Text>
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
