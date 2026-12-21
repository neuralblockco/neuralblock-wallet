import type { NbtApi } from '../shared/ipc';

declare global {
  interface Window {
    nbt: NbtApi;
  }
}
export {};
