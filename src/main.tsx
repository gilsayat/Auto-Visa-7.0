import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { getElectronDesktopBridge } from './utils/runtimeAssets';
import './index.css';
import App from './App';

// Register PWA service worker in web/browser mode; Electron .exe serves all assets locally via app://
if (!getElectronDesktopBridge()) {
  registerSW({
    immediate: true,
    onOfflineReady() {
      // Service worker precache is complete and ready for offline launches
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
