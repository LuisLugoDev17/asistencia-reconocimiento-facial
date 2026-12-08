import './index.css';
import { registerSW } from 'virtual:pwa-register';
import { apiFetch } from './api/client.ts';
import { initOfflineSyncListeners } from './offline/syncManager.ts';
import { mountAdminDashboardPage } from './pages/adminDashboard.ts';
import { mountAdminEmployeesPage } from './pages/adminEmployees.ts';
import { mountAdminLoginPage, type AuthStatusResponse } from './pages/adminLogin.ts';
import { mountAdminReportsPage } from './pages/adminReports.ts';
import { mountKioskPage } from './pages/kiosk.ts';
import {
  getPWAInstallState,
  setupPWAInstallListener,
  subscribePWAInstall,
} from './pwa/installPrompt.ts';

type RouteKey = 'kiosk' | 'admin-jornada' | 'admin-personal' | 'admin-reportes';

const root = document.querySelector<HTMLElement>('#app')!;
let currentRoute: RouteKey = window.location.pathname.startsWith('/admin')
  ? 'admin-jornada'
  : 'kiosk';
let cleanupView: (() => void) | null = null;
let authState: AuthStatusResponse = { initialized: true, authenticated: false, admin: null };
let showIosGuide = false;

registerSW({ immediate: true });
setupPWAInstallListener();
initOfflineSyncListeners();

async function refreshAuthStatus(): Promise<AuthStatusResponse> {
  try {
    authState = await apiFetch<AuthStatusResponse>('/api/auth/status');
  } catch {
    // Offline or server unavailable
  }
  return authState;
}

function navigate(route: RouteKey) {
  currentRoute = route;
  const targetPath = route === 'kiosk' ? '/' : `/${route.replace('-', '/')}`;
  if (window.location.pathname !== targetPath) {
    window.history.pushState(null, '', targetPath);
  }
  void renderApp();
}

function renderHeader(): string {
  const pwa = getPWAInstallState();
  const isAdminRoute = currentRoute !== 'kiosk';

  const navLinks = authState.authenticated
    ? `
      <button type="button" data-nav="kiosk" class="whitespace-nowrap shrink-0 text-sm font-medium ${currentRoute === 'kiosk' ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Marcación</button>
      <button type="button" data-nav="admin-jornada" class="whitespace-nowrap shrink-0 text-sm font-medium ${currentRoute === 'admin-jornada' ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Jornada</button>
      <button type="button" data-nav="admin-personal" class="whitespace-nowrap shrink-0 text-sm font-medium ${currentRoute === 'admin-personal' ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Personal</button>
      <button type="button" data-nav="admin-reportes" class="whitespace-nowrap shrink-0 text-sm font-medium ${currentRoute === 'admin-reportes' ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Reportes</button>
    `
    : `
      <button type="button" data-nav="kiosk" class="whitespace-nowrap shrink-0 text-sm font-medium ${currentRoute === 'kiosk' ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Marcación</button>
      <button type="button" data-nav="admin-jornada" class="whitespace-nowrap shrink-0 text-sm font-medium ${isAdminRoute ? 'text-slate-900 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'}">Administración</button>
    `;

  let primaryAction = '';
  if (authState.authenticated && isAdminRoute) {
    primaryAction = `<button id="btn-logout" type="button" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0">Cerrar sesión</button>`;
  } else if (!pwa.isInstalled && (pwa.isInstallable || pwa.isIOS)) {
    primaryAction = `<button id="btn-install-pwa" type="button" class="min-h-[40px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0">Instalar app</button>`;
  } else {
    primaryAction = `<button type="button" data-nav="${isAdminRoute ? 'kiosk' : 'admin-jornada'}" class="min-h-[40px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0">${isAdminRoute ? 'Ir a reloj' : 'Panel admin'}</button>`;
  }

  return `
    <header class="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
      <div class="mx-auto flex max-w-6xl items-center justify-between gap-8 px-4 py-3 sm:px-6">
        <a href="/" data-nav="kiosk" class="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">Asistencia</a>
        <nav class="flex items-center gap-5 overflow-x-auto">${navLinks}</nav>
        <div class="shrink-0">${primaryAction}</div>
      </div>
    </header>
  `;
}

