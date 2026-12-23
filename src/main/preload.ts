// Sandboxed preload bridge. This is the ONLY surface the renderer gets:
// no Node APIs, no ipcRenderer, no Electron objects leak through.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppState, VeilApi } from '../shared/types';

const api: VeilApi = {
  getState: () => ipcRenderer.invoke('veil:getState'),
  onState: (cb: (s: AppState) => void) => {
    const listener = (_event: IpcRendererEvent, state: AppState): void => cb(state);
    ipcRenderer.on('veil:state', listener);
    return () => {
      ipcRenderer.removeListener('veil:state', listener);
    };
  },
  navigate: (tabId, input) => ipcRenderer.invoke('veil:navigate', tabId, input),
  newTab: (profileId, url) => ipcRenderer.invoke('veil:newTab', profileId, url),
  closeTab: (tabId) => ipcRenderer.invoke('veil:closeTab', tabId),
  selectTab: (tabId) => ipcRenderer.invoke('veil:selectTab', tabId),
  back: (tabId) => ipcRenderer.invoke('veil:back', tabId),
  forward: (tabId) => ipcRenderer.invoke('veil:forward', tabId),
  reload: (tabId) => ipcRenderer.invoke('veil:reload', tabId),
  stop: (tabId) => ipcRenderer.invoke('veil:stop', tabId),
  createProfile: (name, icon, color) => ipcRenderer.invoke('veil:createProfile', name, icon, color),
  updateProfile: (id, patch) => ipcRenderer.invoke('veil:updateProfile', id, patch),
  deleteProfile: (id) => ipcRenderer.invoke('veil:deleteProfile', id),
  selectProfile: (id) => ipcRenderer.invoke('veil:selectProfile', id),
  setPrivacy: (profileId, privacy) => ipcRenderer.invoke('veil:setPrivacy', profileId, privacy),
  setProxy: (profileId, proxy) => ipcRenderer.invoke('veil:setProxy', profileId, proxy),
  testProxy: (profileId) => ipcRenderer.invoke('veil:testProxy', profileId),
  addBookmark: (tabId) => ipcRenderer.invoke('veil:addBookmark', tabId),
  removeBookmark: (id) => ipcRenderer.invoke('veil:removeBookmark', id),
  clearHistory: (profileId) => ipcRenderer.invoke('veil:clearHistory', profileId),
  clearSiteData: (profileId) => ipcRenderer.invoke('veil:clearSiteData', profileId),
  downloadAction: (id, action) => ipcRenderer.invoke('veil:downloadAction', id, action),
  setTheme: (theme) => ipcRenderer.invoke('veil:setTheme', theme),
  activateLicense: (licenseKey) => ipcRenderer.invoke('veil:activateLicense', licenseKey),
  openExternal: (url) => ipcRenderer.invoke('veil:openExternal', url),
  setChromeHeight: (px) => ipcRenderer.invoke('veil:setChromeHeight', px),
  newWindow: () => ipcRenderer.invoke('veil:newWindow'),
  batchCreateProfiles: (count, prefix, group) =>
    ipcRenderer.invoke('veil:batchCreateProfiles', count, prefix, group),
  duplicateProfile: (id) => ipcRenderer.invoke('veil:duplicateProfile', id),
  exportCookies: (profileId) => ipcRenderer.invoke('veil:exportCookies', profileId),
  importCookies: (profileId, json) => ipcRenderer.invoke('veil:importCookies', profileId, json),
  setApiServer: (enabled) => ipcRenderer.invoke('veil:setApiServer', enabled),
  regenerateFingerprint: (profileId) =>
    ipcRenderer.invoke('veil:regenerateFingerprint', profileId),
};

// Main sends this when the user presses Ctrl/Cmd+L (the shortcut is captured
// in main because focus may be inside a WebContentsView). Re-dispatch as a
// DOM event so the renderer can focus/select the address bar input.
ipcRenderer.on('veil:focusAddress', () => {
  window.dispatchEvent(new CustomEvent('veil:focus-address'));
});

contextBridge.exposeInMainWorld('veil', api);
