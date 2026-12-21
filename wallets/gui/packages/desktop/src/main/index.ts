// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Main process entry: hardened BrowserWindow, CSP, navigation lock, user-data layout, the wallet
 * core, service wiring and IPC registration; the embedded node (started at launch, stopped before
 * quitting), the wallets' sync loop, the tray icon, notifications of incoming payments, `neu:`
 * links and NeuralBlock files opened from the operating system.
 */
import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, powerMonitor, session, shell } from 'electron';
import { mkdir } from 'node:fs/promises';
import { formatAmount } from '@neuralblock/gui-core';
import { join } from 'node:path';
import { APP_ID, COPYRIGHT, PRODUCT_NAME, WINDOW_BACKGROUND } from '../shared/brand';
import { migrateUserData } from './migrate';
import { promises as fsp } from 'node:fs';
import { basename } from 'node:path';
import { kindOfFileName } from '../shared/fileKinds';
import { MAX_TEXT_FILE } from '../shared/guards';
import { EVENT_CHANNEL, type NbtEvent } from '../shared/ipc';
import { registerIpc } from './ipc';
import type { Options } from '../shared/options';
import type { NodeView } from '../shared/walletTypes';
import { AppServices } from './services';
import { getCore } from './services/core';
import { setLanguage, tr } from '../shared/i18n';

/** SHA-256 of nb_wasm.wasm, embedded at build time (electron.vite.config.ts). */
declare const __NB_WASM_SHA256__: string;
const WASM_SHA256 = typeof __NB_WASM_SHA256__ === 'string' ? __NB_WASM_SHA256__ : '';

const isDev = !app.isPackaged;
/** NB_GUI_SMOKE=1: start headless, call window.nbt.app.info() through the real preload bridge, print it and quit (CI smoke test). */
const smoke = process.env['NB_GUI_SMOKE'] === '1';
/** NB_GUI_SHOT=<file.png>: capture the first screen to a PNG and quit (visual check of a build). */
const shot = process.env['NB_GUI_SHOT'] || '';

