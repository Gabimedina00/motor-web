import { expect, test, type Page } from '@playwright/test';
import { abrir, sinErroresDeAccesibilidad, SITIOS } from './ayudas';

const PANEL = `${SITIOS.tienda}panel/`;

/** Imita al Worker (worker/index.ts): contraseña "clave" y las ventas en memoria. */
async function simularWorker(page: Page) {
  let adentro = false;
  const ventas: Record<string, unknown>[] = [];
  let n = 0;
  await page.route('**/api/panel/**', async (ruta) => {
    const pedido = ruta.request();
    const camino = new URL(pedido.url()).pathname.replace('/api/panel/', '');
    const responder = (cuerpo: unknown, status = 200) => ruta.fulfill({ status, json: cuerpo });
    if (camino === 'sesion') return responder({ adentro });
    if (camino === 'entrar') {
      adentro = pedido.postDataJSON().clave === 'clave';
      return adentro ? responder({ ok: true }) : responder({ error: 'Contraseña incorrecta' }, 401);
    }
    if (!adentro) return responder({ error: 'Tenés que entrar de nuevo' }, 401);
    if (camino === 'ventas' && pedido.method() === 'GET') return responder({ ventas: [...ventas].reverse() });
    if (camino === 'ventas' && pedido.method() === 'POST') {
      const { fecha, nota, lineas } = pedido.postDataJSON();
      const venta = `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
      for (const l of lineas) ventas.push({ ...l, venta, fecha, ...(nota ? { nota } : {}) });
      return responder({ ok: true, venta }, 201);
    }
    if (pedido.method() === 'DELETE') {
      const id = camino.split('/')[1];
      for (let i = ventas.length - 1; i >= 0; i--) if (ventas[i].venta === id) ventas.splice(i, 1);
      return responder({ ok: true });
    }
    return responder({ error: 'No existe' }, 404);
  });
}

test('el panel no se indexa y pide contraseña', async ({ page }) => {
  await simularWorker(page);
  const errores = await abrir(page, PANEL);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  await expect(page.getByRole('heading', { name: 'Panel de ventas' })).toBeVisible();
  await sinErroresDeAccesibilidad(page);

  await page.getByLabel('Contraseña').fill('otra');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('alert')).toHaveText('Contraseña incorrecta');
  expect(errores.filter((e) => !e.includes('401'))).toEqual([]);
});

test('carga ventas a mano y muestra las métricas', async ({ page }) => {
  await simularWorker(page);
  const errores = await abrir(page, PANEL);
  await page.getByLabel('Contraseña').fill('clave');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Cargar venta' })).toBeVisible();
  await expect(page.getByText('Todavía no hay ventas cargadas en este período.')).toBeVisible();

  // Guantes: color, talle y precio sugerido por cantidad (el pack de 3 tiene su precio).
  const lineas = page.locator('.linea');
  await lineas.nth(0).getByLabel('Insumo', { exact: true }).selectOption({ label: 'Guantes de jardinería' });
  await lineas.nth(0).getByLabel('Color').selectOption('Negro');
  await expect(lineas.nth(0).getByLabel('Talle').locator('option')).toHaveText(['M', 'L']);
  await lineas.nth(0).getByLabel('Talle').selectOption('L');
  await lineas.nth(0).getByLabel(/Cantidad/).fill('3');
  await expect(lineas.nth(0).getByLabel('Cobrado ($)')).toHaveValue('9000');

  // Una presentación distinta es otro insumo; el precio se puede cambiar a mano.
  await page.getByRole('button', { name: '+ Otro insumo' }).click();
  await lineas.nth(1).getByLabel('Insumo', { exact: true }).selectOption({ label: 'Monstera deliciosa · Maceta 24 cm' });
  await expect(lineas.nth(1).getByLabel('Color')).toBeHidden();
  await lineas.nth(1).getByLabel('Cobrado ($)').fill('25000');
  await expect(page.locator('#total-venta')).toHaveText('$ 34.000');
  await page.getByLabel(/Nota/).fill('Cliente nueva');
  await page.getByRole('button', { name: 'Guardar venta' }).click();
  await expect(page.getByRole('status')).toHaveText('Venta de $ 34.000 guardada.');

  // Una línea sin insumo no se guarda.
  await page.getByRole('button', { name: 'Guardar venta' }).click();
  await expect(page.getByRole('status')).toHaveText('Revisá los campos marcados.');
  await expect(lineas.nth(0).getByLabel('Insumo', { exact: true })).toBeFocused();

  await expect(page.locator('#m-total')).toHaveText('$ 34.000');
  await expect(page.locator('#m-ventas')).toHaveText('1');
  await expect(page.locator('#m-productos li').first()).toContainText('Monstera deliciosa · Maceta 24 cm');
  const tabla = page.getByRole('table', { name: /Guantes de jardinería/ });
  await expect(tabla.getByRole('row', { name: /Negro/ })).toContainText('3');
  await expect(page.locator('#lista')).toContainText('3 × Guantes de jardinería Negro L');
  await sinErroresDeAccesibilidad(page);

  // Borrar pide confirmación con un segundo toque.
  await page.getByRole('button', { name: 'Borrar' }).click();
  await page.getByRole('button', { name: /Tocá de nuevo/ }).click();
  await expect(page.locator('#m-total')).toHaveText('$ 0');
  expect(errores).toEqual([]);
});
