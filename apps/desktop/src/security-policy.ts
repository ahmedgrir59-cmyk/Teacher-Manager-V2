import type { BrowserWindowConstructorOptions } from "electron";

export function secureWindowOptions(preloadPath: string, localApiBaseUrl?: string): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: localApiBaseUrl ? [`--tm-api-base-url=${localApiBaseUrl}`] : []
    }
  };
}