// NB_GUI_USER_DATA (absolute path) replaces the whole user-data directory (a fresh start, or an isolated profile).
// The name everywhere the system shows one (menus, About, notifications, the user-data folder), set first.
app.setName(PRODUCT_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
app.setPath('userData', process.env['NB_GUI_USER_DATA'] || userDataFolder());

/**
 * <appData>/NeuralBlock Wallet. When it has no wallet yet, the data of an earlier build's folder (NEU GUI Wallet, …)
 * is copied into it first (src/main/migrate.ts); the earlier folder stays as it was, as a backup.
 */
function userDataFolder(): string {
  // NB_GUI_APP_DATA (tests): another application-data folder, to try the migration on copies.
  const appData = process.env['NB_GUI_APP_DATA'] || app.getPath('appData');
  const target = join(appData, PRODUCT_NAME);
  try {
    migrateUserData(appData, target, undefined, (line) => console.log(line));
  } catch (e) {
    console.error('[migrate] failed; the earlier folder is unchanged:', e);
  }
  return target;
}

/** The application menu with the product's name (macOS shows it as the first menu): About, Hide, Quit. */
function installMenu(): void {
  const mac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(mac
      ? [{
          label: PRODUCT_NAME,
          submenu: [
            { role: 'about', label: `About ${PRODUCT_NAME}` },
            { type: 'separator' },
            { role: 'hide', label: `Hide ${PRODUCT_NAME}` },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit', label: `Quit ${PRODUCT_NAME}` },
          ],
        } satisfies Electron.MenuItemConstructorOptions]
      : [{ label: tr('File'), submenu: [{ role: 'quit', label: `Quit ${PRODUCT_NAME}` }] } satisfies Electron.MenuItemConstructorOptions]),
    { role: 'editMenu' },
    {
      label: tr('View'),
      submenu: [
        ...(isDev ? [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }] as Electron.MenuItemConstructorOptions[] : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  app.setAboutPanelOptions({
    applicationName: PRODUCT_NAME,
    applicationVersion: app.getVersion(),
    copyright: COPYRIGHT,
    iconPath: brandIcon(),
  });
}
app.setAppLogsPath();

app.commandLine.appendSwitch('disable-features', 'Autofill,AutofillServerCommunication');
app.enableSandbox();

const PRODUCTION_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; media-src 'none'; worker-src 'none'";
const DEV_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://localhost:* http://localhost:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

let win: BrowserWindow | null = null;
/** Files the operating system asked the app to open (`.neupay`, `.neutreasury`, `.neuwallet`), until the window can take them. */
const openedFiles: string[] = [];
let rendererReady = false;

/** `neu:` links the operating system opened the app with, until the window can take them. */
const openedUris: string[] = [];
let tray: Tray | null = null;
let quitting = false;
let nodeStopped = false;

/** Paths among command-line arguments that carry one of NeuralBlock's extensions (Windows, Linux). */
function filesInArgv(argv: string[]): string[] {
  return argv.slice(1).filter((a) => !a.startsWith('-') && kindOfFileName(a) !== undefined);
}

/** `neu:` links among command-line arguments (Windows, Linux). */
function urisInArgv(argv: string[]): string[] {
  return argv.slice(1).filter((a) => /^neu:/i.test(a) && a.length < 2000);
}

function send(ev: NbtEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send(EVENT_CHANNEL, ev);
}

function deliverUris(): void {
  if (!win || win.isDestroyed() || !rendererReady) return;
  while (openedUris.length) send({ type: 'uri', uri: openedUris.shift()! });
  if (win.isMinimized()) win.restore();
}

function queueUris(uris: string[]): void {
  openedUris.push(...uris);
  deliverUris();
}

// macOS delivers neu: links through this event.
app.on('open-url', (e, url) => {
  e.preventDefault();
  queueUris([url]);
});

/** Hands queued files to the renderer, which imports each through the ordinary, validated IPC calls. */
async function deliverOpenedFiles(): Promise<void> {
  if (!win || win.isDestroyed() || !rendererReady) return;
  while (openedFiles.length) {
    const path = openedFiles.shift()!;
    const kind = kindOfFileName(path);
    if (!kind) continue;
    try {
      const stat = await fsp.stat(path);
      if (stat.size > MAX_TEXT_FILE) throw new Error('the file is larger than any treasury file');
      const ev: NbtEvent = { type: 'file', kind, name: basename(path), text: await fsp.readFile(path, 'utf8') };
      win.webContents.send(EVENT_CHANNEL, ev);
    } catch (e) {
      console.warn(`[open-file] ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

function queueOpenedFiles(paths: string[]): void {
  openedFiles.push(...paths);
  void deliverOpenedFiles();
}

// macOS delivers double-clicked files through this event, possibly before the app is ready.
app.on('open-file', (e, path) => {
  e.preventDefault();
  queueOpenedFiles([path]);
});
let services: AppServices | null = null;
let closeToTray = false;

function showWindow(): void {
  if (!win) win = createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function applyOptions(o: Options): void {
  setLanguage(o.language); // texts the main process shows (dialogs, the tray menu)
  closeToTray = o.closeToTray;
  // Start at login: macOS and Windows (Linux desktops use their own autostart folder; Options says so). Started at
  // login with close-to-tray on, the app stays in the tray (Windows: the --hidden argument; macOS: wasOpenedAtLogin).
  if (process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: o.startOnLogin, ...(process.platform === 'win32' ? { args: ['--hidden'] } : {}) });
  if (!tray) {
    tray = new Tray(trayIcon());
    tray.setToolTip(PRODUCT_NAME);
    tray.on('click', () => showWindow());
  }
  // Rebuilt on every change of the options, so the menu follows the language.
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Show ${PRODUCT_NAME}`, click: () => showWindow() },
      { label: tr('Lock all wallets'), click: () => services?.wallets.lockAll() },
      { type: 'separator' },
      { label: `Quit ${PRODUCT_NAME}`, click: () => app.quit() },
    ]),
  );
}

/** Keeps every wallet of the node's network in step with the node; announces incoming payments. */
function startSyncLoop(s: AppServices): void {
  let running = false;
  const tick = async () => {
    if (running || !s.node.ready()) return;
    running = true;
    try {
      const network = s.node.status().network;
      const notify = (await s.options.get()).notifications;
      for (const w of await s.wallets.list()) {
        if (w.network !== network) continue;
        for (let page = 0; page < 20; page++) {
          const r = await s.wallets.sync(w.id).catch((e: unknown) => {
            console.warn(`[sync] ${w.label}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
          });
          if (!r) break;
          send({ type: 'wallet', id: w.id, height: r.height, tip: r.tip, atTip: r.atTip, incoming: r.incoming });
          if (notify && Notification.isSupported()) {
            for (const t of r.incoming) {
              new Notification({ title: tr('{0}: payment received', { 0: PRODUCT_NAME }), body: `${w.label}: ${formatAmount(BigInt(t.net))} NEU${t.height === undefined ? ' (unconfirmed)' : ''}`, icon: brandIcon() }).show();
            }
          }
          if (r.atTip) break;
        }
      }
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), 5000).unref();
  // The traffic graph: getnettotals every 2 s (Bitcoin-Qt's traffic tab); a node without it is skipped.
  setInterval(() => {
    if (s.node.ready()) void s.traffic.sample(s.node.rpc()).catch(() => undefined);
  }, 2000).unref();
}

/** The tray icon: the NB logo at 16 px with a 32 px representation for Retina and high-DPI screens. */
function trayIcon(): Electron.NativeImage {
  const src = nativeImage.createFromPath(brandIcon());
  const size = process.platform === 'linux' ? 22 : 16;
  const img = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const px = size * scaleFactor;
    img.addRepresentation({ scaleFactor, width: px, height: px, buffer: src.resize({ width: px, height: px, quality: 'best' }).toPNG() });
  }
  return img;
}

/** Started by the system at login with close-to-tray on: the window stays hidden until the tray icon is used. */
function startedHidden(): boolean {
  if (!closeToTray) return false;
  if (process.platform === 'win32') return process.argv.includes('--hidden');
  if (process.platform === 'darwin') return app.getLoginItemSettings().wasOpenedAtLogin === true;
  return false;
}

/** The NB logo: packaged under <resources>/icons (extraResources), in development from branding/. */
function brandIcon(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icons', 'icon.png') : join(app.getAppPath(), 'branding', 'icon.png');
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 920,
    minHeight: 640,
    show: false,
    title: PRODUCT_NAME,
    icon: brandIcon(),
    backgroundColor: WINDOW_BACKGROUND,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: isDev,
    },
  });

  // No navigation, no new windows, no external content.
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== w.webContents.getURL()) e.preventDefault();
  });
  w.webContents.on('will-redirect', (e) => e.preventDefault());
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  w.webContents.session.setPermissionCheckHandler(() => false);

  w.once('ready-to-show', () => {
    // A screenshot needs a window on screen (macOS cannot capture a hidden one): shown without taking focus.
    if (shot) w.showInactive();
    else if (!smoke && !startedHidden()) w.show();
  });
  if (shot) {
    w.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, Number(process.env['NB_GUI_SHOT_DELAY_MS']) || 1500));
        const image = await w.webContents.capturePage();
        const { writeFileSync } = await import('node:fs');
        writeFileSync(shot, image.toPNG());
        console.log(`[shot] ${shot} ${image.getSize().width}x${image.getSize().height}`);
      } catch (e) {
        console.error('[shot] FAILED', e);
        process.exitCode = 1;
      } finally {
        app.quit();
      }
    });
  }
  if (smoke) {
    w.webContents.once('did-finish-load', async () => {
      try {
        const info = (await w.webContents.executeJavaScript('window.nbt.app.info()')) as { coreInterface: number };
        console.log('[smoke] app.info ->', JSON.stringify(info));
        const bad = await w.webContents.executeJavaScript('window.nbt.treasury.get("not-an-id").catch((e) => String(e))');
        console.log('[smoke] bad payload ->', bad);
        if (!String(bad).includes('bad-payload')) throw new Error('a bad payload was not refused');
        console.log('[smoke] OK');
      } catch (e) {
        console.error('[smoke] FAILED', e);
        process.exitCode = 1;
      } finally {
        app.quit();
      }
    });
  }
  // Files and links wait until the renderer says it listens (app.rendererReady, after it subscribed to events).
  w.webContents.on('did-start-loading', () => {
    rendererReady = false;
  });
  // Close to the tray: the window hides and the node and the wallets keep running.
  w.on('close', (e) => {
    if (quitting || !tray || !closeToTray) return;
    e.preventDefault();
    w.hide();
  });
  w.on('closed', () => {
    win = null;
    rendererReady = false;
  });

  // NB_GUI_SHOT_ROUTE=<route> (with NB_GUI_SHOT): open that tool drawer first, to check a screen's look.
  const hash = shot && process.env['NB_GUI_SHOT_ROUTE'] ? `route=${encodeURIComponent(process.env['NB_GUI_SHOT_ROUTE'])}` : '';
  if (isDev && process.env['ELECTRON_RENDERER_URL']) void w.loadURL(process.env['ELECTRON_RENDERER_URL'] + (hash ? `#${hash}` : ''));
  else void w.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : {});
  return w;
}

function installCsp(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    const csp = isDev && process.env['ELECTRON_RENDERER_URL'] ? DEV_CSP : PRODUCTION_CSP;
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
  // Nothing in the renderer may reach the network: the chain API is called from the main process only.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    const devServer = isDev && !!process.env['ELECTRON_RENDERER_URL'] && /^(https?|ws):\/\/(localhost|127\.0\.0\.1):\d+/.test(u);
    cb({ cancel: !(u.startsWith('file://') || u.startsWith('devtools://') || devServer) });
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    queueOpenedFiles(filesInArgv(argv));
    queueUris(urisInArgv(argv));
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    installCsp();
    queueOpenedFiles(filesInArgv(process.argv));
    queueUris(urisInArgv(process.argv));
    // neu: payment links open in this app (registered for the packaged app by electron-builder too).
    if (!isDev) app.setAsDefaultProtocolClient('neu');
    installMenu();
    // The Dock shows the NB logo (the packaged app's .icns already does; a development run would show Electron's).
    if (process.platform === 'darwin' && app.dock) {
      const dock = nativeImage.createFromPath(brandIcon());
      if (!dock.isEmpty()) app.dock.setIcon(dock);
    }
    const location = { packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() };
    services = new AppServices({
      userDataDir: app.getPath('userData'),
      productName: PRODUCT_NAME,
      version: app.getVersion(),
      devMode: isDev,
      core: async () => (await getCore(location, WASM_SHA256)).core,
      coreSha256: WASM_SHA256,
      location,
    });
    try {
      await services.init();
      const c = await getCore(location, WASM_SHA256);
      console.info(`[startup] wallet core ${c.path} sha256 ${c.sha256} (matches the build)`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[startup] ${PRODUCT_NAME} cannot start: ${msg}`);
      if (!smoke && !shot) dialog.showErrorBox(tr('{0} cannot start', { 0: PRODUCT_NAME }), tr('{0}\n\nThe installation is incomplete or altered. Reinstall the application from a verified release.', { 0: msg }));
      app.exit(1);
      return;
    }
    const s = services;
    registerIpc(services, () => win, {
      version: app.getVersion(),
      optionsChanged: (o) => applyOptions(o),
      // Only the main window's own frame reaches the handlers (ipc.ts checks the sender).
      rendererReady: () => {
        if (!win || win.isDestroyed()) return;
        rendererReady = true;
        void deliverOpenedFiles();
        deliverUris();
      },
      showFolder: async (dir) => {
        await mkdir(dir, { recursive: true });
        const failure = await shell.openPath(dir);
        if (failure) throw new Error('the folder could not be opened');
      },
    });
    services.session.onEvent((ev) => send(ev));
    services.wallets.onLockChange((id, unlocked, reason) => send({ type: 'walletLock', id, unlocked, ...(reason ? { reason } : {}) }));
    services.node.on('status', (view: NodeView) => send({ type: 'node', view }));
    if (!smoke && !shot) {
      applyOptions(await services.options.get());
      void services.node.start().catch((e: unknown) => console.error(`[node] ${e instanceof Error ? e.message : String(e)}`));
      startSyncLoop(services);
    }
    powerMonitor.on('lock-screen', () => s.wallets.lockAll());
    powerMonitor.on('suspend', () => s.wallets.lockAll());
    powerMonitor.on('lock-screen', () => s.session.lockForSystemEvent('lock-screen'));
    powerMonitor.on('suspend', () => s.session.lockForSystemEvent('suspend'));
    powerMonitor.on('shutdown', () => s.session.lockForSystemEvent('shutdown'));
    win = createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) win = createWindow();
    });
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e, url) => {
      if (!url.startsWith('file://') && !(isDev && /^https?:\/\/(localhost|127\.0\.0\.1):\d+/.test(url))) e.preventDefault();
    });
  });

  app.on('window-all-closed', () => {
    services?.session.lock();
    if (process.platform !== 'darwin' && !closeToTray) app.quit();
  });

  // SIGTERM and SIGINT (a terminal's Ctrl-C, `kill`, a session ending) quit like the Quit menu: the embedded node is
  // stopped first, whatever close-to-tray says.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      console.log(`[quit] ${sig}: stopping the node, then quitting`);
      quitting = true;
      app.quit();
    });
  }

  // The embedded node is stopped cleanly (SIGTERM, then a grace period) before the app exits.
  app.on('before-quit', (e) => {
    quitting = true;
    if (nodeStopped || !services) {
      services?.dispose();
      return;
    }
    e.preventDefault();
    const s = services;
    void s.node
      .stop()
      .catch(() => undefined)
      .finally(() => {
        nodeStopped = true;
        s.dispose();
        app.quit();
      });
  });
}
