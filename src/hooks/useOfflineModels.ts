import { useCallback, useEffect, useState } from 'react';
import { preloadBackgroundRemoval } from '../services/backgroundRemoval';
import { preloadFaceLandmarker } from '../services/faceLandmarks';
import { getElectronDesktopBridge } from '../utils/runtimeAssets';

export type OfflineCacheState = 'idle' | 'caching' | 'ready' | 'error';

const STORAGE_KEY = 'usvisa_offline_models_cached_v1';

export function useOfflineModels() {
  const isBundledElectron = getElectronDesktopBridge() !== null;

  const [cacheState, setCacheState] = useState<OfflineCacheState>(() => {
    if (isBundledElectron) return 'ready';
    try {
      return localStorage.getItem(STORAGE_KEY) === 'true' ? 'ready' : 'idle';
    } catch {
      return 'idle';
    }
  });
  const [progressText, setProgressText] = useState('');
  const [swReady, setSwReady] = useState(isBundledElectron);

  useEffect(() => {
    if (isBundledElectron) {
      setSwReady(true);
      return;
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(() => setSwReady(true))
        .catch(() => setSwReady(false));
    }
  }, [isBundledElectron]);

  const cacheModelsForOffline = useCallback(async () => {
    if (isBundledElectron || cacheState === 'caching') return;
    setCacheState('caching');
    setProgressText('Caching Vision Transformer...');

    try {
      await preloadBackgroundRemoval((msg) => setProgressText(msg));
      setProgressText('Caching Face Landmarker...');
      await preloadFaceLandmarker();

      try {
        localStorage.setItem(STORAGE_KEY, 'true');
      } catch {
        // Ignore storage errors
      }
      setCacheState('ready');
      setProgressText('All AI models cached for offline use');
    } catch (err) {
      console.warn('Offline model pre-cache failed:', err);
      setCacheState('error');
      setProgressText('Model download failed (local matting fallback still works offline)');
    }
  }, [cacheState, isBundledElectron]);

  const markReady = useCallback(() => {
    try {
      localStorage.setItem(STORAGE_KEY, 'true');
    } catch {
      // Ignore
    }
    setCacheState('ready');
  }, []);

  return {
    cacheState,
    progressText,
    swReady,
    isBundledElectron,
    cacheModelsForOffline,
    markReady,
  };
}
