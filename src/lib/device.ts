interface NativeBridge {
  postMessage: (message: string) => void;
  onmessage: ((event: MessageEvent<string>) => void) | null;
}

declare global {
  interface Window {
    nomadspaceNative?: NativeBridge;
    nomadspaceBack?: () => boolean;
  }
}

export const isNative = typeof window !== 'undefined' && Boolean(window.nomadspaceNative);
let androidAuthRedirect = 'safarnama://auth-callback';
let androidVersion: { versionName: string; versionCode: number } | undefined;
export const getAndroidAuthRedirect = () => androidAuthRedirect;
export const getAndroidVersion = () => androidVersion;

type NativeAction =
  | { action: 'ready' }
  | { action: 'share'; title: string; text: string }
  | { action: 'copy'; text: string }
  | { action: 'exportItinerary'; filename: string; itinerary: object }
  | { action: 'exportCalendar'; text: string }
  | { action: 'printJourney' }
  | { action: 'openAuth'; url: string };

const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();

export function nativeAction(request: NativeAction): Promise<void> {
  const bridge = window.nomadspaceNative;
  if (!bridge) return Promise.reject(new Error('Android integration is unavailable'));

  bridge.onmessage = event => {
    try {
      const result = JSON.parse(event.data);
      const call = pending.get(result.id);
      if (!call) return;
      pending.delete(result.id);
      if (typeof result.authRedirect === 'string' && /^safarnama(-preview)?:\/\/auth-callback$/.test(result.authRedirect)) {
        androidAuthRedirect = result.authRedirect;
      }
      if (typeof result.versionName === 'string' && Number.isInteger(result.versionCode)) {
        androidVersion = { versionName: result.versionName, versionCode: result.versionCode };
        window.dispatchEvent(new Event('nomadspace:version'));
      }
      if (result.ok) call.resolve();
      else call.reject(new Error(result.error || 'The action could not be completed'));
    } catch {
      // Ignore malformed responses.
    }
  };

  return new Promise<void>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error('The Android action timed out'));
    }, request.action === 'exportItinerary' || request.action === 'exportCalendar' ? 300_000 : 10_000);
    pending.set(id, {
      resolve: () => { window.clearTimeout(timer); resolve(); },
      reject: error => { window.clearTimeout(timer); reject(error); },
    });
    try {
      bridge.postMessage(JSON.stringify({ ...request, id }));
    } catch (error) {
      pending.delete(id);
      window.clearTimeout(timer);
      reject(error);
    }
  });
}
