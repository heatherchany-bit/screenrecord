const { app, BrowserWindow, ipcMain, Tray, Menu, screen } = require('electron');
const path = require('path');
const Store = require('electron-store');
const { mouse, keyboard, Key, Button, Point } = require('@nut-tree-fork/nut-js');
const WebSocket = require('ws');

const store = new Store();
let setupWindow = null;
let streamWindow = null;
let tray = null;
let ws = null;
let currentConfig = null;
let screenSize = { width: 1920, height: 1080 };
let pendingIce = [];

app.whenReady().then(() => {
  screenSize = screen.getPrimaryDisplay().size;
  createTray();
  createSetupWindow();
});

function createSetupWindow() {
  setupWindow = new BrowserWindow({
    width: 500,
    height: 420,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  setupWindow.loadFile('index.html');
  setupWindow.on('close', (e) => {
    if (!app.isQuiting) {
      e.preventDefault();
      setupWindow.hide();
    }
  });
}

function createStreamWindow() {
  streamWindow = new BrowserWindow({
    width: 1,
    height: 1,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false
    }
  });
  streamWindow.loadFile('streaming.html');
}

function createTray() {
  // In production, include a real icon.png in the app
  try {
    tray = new Tray(path.join(__dirname, 'icon.png'));
  } catch {
    tray = new Tray(require('electron').nativeImage.createEmpty());
  }
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Show Setup', click: () => setupWindow.show() },
    { label: 'Quit', click: () => { app.isQuiting = true; app.quit(); } }
  ]);
  tray.setToolTip('Remote Screen Worker');
  tray.setContextMenu(contextMenu);
  updateStatus('Screen Sharing Inactive');
}

function updateStatus(text) {
  if (tray) tray.setToolTip(text);
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.webContents.send('status', text);
  }
}

ipcMain.handle('get-config', () => store.get('config'));
ipcMain.handle('save-config', (e, config) => {
  store.set('config', config);
  return true;
});
ipcMain.handle('start-sharing', async (e, config) => {
  currentConfig = config;
  if (!streamWindow) createStreamWindow();
  await startSignaling(config);
});

async function startSignaling(config) {
  if (ws) ws.close();
  ws = new WebSocket(config.server);

  ws.on('open', () => {
    const workerId = store.get('workerId') || require('crypto').randomUUID();
    store.set('workerId', workerId);
    ws.send(JSON.stringify({
      type: 'auth',
      role: 'worker',
      secret: config.secret,
      name: config.name,
      workerId
    }));
    updateStatus('Connected - Waiting');
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'auth-success') {
      updateStatus('Screen Sharing Active');
    } else if (msg.type === 'request-stream') {
      streamWindow.webContents.send('start-stream', { managerId: msg.managerId, iceServers: ICE_SERVERS });
    } else if (msg.type === 'webrtc-answer' || msg.type === 'ice-candidate') {
      streamWindow.webContents.send('signaling', msg);
    }
  });

  ws.on('close', () => updateStatus('Disconnected'));
  ws.on('error', (err) => {
    updateStatus('Connection Error');
    setupWindow?.webContents.send('error', err.message);
  });
}

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' }
  // { urls: 'turn:yourdomain.com:3478', username: 'turnuser', credential: 'turnpass' }
];

// From streaming renderer
ipcMain.on('send-signaling', (e, msg) => {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
});

ipcMain.on('control-command', (e, cmd) => {
  handleControlCommand(cmd);
});

function handleControlCommand(cmd) {
  try {
    if (cmd.type === 'mouse-move') {
      const x = Math.round(cmd.x * screenSize.width);
      const y = Math.round(cmd.y * screenSize.height);
      mouse.setPosition(new Point(x, y));
    } else if (cmd.type === 'mouse-click') {
      const btn = cmd.button === 0 ? Button.LEFT : (cmd.button === 2 ? Button.RIGHT : Button.MIDDLE);
      if (cmd.action === 'down') mouse.pressButton(btn);
      else mouse.releaseButton(btn);
    } else if (cmd.type === 'scroll') {
      if (cmd.deltaY > 0) mouse.scrollDown(Math.min(5, Math.abs(cmd.deltaY) / 100));
      else mouse.scrollUp(Math.min(5, Math.abs(cmd.deltaY) / 100));
    } else if (cmd.type === 'key') {
      const keyMap = {
        'Enter': Key.Enter, 'Escape': Key.Escape, 'Tab': Key.Tab,
        'Backspace': Key.Backspace, 'Delete': Key.Delete,
        'ArrowUp': Key.Up, 'ArrowDown': Key.Down, 'ArrowLeft': Key.Left, 'ArrowRight': Key.Right,
        ' ': Key.Space, 'Control': Key.LeftControl, 'Shift': Key.LeftShift, 'Alt': Key.LeftAlt,
        'Meta': Key.LeftSuper
      };
      let nutKey = keyMap[cmd.key];
      if (!nutKey && cmd.key.length === 1) nutKey = cmd.key.toUpperCase();
      if (nutKey) {
        if (cmd.action === 'down') keyboard.pressKey(nutKey);
        else keyboard.releaseKey(nutKey);
      }
    }
  } catch (err) {
    console.error('Nut control error:', err);
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  app.isQuiting = true;
});
