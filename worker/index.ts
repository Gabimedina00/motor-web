// Worker de Cloudflare para los clientes que usan el panel de ventas (site.json → "ventas").
// Sirve el sitio estático (dist/<cliente>) y suma una pequeña API privada en /api/panel/*
// que guarda las ventas en una base de datos D1. Ver docs/PANEL-VENTAS.md.
import { validarVenta, type VentaGuardada } from '../src/lib/ventas';

// Tipos mínimos de lo que usamos de Cloudflare (así no hace falta instalar @cloudflare/workers-types).
interface D1Resultado<T> { results: T[] }
interface D1Consulta {
  bind(...valores: unknown[]): D1Consulta;
  all<T = Record<string, unknown>>(): Promise<D1Resultado<T>>;
  run(): Promise<unknown>;
}
interface D1 {
  prepare(sql: string): D1Consulta;
  batch(consultas: D1Consulta[]): Promise<unknown>;
  exec(sql: string): Promise<unknown>;
}
interface Entorno {
  ASSETS: { fetch(pedido: Request): Promise<Response> };
  DB?: D1;
  PANEL_CLAVE?: string; // la contraseña del panel: se carga como "secret" en Cloudflare
}

const COOKIE = 'panel_sesion';
const DURACION = 60 * 60 * 24 * 30; // 30 días

const json = (datos: unknown, estado = 200, extra: HeadersInit = {}) =>
  new Response(JSON.stringify(datos), {
    status: estado,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

// ----- Sesión: una cookie firmada con la contraseña (si se cambia la contraseña, se cierran todas) -----

const codificar = new TextEncoder();
const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function firmar(texto: string, clave: string) {
  const llave = await crypto.subtle.importKey('raw', codificar.encode(clave), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64url(await crypto.subtle.sign('HMAC', llave, codificar.encode(texto)));
}

/** Compara dos textos tardando lo mismo aunque difieran al principio. */
function iguales(a: string, b: string) {
  const x = codificar.encode(a);
  const y = codificar.encode(b);
  let distinto = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) distinto |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return distinto === 0;
}

async function sesionValida(pedido: Request, clave: string) {
  const cookie = pedido.headers.get('cookie') ?? '';
  const valor = cookie.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!valor) return false;
  const [vence, firma] = valor.split('.');
  if (!vence || !firma || Number(vence) < Date.now() / 1000) return false;
  return iguales(firma, await firmar(vence, clave));
}

const cookieSesion = (valor: string, segundos: number) =>
  `${COOKIE}=${valor}; Path=/api/panel; HttpOnly; Secure; SameSite=Strict; Max-Age=${segundos}`;

// ----- Base de datos -----

let tablaLista = false;
async function prepararTabla(db: D1) {
  if (tablaLista) return;
  await db.exec(
    'CREATE TABLE IF NOT EXISTS ventas (id INTEGER PRIMARY KEY AUTOINCREMENT, venta TEXT NOT NULL, fecha TEXT NOT NULL, producto TEXT NOT NULL, nombre TEXT NOT NULL, color TEXT, talle TEXT, cantidad INTEGER NOT NULL, total INTEGER NOT NULL, nota TEXT, creada TEXT NOT NULL)',
  );
  await db.exec('CREATE INDEX IF NOT EXISTS ventas_fecha ON ventas (fecha)');
  tablaLista = true;
}

async function api(pedido: Request, env: Entorno, ruta: string): Promise<Response> {
  // Mensajes distintos para saber qué falta configurar en Cloudflare (ver docs/PANEL-VENTAS.md).
  if (!env.PANEL_CLAVE) return json({ error: 'Falta configurar la contraseña del panel (secret PANEL_CLAVE)' }, 503);
  if (!env.DB) return json({ error: 'Falta conectar la base de datos del panel (D1)' }, 503);
  const metodo = pedido.method;
  // Solo pedidos hechos desde el propio panel (fetch con JSON): frena formularios de otros sitios.
  if (metodo !== 'GET' && !pedido.headers.get('content-type')?.includes('application/json'))
    return json({ error: 'Formato no válido' }, 415);

  if (ruta === '/api/panel/entrar' && metodo === 'POST') {
    const { clave } = (await pedido.json().catch(() => ({}))) as { clave?: unknown };
    if (typeof clave !== 'string' || !iguales(clave, env.PANEL_CLAVE)) {
      await new Promise((r) => setTimeout(r, 1000)); // hace lento probar contraseñas al azar
      return json({ error: 'Contraseña incorrecta' }, 401);
    }
    const vence = String(Math.floor(Date.now() / 1000) + DURACION);
    const valor = `${vence}.${await firmar(vence, env.PANEL_CLAVE)}`;
    return json({ ok: true }, 200, { 'set-cookie': cookieSesion(valor, DURACION) });
  }
  if (ruta === '/api/panel/salir' && metodo === 'POST')
    return json({ ok: true }, 200, { 'set-cookie': cookieSesion('', 0) });

  const adentro = await sesionValida(pedido, env.PANEL_CLAVE);
  if (ruta === '/api/panel/sesion' && metodo === 'GET') return json({ adentro });
  if (!adentro) return json({ error: 'Tenés que entrar de nuevo' }, 401);
  await prepararTabla(env.DB);

  if (ruta === '/api/panel/ventas' && metodo === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT venta, fecha, producto, nombre, color, talle, cantidad, total, nota FROM ventas ORDER BY fecha DESC, id DESC',
    ).all<VentaGuardada>();
    // D1 devuelve null en las columnas vacías: las sacamos para que el panel reciba lo mismo que mandó.
    const ventas = results.map((f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null)));
    return json({ ventas });
  }

  if (ruta === '/api/panel/ventas' && metodo === 'POST') {
    const revisada = validarVenta(await pedido.json().catch(() => null));
    if (!revisada.ok) return json({ error: revisada.error }, 400);
    const { venta } = revisada;
    const id = crypto.randomUUID();
    const creada = new Date().toISOString();
    const insertar = env.DB.prepare(
      'INSERT INTO ventas (venta, fecha, producto, nombre, color, talle, cantidad, total, nota, creada) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    await env.DB.batch(
      venta.lineas.map((l) =>
        insertar.bind(id, venta.fecha, l.producto, l.nombre, l.color ?? null, l.talle ?? null, l.cantidad, l.total, venta.nota ?? null, creada),
      ),
    );
    return json({ ok: true, venta: id }, 201);
  }

  const borrar = ruta.match(/^\/api\/panel\/ventas\/([0-9a-f-]{36})$/);
  if (borrar && metodo === 'DELETE') {
    await env.DB.prepare('DELETE FROM ventas WHERE venta = ?').bind(borrar[1]).run();
    return json({ ok: true });
  }

  return json({ error: 'No existe' }, 404);
}

export default {
  async fetch(pedido: Request, env: Entorno): Promise<Response> {
    const { pathname } = new URL(pedido.url);
    if (pathname.startsWith('/api/panel/')) {
      try {
        return await api(pedido, env, pathname);
      } catch (e) {
        console.error(e);
        return json({ error: 'Algo falló al guardar. Probá de nuevo en un rato.' }, 500);
      }
    }
    return env.ASSETS.fetch(pedido);
  },
};
