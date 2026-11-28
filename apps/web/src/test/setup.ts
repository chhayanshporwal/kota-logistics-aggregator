import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Node 25 ships a partial localStorage global without --localstorage-file; ensure jsdom tests have standard Storage methods
if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem !== 'function') {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: memoryStorage, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, writable: true });
}

afterEach(() => {
  cleanup();
});

// Prevent jsdom "Not implemented: navigation to another Document" noise on <a download> blob clicks
if (typeof HTMLAnchorElement !== 'undefined') {
  HTMLAnchorElement.prototype.click = () => {};
}
