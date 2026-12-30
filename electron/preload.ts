import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface AiRequestPayload {
  url: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  provider?: 'gemini' | 'openai';
}

export interface RenderMp4Payload {
  inputs: string[];
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
}

contextBridge.exposeInMainWorld('reelnodeDesktop', {
  platform: process.platform,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  saveSecrets: (cfg: Record<string, string>) => ipcRenderer.invoke('secrets:save', cfg),
  getSecretStatus: () => ipcRenderer.invoke('secrets:status'),
  aiRequest: (req: AiRequestPayload) => ipcRenderer.invoke('ai:request', req),
  saveProjectAtomic: (filePath: string, content: string) =>
    ipcRenderer.invoke('project:saveAtomic', filePath, content),
  saveProjectDialog: (content: string, defaultName?: string) =>
    ipcRenderer.invoke('project:saveDialog', content, defaultName),
  openProjectDialog: () => ipcRenderer.invoke('project:openDialog'),
  renderMp4: (req: RenderMp4Payload) => ipcRenderer.invoke('export:renderMp4', req),
});
