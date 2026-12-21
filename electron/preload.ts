import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('reelnodeDesktop', {
  platform: process.platform,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  saveSecrets: (cfg: Record<string, string>) => ipcRenderer.invoke('secrets:save', cfg),
  getSecretStatus: () => ipcRenderer.invoke('secrets:status'),
  aiRequest: (req: { url: string; method?: string; body?: unknown; provider?: 'gemini' | 'openai' }) =>
    ipcRenderer.invoke('ai:request', req),
  saveProjectAtomic: (filePath: string, content: string) =>
    ipcRenderer.invoke('project:saveAtomic', filePath, content),
  saveProjectDialog: (content: string, defaultName?: string) =>
    ipcRenderer.invoke('project:saveDialog', content, defaultName),
  openProjectDialog: () => ipcRenderer.invoke('project:openDialog'),
  renderMp4: (args: string[], outputPath: string) =>
    ipcRenderer.invoke('export:renderMp4', args, outputPath),
});
