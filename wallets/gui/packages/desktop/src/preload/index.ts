// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Preload: exposes ONLY `window.nbt` (typed NbtApi) through contextBridge. Each method is a thin
 * `ipcRenderer.invoke` to a fixed channel of `CHANNELS` (`section.method` → `api.section.method`);
 * no channel names or ipcRenderer reach the page. Runs sandboxed (CommonJS output), so it imports
 * nothing but `electron` and the shared contract.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, EVENT_CHANNEL, type ChannelKey, type NbtApi, type NbtEvent } from '../shared/ipc';

const api: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
for (const key of Object.keys(CHANNELS) as ChannelKey[]) {
  const [section, method] = key.split('.') as [string, string];
  const channel = CHANNELS[key];
  (api[section] ??= {})[method] = (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
}

const exposed = {
  ...api,
  onEvent(listener: (ev: NbtEvent) => void) {
    const handler = (_e: Electron.IpcRendererEvent, ev: NbtEvent) => listener(ev);
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler);
  },
} as unknown as NbtApi;

contextBridge.exposeInMainWorld('nbt', exposed);
