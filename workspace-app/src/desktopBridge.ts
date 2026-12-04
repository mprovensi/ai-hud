// Ponte leve para comandos nativos do shell desktop Tauri 2 (window.__TAURI__.core.invoke).
// Em navegadores comuns (web/iPad/celular), todas as verificações retornam null/false sem erro.

export interface DesktopInfo {
  desktop: boolean;
  platform: string;
  localMachine: string;
  hostname?: string;
  shortcut: string | null;
}

interface TauriCore {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function getTauriInvoke(): TauriCore['invoke'] | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    __TAURI__?: { core?: TauriCore };
    __TAURI_INTERNALS__?: { invoke?: TauriCore['invoke'] };
  };
  if (typeof w.__TAURI__?.core?.invoke === 'function') {
    return w.__TAURI__.core.invoke.bind(w.__TAURI__.core);
  }
  if (typeof w.__TAURI_INTERNALS__?.invoke === 'function') {
    return w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
  }
  return null;
}

export function isTauriDesktop(): boolean {
  return getTauriInvoke() !== null;
}

let cachedInfoPromise: Promise<DesktopInfo | null> | null = null;

export function getDesktopInfo(): Promise<DesktopInfo | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return Promise.resolve(null);
  if (!cachedInfoPromise) {
    cachedInfoPromise = invoke<DesktopInfo>('desktop_info')
      .then((info) => {
        if (info && info.desktop) return info;
        cachedInfoPromise = null;
        return null;
      })
      .catch(() => {
        // Não fixa cache negativo permanente em falhas transitórias de IPC
        cachedInfoPromise = null;
        return null;
      });
  }
  return cachedInfoPromise;
}

function isLoopbackLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const h = (window.location.hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

export function isLocalDesktopMachine(info: DesktopInfo | null, machine?: string): boolean {
  if (!info?.desktop) return false;
  const m = String(machine || '').trim().toLowerCase();
  if (!m) return isLoopbackLocation();
  const local = String(info.localMachine || '').trim().toLowerCase();
  const host = String(info.hostname || '').trim().toLowerCase();
  return (!!local && m === local) || (!!host && m === host);
}

export async function pickFolderNative(initialDir?: string): Promise<{ ok: boolean; path: string; canceled: boolean } | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return invoke<{ ok: boolean; path: string; canceled: boolean }>('pick_folder_native', {
    initialDir: initialDir || null,
  });
}

export async function trashPathNative(cwd: string, relPath: string): Promise<{ ok: boolean; trashed: string }> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Lixeira nativa disponível apenas no app Desktop.');
  return invoke<{ ok: boolean; trashed: string }>('trash_path_native', { cwd, relPath });
}

export async function revealInExplorerNative(cwd: string, relPath?: string): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error('Explorer nativo disponível apenas no app Desktop.');
  return invoke<boolean>('reveal_in_explorer', {
    cwd,
    relPath: relPath || null,
  });
}