async function renderApp() {
  if (cleanupView) {
    cleanupView();
    cleanupView = null;
  }

  if (currentRoute !== 'kiosk') {
    await refreshAuthStatus();
  }

  root.innerHTML = `
    <div class="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      ${renderHeader()}
      <main id="page-main" class="flex-1"></main>
      <div id="ios-install-modal" class="${showIosGuide ? '' : 'hidden '}fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
        <div class="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6">
          <h2 class="text-base font-bold text-slate-900">Instalar en iPhone / iPad</h2>
          <p class="mt-2 text-sm text-slate-600">
            1. Toca el botón <strong>Compartir</strong> en Safari.<br/>
            2. Elige <strong>Agregar a pantalla de inicio</strong>.
          </p>
          <button id="btn-close-ios" type="button" class="mt-4 min-h-[44px] w-full rounded-xl bg-slate-900 py-2 text-sm font-semibold text-white">Entendido</button>
        </div>
      </div>
    </div>
  `;

  function wireHeaderEvents() {
    const header = root.querySelector('header');
    if (!header) return;

    header.querySelectorAll<HTMLElement>('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(el.dataset.nav as RouteKey);
      });
    });

    header.querySelector('#btn-logout')?.addEventListener('click', async () => {
      await apiFetch('/api/logout', { method: 'POST' }).catch(() => {});
      authState = { ...authState, authenticated: false, admin: null };
      navigate('kiosk');
    });

    header.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      const pwa = getPWAInstallState();
      if (pwa.isInstallable) {
        await pwa.promptInstall();
      } else if (pwa.isIOS) {
        showIosGuide = true;
        root.querySelector('#ios-install-modal')?.classList.remove('hidden');
      }
    });
  }

  wireHeaderEvents();

  root.querySelector('#btn-close-ios')?.addEventListener('click', () => {
    showIosGuide = false;
    root.querySelector('#ios-install-modal')?.classList.add('hidden');
  });

  const mainEl = root.querySelector<HTMLElement>('#page-main')!;

  if (currentRoute === 'kiosk') {
    cleanupView = mountKioskPage(mainEl);
    return;
  }

  if (!authState.authenticated) {
    mountAdminLoginPage(mainEl, authState, () => {
      void refreshAuthStatus().then(() => renderApp());
    });
    return;
  }

  if (currentRoute === 'admin-jornada') {
    cleanupView = mountAdminDashboardPage(mainEl);
  } else if (currentRoute === 'admin-personal') {
    cleanupView = mountAdminEmployeesPage(mainEl);
  } else if (currentRoute === 'admin-reportes') {
    cleanupView = mountAdminReportsPage(mainEl);
  }
}

subscribePWAInstall(() => {
  const header = root.querySelector('header');
  if (header) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderHeader();
    const nextHeader = wrapper.firstElementChild!;
    header.replaceWith(nextHeader);
    nextHeader.querySelectorAll<HTMLElement>('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(el.dataset.nav as RouteKey);
      });
    });
    nextHeader.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      const pwa = getPWAInstallState();
      if (pwa.isInstallable) {
        await pwa.promptInstall();
      } else if (pwa.isIOS) {
        showIosGuide = true;
        root.querySelector('#ios-install-modal')?.classList.remove('hidden');
      }
    });
  }
});

window.addEventListener('popstate', () => {
  const p = window.location.pathname;
  if (p.includes('personal')) currentRoute = 'admin-personal';
  else if (p.includes('reportes')) currentRoute = 'admin-reportes';
  else if (p.includes('admin')) currentRoute = 'admin-jornada';
  else currentRoute = 'kiosk';
  void renderApp();
});

void refreshAuthStatus().then(() => renderApp());
