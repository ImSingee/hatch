import { MantineProvider } from '@mantine/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { AddPasskeyWindow } from './add-passkey-window';

const mocks = vi.hoisted(() => ({
  addPasskey:
    vi.fn<() => Promise<{ error: { code: string; message: string } | null }>>(),
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock('~auth/client', () => ({
  authClient: { passkey: { addPasskey: mocks.addPasskey } },
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));

const onSwitchAccount = vi.fn<() => Promise<void>>();
const renderWindow = (appOrigin = window.location.origin) =>
  render(
    <MantineProvider>
      <AddPasskeyWindow
        appOrigin={appOrigin}
        account="avery@example.test"
        onSwitchAccount={onSwitchAccount}
      />
    </MantineProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('PublicKeyCredential', {});
});
afterEach(() => vi.unstubAllGlobals());

test('names the account, adds a passkey and leads back', async () => {
  mocks.addPasskey
    .mockResolvedValueOnce({ error: { code: 'NOPE', message: 'No.' } })
    .mockResolvedValueOnce({ error: null });
  const screen = await renderWindow();
  await expect.element(screen.getByText(/avery@example\.test/)).toBeVisible();
  const add = screen.getByRole('button', { name: 'Add passkey' });
  await add.click();
  await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
  await add.click();
  await expect
    .element(screen.getByRole('heading', { name: 'Passkey added' }))
    .toBeVisible();
  await expect
    .element(screen.getByRole('link', { name: 'Back to Account' }))
    .toHaveAttribute('href', '/settings/account');
});

test('says why it cannot where passkeys do not work', async () => {
  const screen = await renderWindow('http://[::1]:3700');
  await expect
    .element(screen.getByRole('button', { name: 'Add passkey' }))
    .toBeDisabled();
  await expect
    .element(screen.getByText(/IP addresses are not supported/))
    .toBeVisible();
});

test('leads to another account, and says so when it cannot', async () => {
  onSwitchAccount
    .mockRejectedValueOnce(new Error('No.'))
    .mockResolvedValueOnce();
  const screen = await renderWindow();
  const other = screen.getByRole('button', { name: 'Use a different account' });
  await other.click();
  await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
  await other.click();
  expect(onSwitchAccount).toHaveBeenCalledTimes(2);
});
