const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('path');
const https = require('https');

const isMac = process.platform === 'darwin';
// Windows builds install updates themselves; macOS builds are unsigned, which
// the Mac updater refuses, so they only get a "new version" banner.
const useAutoUpdater = process.platform === 'win32' && app.isPackaged;
const RELEASES_PAGE = 'https://github.com/gabrielsim/bible-overlay/releases';
const LATEST_RELEASE_API = 'https://api.github.com/repos/gabrielsim/bible-overlay/releases/latest';
let controllerWin = null;
let displayWin = null;
let releaseUrl = RELEASES_PAGE;

function createWindows() {
  const displays = screen.getAllDisplays();
  const primaryDisplay = screen.getPrimaryDisplay();

  // Find secondary display (projector) if available
  const secondaryDisplay = displays.find(d => d.id !== primaryDisplay.id) || primaryDisplay;

  // ── Controller Window ─────────────────────────────────────────────────────
  const workArea = primaryDisplay.workArea;
  controllerWin = new BrowserWindow({
    x: workArea.x,
    y: workArea.y,
    width: 500,
    height: workArea.height,
    minWidth: 420,
    minHeight: 600,
    title: 'Bible Overlay — Controller',
    backgroundColor: '#0d0d1a',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  controllerWin.loadFile(path.join(__dirname, 'controller.html'));
  controllerWin.on('closed', () => {
    controllerWin = null;
    if (displayWin) displayWin.close();
    if (flyoutWin) flyoutWin.close();
  });

  // ── Display Window ────────────────────────────────────────────────────────
  // On macOS, we use a vibrancy-free transparent window.
  // 'screen-saver' level on mac puts it above everything including fullscreen apps.
  displayWin = new BrowserWindow({
    x: secondaryDisplay.bounds.x,
    y: secondaryDisplay.bounds.y,
    width: secondaryDisplay.bounds.width,
    height: secondaryDisplay.bounds.height,
    title: 'Bible Overlay — Display',
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    // macOS: allow window to appear over fullscreen spaces
    ...(isMac && { type: 'panel' }),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  displayWin.loadFile(path.join(__dirname, 'display.html'));
  displayWin.setIgnoreMouseEvents(true);

  // Use 'screen-saver' level — works on both Windows and macOS
  displayWin.setAlwaysOnTop(true, 'screen-saver');

  // macOS: make it appear on all Spaces/desktops
  if (isMac) {
    displayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  displayWin.on('closed', () => {
    displayWin = null;
  });

  createFlyout();
  // The flyout sits against the controller's edge, so hide it when the window changes
  for (const ev of ['move', 'resize', 'minimize', 'hide']) controllerWin.on(ev, hideFlyout);
}

// ── IPC handlers — relay messages from controller to display ─────────────────
ipcMain.on('overlay-command', (event, msg) => {
  if (!displayWin) return;

  switch (msg.type) {
    case 'verse':
    case 'show':
    case 'hide':
    case 'clear':
    case 'size':
    case 'font':
    case 'bold':
    case 'position':
      displayWin.webContents.send('overlay-command', msg);
      break;

    case 'move-display': {
      // User picked a different screen for the display window
      const displays = screen.getAllDisplays();
      const target = displays.find(d => d.id === msg.displayId);
      if (target && displayWin) {
        displayWin.setBounds({
          x: target.bounds.x,
          y: target.bounds.y,
          width: target.bounds.width,
          height: target.bounds.height,
        });
      }
      break;
    }
  }
});

// ── Verse flyout ──────────────────────────────────────────────────────────────
// A small borderless window just outside the controller's right edge. While the
// operator holds the pointer on a cut-off verse, it carries on that verse's text
// in the row's own colours, so the sentence reads straight across the edge.
let flyoutWin = null;
let flyoutId = 0; // bumped on every show/hide, so a late measurement is ignored
let flyoutRow = null; // the hovered row's position, for placing the flyout
const FLYOUT_MAX_WIDTH = 380;
const FLYOUT_MIN_ROOM = 160; // with less space beside the controller, don't show it
const FLYOUT_SHADOW = { right: 14, bottom: 20 }; // transparent margin for the shadow

function createFlyout() {
  flyoutWin = new BrowserWindow({
    width: FLYOUT_MAX_WIDTH,
    height: 200,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    // macOS rounds borderless windows' corners; square ones meet the row seamlessly
    roundedCorners: false,
    alwaysOnTop: true,
    ...(isMac && { type: 'panel' }),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  // Never catches the pointer, and stays above other apps (e.g. PowerPoint)
  flyoutWin.setIgnoreMouseEvents(true);
  flyoutWin.setAlwaysOnTop(true, 'floating');
  flyoutWin.loadFile(path.join(__dirname, 'flyout.html'));
  flyoutWin.on('closed', () => {
    flyoutWin = null;
  });
}

function hideFlyout() {
  flyoutId++;
  flyoutRow = null;
  if (flyoutWin && flyoutWin.isVisible()) flyoutWin.hide();
}

// The controller's screen and content area. The flyout stays on that screen,
// so it can never spill onto the projector.
function controllerArea() {
  const bounds = controllerWin.getContentBounds();
  return { bounds, workArea: screen.getDisplayMatching(bounds).workArea };
}

// Controller asks to show the rest of a verse. Returns false when there isn't
// room beside the window, so the controller leaves the row as it was.
ipcMain.handle('flyout-show', (event, row) => {
  if (!flyoutWin || !controllerWin || event.sender !== controllerWin.webContents) return false;
  const { bounds, workArea } = controllerArea();
  const room = workArea.x + workArea.width - (bounds.x + bounds.width) - FLYOUT_SHADOW.right;
  if (room < FLYOUT_MIN_ROOM) return false;
  flyoutId++;
  flyoutRow = row;
  flyoutWin.webContents.send('flyout-content', {
    id: flyoutId,
    text: String(row.text),
    active: !!row.active,
    maxWidth: Math.min(FLYOUT_MAX_WIDTH, room),
    rowHeight: row.height,
    padTop: row.padTop,
    padBottom: row.padBottom,
  });
  return true;
});

// The flyout page has laid out the text: size the window to it and show it
ipcMain.on('flyout-measured', (event, m) => {
  if (!flyoutWin || event.sender !== flyoutWin.webContents) return;
  if (m.id !== flyoutId || !flyoutRow || !controllerWin) return;
  const { bounds, workArea } = controllerArea();
  const width = m.width + FLYOUT_SHADOW.right;
  const height = m.height + FLYOUT_SHADOW.bottom;
  const top = bounds.y + Math.round(flyoutRow.top);
  const y = Math.max(workArea.y, Math.min(top, workArea.y + workArea.height - m.height));
  flyoutWin.setBounds({ x: bounds.x + bounds.width, y, width, height });
  flyoutWin.showInactive();
});

ipcMain.on('flyout-hide', hideFlyout);

// Let controller query available screens
ipcMain.handle('get-displays', () => {
  return screen.getAllDisplays().map(d => ({
    id: d.id,
    label: `Display ${d.id} (${d.bounds.width}x${d.bounds.height})`,
    bounds: d.bounds,
    isPrimary: d.id === screen.getPrimaryDisplay().id,
  }));
});

// Update actions are only accepted from the controller window, not the display.
const fromController = (event) => controllerWin && event.sender === controllerWin.webContents;

// Open the latest release page in the user's default browser
ipcMain.on('open-releases-page', (event) => {
  if (!fromController(event)) return;
  shell.openExternal(releaseUrl);
});

// Restart now and install an update that has already downloaded (Windows)
ipcMain.on('install-update', (event) => {
  if (!useAutoUpdater || !fromController(event)) return;
  // isSilent: no installer UI; isForceRunAfter: relaunch the app afterwards
  require('electron-updater').autoUpdater.quitAndInstall(true, true);
});

// ── Update check ──────────────────────────────────────────────────────────────
// Send to the controller once its page has loaded, so the message can't arrive
// before controller.html has registered its listener.
function notifyController(channel, payload) {
  if (!controllerWin) return;
  const wc = controllerWin.webContents;
  if (wc.isLoading()) {
    wc.once('did-finish-load', () => wc.send(channel, payload));
  } else {
    wc.send(channel, payload);
  }
}

// Windows: download in the background; install only when the operator clicks
// "Restart now". Not on quit: a silent install running while someone closes and
// quickly reopens the app between service segments could break the relaunch.
function startAutoUpdater() {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('update-downloaded', (info) => {
    notifyController('update-downloaded', { version: info.version });
  });
  // Network failures are non-fatal — the check runs again next launch.
  autoUpdater.on('error', (err) => console.error('Auto-update failed:', err?.message || err));
  autoUpdater.checkForUpdates().catch(() => {});
}

// Compare two semver strings (e.g. "1.4.0"). Returns true if `latest` > `current`.
function isNewerVersion(latest, current) {
  const a = latest.split('.').map(n => parseInt(n, 10) || 0);
  const b = current.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

// The installer this platform's users download from a release page.
const INSTALLER_EXT = { darwin: '.dmg', win32: '.exe' }[process.platform];

// macOS (and unpackaged dev runs): ask GitHub for the latest release and show
// a banner linking to it. CI attaches installers minutes after the release is
// published (or never, if a build fails), so only announce a release once this
// platform's installer is on it.
function checkForUpdates() {
  const req = https.get(
    LATEST_RELEASE_API,
    { headers: { 'User-Agent': 'bible-overlay', Accept: 'application/vnd.github+json' } },
    (res) => {
      if (res.statusCode !== 200) {
        res.resume(); // discard data
        return;
      }
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          const release = JSON.parse(body);
          const latest = String(release.tag_name || '').replace(/^v/, '');
          const assets = Array.isArray(release.assets) ? release.assets : [];
          const hasInstaller = INSTALLER_EXT
            ? assets.some((a) => String(a.name || '').toLowerCase().endsWith(INSTALLER_EXT))
            : assets.length > 0;
          if (latest && hasInstaller && isNewerVersion(latest, app.getVersion())) {
            // Only ever open pages on this repo, whatever the API returned.
            const url = String(release.html_url || '');
            releaseUrl = url.startsWith(RELEASES_PAGE + '/') ? url : RELEASES_PAGE;
            notifyController('update-available', { version: latest });
          }
        } catch (_) {
          // ignore malformed responses
        }
      });
    }
  );
  // Network failures are non-fatal — silently skip the check.
  req.on('error', () => {});
  req.setTimeout(8000, () => req.destroy());
}

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  if (isMac) app.dock.show();
  createWindows();
  if (useAutoUpdater) startAutoUpdater();
  else checkForUpdates();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindows();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
