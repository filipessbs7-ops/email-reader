const { contextBridge, ipcRenderer } = require('electron');

// Expõe apenas APIs seguras e explícitas para o renderer
contextBridge.exposeInMainWorld('electronAPI', {
  // Retorna o token de autenticação gerado pelo processo principal
  getApiToken: () => ipcRenderer.invoke('get-api-token')
});
