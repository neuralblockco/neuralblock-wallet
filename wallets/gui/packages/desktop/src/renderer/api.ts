// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/** Typed access to `window.nbt` with error decoding. The renderer never sees Node or Electron. */
import { decodeError, type IpcErrorShape, type NbtApi } from '../shared/ipc';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function nbt(): NbtApi {
  const api = (window as unknown as { nbt?: NbtApi }).nbt;
  if (!api) throw new ApiError('no-bridge', 'the preload bridge is not available');
  return api;
}

export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const shape: IpcErrorShape = decodeError(msg);
  return new ApiError(shape.code, shape.message);
}

/** Copies text to the clipboard through the main process (the window's own clipboard API is refused). */
export async function copyText(text: string): Promise<void> {
  const api = (window as unknown as { nbt?: NbtApi }).nbt;
  if (api) return api.app.copy({ text });
  await navigator.clipboard.writeText(text);
}

/** Run an API call, normalising errors. */
export async function call<T>(fn: (api: NbtApi) => Promise<T>): Promise<T> {
  try {
    return await fn(nbt());
  } catch (e) {
    throw toApiError(e);
  }
}
