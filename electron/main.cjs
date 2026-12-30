const { app, BrowserWindow, dialog, ipcMain, utilityProcess } = require('electron');
const path = require('path');
const crypto = require('crypto');

// `electron . --dev` usa o Vite; sem isso (ou instalado) usa os arquivos de dist/.
const isDev = !app.isPackaged && process.argv.includes('--dev');
const SERVER_TIMEOUT_MS = 15000;

let mainWindow = null;
let serverProcess = null;
let quitting = false;

// Token único por sessão: vai ao servidor por env e à tela por IPC
const API_TOKEN = crypto.randomBytes(32).toString('hex');

// Roda o servidor com o Node que já vem no Electron. Assim o programa instalado
// funciona sem Node no PC e consegue ler o server.js de dentro do app.asar.
function startServer() {
  return new Promise((resolve, reject) => {
    let errors = '';
    const timer = setTimeout(() => reject(new Error('O servidor interno não respondeu.')), SERVER_TIMEOUT_MS);

    serverProcess = utilityProcess.fork(path.join(__dirname, '../server.js'), [], {
      stdio: 'pipe',
      serviceName: 'Email Reader 77 - servidor',
      env: { ...process.env, NODE_ENV: isDev ? 'development' : 'production', API_TOKEN, PORT: '3001' }
    });

    serverProcess.stdout.on('data', (d) => process.stdout.write(`[Server] ${d}`));
    serverProcess.stderr.on('data', (d) => {
      errors = (errors + d).slice(-1500);
      process.stderr.write(`[Server Error] ${d}`);
    });
    serverProcess.on('message', (msg) => {
      if (msg?.type === 'ready') { clearTimeout(timer); resolve(); }
    });
    serverProcess.on('exit', (code) => {
      clearTimeout(timer);
      serverProcess = null;
      reject(new Error(errors || `Servidor encerrado (código ${code}).`));
      if (mainWindow && !quitting) {
        dialog.showErrorBox('Email Reader 77 Pro', 'O servidor interno parou. Feche e abra o programa de novo.');
      }
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs')
    },
    backgroundColor: '#0f172a',
    title: 'Email Reader 77 Pro'
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => { mainWindow = null; });
}

ipcMain.handle('get-api-token', () => API_TOKEN);

// Duas cópias abertas disputariam a mesma porta
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    try {
      await startServer();
    } catch (err) {
      const portaOcupada = err.message.includes('EADDRINUSE');
      dialog.showErrorBox(
        'Email Reader 77 Pro',
        portaOcupada ? 'A porta 3001 já está em uso por outro programa. Feche-o e tente de novo.' : err.message
      );
      app.quit();
      return;
    }
    createWindow();
  });
}

app.on('window-all-closed', () => app.quit());

app.on('before-quit', () => {
  quitting = true;
  serverProcess?.kill();
});
