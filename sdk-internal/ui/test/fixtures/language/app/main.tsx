import { Button, Stack, Text, mount } from '@hatch/ui';
import { addTranslations, setLocale, t } from 'nsh/i18n';

function App() {
  return (
    <Stack>
      <Text>{t('hello')}</Text>
      <Button label="English" onPress={() => setLocale('en')} />
      <Button
        label="Traditional"
        onPress={() => {
          addTranslations({ 'zh-TW': { hello: '您好' } });
          setLocale('zh-TW');
        }}
      />
      <Button label="Device" onPress={() => setLocale(null)} />
    </Stack>
  );
}

mount(App);
