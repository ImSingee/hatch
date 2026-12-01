import { describe, expect, it, vi } from 'vitest';
import { appBack, type AppBack } from './app-back';

function back(overrides: Partial<AppBack>) {
  const leave = vi.fn<() => void>();
  const askApp = vi.fn<(appId: string) => Promise<boolean>>(async () => false);
  const options: AppBack = {
    nativeId: 'garden',
    askApp,
    isFocused: () => true,
    canLeave: () => true,
    leave,
    ...overrides,
  };
  return { options, leave: options.leave as typeof leave, askApp };
}

describe('appBack', () => {
  it('lets a native App go back a page instead of leaving', async () => {
    const { options, leave } = back({ askApp: async () => true });
    await appBack(options);
    expect(leave).not.toHaveBeenCalled();
  });

  it('leaves once the native App has no page to go back to', async () => {
    const { options, leave, askApp } = back({});
    await appBack(options);
    expect(askApp).toHaveBeenCalledWith('garden');
    expect(leave).toHaveBeenCalledOnce();
  });

  it('stays when the screen lost focus before the App answered', async () => {
    const { options, leave } = back({ isFocused: () => false });
    await appBack(options);
    expect(leave).not.toHaveBeenCalled();
  });

  it('stays when there is no screen to return to', async () => {
    const { options, leave } = back({ canLeave: () => false });
    await appBack(options);
    expect(leave).not.toHaveBeenCalled();
  });

  it('leaves a web App at once, without asking a native App', async () => {
    const { options, leave, askApp } = back({ nativeId: null });
    await appBack(options);
    expect(askApp).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalledOnce();
  });
});
