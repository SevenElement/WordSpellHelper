import { createIndexedDbApp } from '../../src/modules/local-app';
import type { LocalAppOptions } from '../../src/modules/local-app';

declare global {
  interface Window {
    __localApp?: ReturnType<typeof createIndexedDbApp>;
    __makeLocalApp(options: Omit<LocalAppOptions, 'indexedDB'> & { useIndexedDb?: boolean }): Promise<unknown>;
    __callLocalApp(method: string, ...args: unknown[]): Promise<unknown>;
  }
}

window.__makeLocalApp = async options => {
  const { useIndexedDb = true, ...appOptions } = options;
  const app = createIndexedDbApp({ ...appOptions, indexedDB: useIndexedDb ? window.indexedDB : null });
  window.__localApp = app;
  return app.open();
};
window.__callLocalApp = async (method, ...args) => {
  if (!window.__localApp) throw new Error('LocalApp has not been created');
  const callable = (window.__localApp as unknown as Record<string, (...values: unknown[]) => Promise<unknown>>)[method];
  if (typeof callable !== 'function') throw new Error(`Missing LocalApp method ${method}`);
  return callable(...args);
};
