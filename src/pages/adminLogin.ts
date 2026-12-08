import { apiFetch, ApiHttpError } from '../api/client.ts';
import { escapeHtml } from '../utils/dom.ts';

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  admin: { id: number; username: string } | null;
}

export function mountAdminLoginPage(
  container: HTMLElement,
  status: AuthStatusResponse,
  onAuthenticated: () => void
): void {
  const isSetup = !status.initialized;

  container.innerHTML = `
    <div class="mx-auto max-w-md px-4 py-12 sm:py-16">
      <div class="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
        <h1 class="text-xl font-bold text-slate-900">
          ${isSetup ? 'Configuración inicial de administrador' : 'Acceso de administración'}
        </h1>
        <p class="mt-1.5 text-sm text-slate-600">
          ${
            isSetup
              ? 'Crea la cuenta única del administrador para gestionar personal y reportes. Este paso se bloquea al completarse.'
              : 'Ingresa tus credenciales para gestionar empleados, asistencias y exportaciones.'
          }
        </p>

        <form id="admin-auth-form" class="mt-6 space-y-4">
          <div>
            <label for="auth-user" class="block text-xs font-semibold text-slate-700 mb-1">Usuario</label>
            <input id="auth-user" type="text" required minlength="3" autocomplete="username" value="${isSetup ? 'admin' : ''}" class="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </div>
          <div>
            <label for="auth-pass" class="block text-xs font-semibold text-slate-700 mb-1">Contraseña</label>
            <input id="auth-pass" type="password" required minlength="8" autocomplete="${isSetup ? 'new-password' : 'current-password'}" placeholder="Mínimo 8 caracteres" class="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-slate-900 focus:outline-none" />
          </div>
          ${
            isSetup
              ? `<div>
                  <label for="auth-pass-confirm" class="block text-xs font-semibold text-slate-700 mb-1">Confirmar contraseña</label>
                  <input id="auth-pass-confirm" type="password" required minlength="8" autocomplete="new-password" class="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-slate-900 focus:outline-none" />
                </div>`
              : ''
          }
          <div id="auth-error" class="hidden rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800"></div>
          <button type="submit" class="min-h-[48px] w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 transition">
            ${isSetup ? 'Crear administrador y entrar' : 'Iniciar sesión'}
          </button>
        </form>
      </div>
    </div>
  `;

  const form = container.querySelector<HTMLFormElement>('#admin-auth-form')!;
  const errBox = container.querySelector<HTMLElement>('#auth-error')!;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    const username = container.querySelector<HTMLInputElement>('#auth-user')!.value.trim();
    const password = container.querySelector<HTMLInputElement>('#auth-pass')!.value;

    if (isSetup) {
      const confirm = container.querySelector<HTMLInputElement>('#auth-pass-confirm')!.value;
      if (password !== confirm) {
        errBox.textContent = 'Las contraseñas no coinciden.';
        errBox.classList.remove('hidden');
        return;
      }
    }

    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submitBtn.disabled = true;

    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/login';
      await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      onAuthenticated();
    } catch (err) {
      submitBtn.disabled = false;
      const msg = err instanceof ApiHttpError ? err.message : 'Error de autenticación.';
      errBox.innerHTML = escapeHtml(msg);
      errBox.classList.remove('hidden');
    }
  });
}
