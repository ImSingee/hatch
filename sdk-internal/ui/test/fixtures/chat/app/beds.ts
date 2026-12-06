/** Invented beds, loaded six at a time up to twelve. */
import { signal } from '@hatch/ui';

export function createBeds() {
  const count = signal(0);
  const loading = signal(false);
  const items = () =>
    Array.from({ length: count() }, (_, index) => `Bed ${index}`);
  const more = () => {
    if (count() >= 12) return;
    loading.set(true);
    setTimeout(() => {
      count.set(count() + 6);
      loading.set(false);
    }, 20);
  };
  return { items, loading, more };
}
