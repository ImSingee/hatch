import { APP_NAME_MAX_LENGTH } from './app-identity';

const SUFFIX = ' (test)';

/**
 * The name a test App shows, so that it is told apart wherever only an App's
 * name is: lists, windows, notifications and older native clients.
 */
export function testAppName(name: string): string {
  const room = APP_NAME_MAX_LENGTH - SUFFIX.length;
  return [...name].slice(0, room).join('').trimEnd() + SUFFIX;
}
