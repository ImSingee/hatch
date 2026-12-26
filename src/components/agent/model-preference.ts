import { useLocalStorage } from '@mantine/hooks';
import { useCallback } from 'react';
import {
  LAST_SELECTED_MODEL_STORAGE_KEY,
  readRememberedModel,
  type RememberedModel,
} from '../../../packages/hatch-platform-ui/app/core/remembered-model';

/**
 * Remembers an explicit picker choice in this browser across chats. Reading
 * the value does not write a fallback, so merely using a model never changes
 * the remembered selection.
 */
export function useLastSelectedModel() {
  const [stored, setStored] = useLocalStorage<RememberedModel | undefined>({
    key: LAST_SELECTED_MODEL_STORAGE_KEY,
    deserialize: readRememberedModel,
  });
  const remember = useCallback(
    (choice: RememberedModel) => setStored(choice),
    [setStored],
  );
  return [stored ?? null, remember] as const;
}
