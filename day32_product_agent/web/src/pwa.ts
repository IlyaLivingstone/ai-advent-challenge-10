import { useEffect, useState } from 'react';
import { localIdle } from './data';

type Install = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvent: Install | undefined;
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installEvent = event as Install; window.dispatchEvent(new Event('brain-install')); });
window.addEventListener('appinstalled', () => { installEvent = undefined; window.dispatchEvent(new Event('brain-install')); });
export function usePwa() {
  const [waiting, setWaiting] = useState<ServiceWorker>();
  const [canInstall, setCanInstall] = useState(Boolean(installEvent));
  const [installed, setInstalled] = useState(matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone);
  useEffect(() => {
    const onPrompt = () => setCanInstall(Boolean(installEvent));
    const onInstalled = () => setInstalled(true);
    addEventListener('brain-install', onPrompt); addEventListener('appinstalled', onInstalled);
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return () => { removeEventListener('brain-install', onPrompt); removeEventListener('appinstalled', onInstalled); };
    let registration: ServiceWorkerRegistration | undefined;
    let active = true;
    const check = () => {
      if (registration?.waiting && navigator.serviceWorker.controller) setWaiting(registration.waiting);
      registration?.installing?.addEventListener('statechange', onState, { once: false });
    };
    const onState = () => { if (active && registration?.waiting && navigator.serviceWorker.controller) setWaiting(registration.waiting); };
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
      if (!active) return;
      registration = reg; registration.addEventListener('updatefound', check); check();
    }).catch(() => undefined);
    const onVisible = () => { if (!document.hidden) void registration?.update().catch(() => undefined); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; registration?.removeEventListener('updatefound', check); document.removeEventListener('visibilitychange', onVisible); removeEventListener('brain-install', onPrompt); removeEventListener('appinstalled', onInstalled); };
  }, []);
  return {
    canInstall, installed, waiting,
    install: async () => {
      const event = installEvent;
      if (!event) return;
      try { await event.prompt(); if ((await event.userChoice).outcome === 'accepted') setInstalled(true); }
      finally { installEvent = undefined; setCanInstall(false); }
    },
    update: async () => {
      if (!waiting) return;
      await localIdle();
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        void localIdle().then(() => location.reload()).catch(() => setWaiting(undefined));
      }, { once: true });
      waiting.postMessage('ACTIVATE_UPDATE');
    },
  };
}
