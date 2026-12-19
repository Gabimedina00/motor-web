// Panel de ventas: lógica compartida entre la página /panel (en el navegador), el Worker que
// guarda las ventas (worker/index.ts) y los tests. No usa nada de Astro ni de Node.
import type { Productos } from '../schemas/productos';

/** Un insumo que se puede cargar como vendido, con sus colores y talles. */
export interface InsumoVenta {
  id: string;
  nombre: string;
  unidad: { singular: string; plural: string };
  colores: { nombre: string; talles: string[] }[];
  talles: string[]; // talles cuando el producto no tiene colores (por ejemplo los combos)
  // Precio por cantidad: { 1: 10000, 2: 19000, ... }. La clave 1 siempre está.
  precios: Record<number, number>;
}

/** Una línea de venta: un insumo, con color y talle si tiene, la cantidad y lo que se cobró. */
export interface LineaVenta {
  producto: string; // id del producto en productos.json
  nombre: string;
  color?: string;
  talle?: string;
  cantidad: number;
  total: number; // lo que se cobró por la línea entera, en pesos
}

/** Una venta guardada: una o más líneas con la misma fecha. */
export interface VentaGuardada extends LineaVenta {
  venta: string; // identificador de la venta (agrupa las líneas)
  fecha: string; // AAAA-MM-DD
  nota?: string;
}

export interface VentaNueva {
  fecha: string;
  nota?: string;
  lineas: LineaVenta[];
}

/**
 * Arma la lista de insumos del panel a partir de productos.json.
 * Los packs de un mismo producto ("1 caja", "3 cajas") son un solo insumo: se carga la cantidad
 * de unidades. Las presentaciones distintas ("Maceta 17 cm", "Maceta 24 cm") son insumos aparte.
 */
export function insumosDeVenta(productos: Productos | undefined): InsumoVenta[] {
  return (productos?.productos ?? []).flatMap((p) => {
    const colores = (p.opciones?.colores ?? []).map((c) => ({
      nombre: c.nombre,
      talles: c.talles ?? p.opciones?.talles ?? [],
    }));
    const base = {
      unidad: p.opciones?.unidad ?? { singular: 'unidad', plural: 'unidades' },
      colores,
      talles: colores.length ? [] : (p.opciones?.talles ?? []),
    };
    const conUnidades = p.variantes.filter((v) => v.unidades);
    if (conUnidades.length || p.variantes.length === 1) {
      const precios: Record<number, number> = {};
      for (const v of conUnidades) precios[v.unidades!] = v.precio;
      if (!precios[1]) precios[1] = p.variantes[0].precio;
      return [{ id: p.id, nombre: p.nombre, ...base, precios }];
    }
    return p.variantes.map((v) => ({
      id: `${p.id}/${v.nombre}`,
      nombre: `${p.nombre} · ${v.nombre}`,
      ...base,
      precios: { 1: v.precio },
    }));
  });
}

/** Precio de lista para una cantidad: el del pack exacto si existe, si no el unitario por la cantidad. */
export const precioSugerido = (insumo: InsumoVenta, cantidad: number) =>
  insumo.precios[cantidad] ?? insumo.precios[1] * cantidad;

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const texto = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** Revisa lo que llega del panel antes de guardarlo. Devuelve la venta limpia o el motivo del error. */
export function validarVenta(datos: unknown): { ok: true; venta: VentaNueva } | { ok: false; error: string } {
  const d = datos as Partial<VentaNueva> | null;
  if (!d || typeof d !== 'object') return { ok: false, error: 'Faltan los datos de la venta' };
  if (typeof d.fecha !== 'string' || !FECHA.test(d.fecha) || Number.isNaN(Date.parse(d.fecha)))
    return { ok: false, error: 'La fecha no es válida' };
  if (!Array.isArray(d.lineas) || d.lineas.length === 0) return { ok: false, error: 'Cargá al menos un insumo' };
  if (d.lineas.length > 50) return { ok: false, error: 'Demasiados insumos en una sola venta' };
  const lineas: LineaVenta[] = [];
  for (const l of d.lineas as Partial<LineaVenta>[]) {
    const producto = texto(l?.producto, 80);
    const nombre = texto(l?.nombre, 120);
    if (!producto || !nombre) return { ok: false, error: 'Falta elegir el insumo' };
    if (!Number.isInteger(l.cantidad) || l.cantidad! < 1 || l.cantidad! > 100000)
      return { ok: false, error: `Revisá la cantidad de ${nombre}` };
    if (!Number.isInteger(l.total) || l.total! < 0 || l.total! > 1_000_000_000)
      return { ok: false, error: `Revisá el precio de ${nombre}` };
    lineas.push({ producto, nombre, color: texto(l.color, 40), talle: texto(l.talle, 20), cantidad: l.cantidad!, total: l.total! });
  }
  return { ok: true, venta: { fecha: d.fecha, nota: texto(d.nota, 300), lineas } };
}

export interface Fila {
  clave: string;
  cantidad: number;
  total: number;
}

export interface Resumen {
  total: number;
  ventas: number; // cantidad de ventas (no de líneas)
  promedio: number; // lo que deja cada venta en promedio
  porProducto: Fila[]; // ordenado de más a menos plata
  // Por producto con colores o talles: cantidad vendida de cada color y talle.
  porVariante: { producto: string; nombre: string; filas: Fila[] }[];
  porMes: Fila[]; // clave AAAA-MM, en orden
}

function sumar(mapa: Map<string, Fila>, clave: string, l: { cantidad: number; total: number }) {
  const fila = mapa.get(clave) ?? { clave, cantidad: 0, total: 0 };
  fila.cantidad += l.cantidad;
  fila.total += l.total;
  mapa.set(clave, fila);
}

const porPlata = (a: Fila, b: Fila) => b.total - a.total || b.cantidad - a.cantidad;

/** Suma las ventas entre dos fechas (incluidas). Sin fechas, todas. */
export function resumir(filas: VentaGuardada[], desde?: string, hasta?: string): Resumen {
  const dentro = filas.filter((f) => (!desde || f.fecha >= desde) && (!hasta || f.fecha <= hasta));
  const productos = new Map<string, Fila>();
  const variantes = new Map<string, { nombre: string; mapa: Map<string, Fila> }>();
  const meses = new Map<string, Fila>();
  for (const l of dentro) {
    sumar(productos, l.nombre, l);
    sumar(meses, l.fecha.slice(0, 7), l);
    const variante = [l.color, l.talle].filter(Boolean).join(' ');
    if (variante) {
      const grupo = variantes.get(l.producto) ?? { nombre: l.nombre, mapa: new Map() };
      sumar(grupo.mapa, variante, l);
      variantes.set(l.producto, grupo);
    }
  }
  const total = dentro.reduce((t, l) => t + l.total, 0);
  const ventas = new Set(dentro.map((l) => l.venta)).size;
  return {
    total,
    ventas,
    promedio: ventas ? Math.round(total / ventas) : 0,
    porProducto: [...productos.values()].sort(porPlata),
    porVariante: [...variantes.entries()].map(([producto, g]) => ({
      producto,
      nombre: g.nombre,
      filas: [...g.mapa.values()].sort((a, b) => b.cantidad - a.cantidad || a.clave.localeCompare(b.clave)),
    })),
    porMes: [...meses.values()].sort((a, b) => a.clave.localeCompare(b.clave)),
  };
}

const celda = (v: string | number | undefined) => {
  const s = String(v ?? '');
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Planilla para abrir con Excel o Google Sheets (separada por ; como usa Excel en español). */
export function planilla(filas: VentaGuardada[]): string {
  const encabezado = ['Fecha', 'Insumo', 'Color', 'Talle', 'Cantidad', 'Total', 'Nota'];
  const cuerpo = filas.map((f) => [f.fecha, f.nombre, f.color, f.talle, f.cantidad, f.total, f.nota].map(celda).join(';'));
  return '﻿' + [encabezado.join(';'), ...cuerpo].join('\r\n') + '\r\n';
}

// ----- Fechas para los filtros del panel (en la hora local del navegador) -----

const dosDigitos = (n: number) => String(n).padStart(2, '0');
export const isoDia = (d: Date) => `${d.getFullYear()}-${dosDigitos(d.getMonth() + 1)}-${dosDigitos(d.getDate())}`;

export type Periodo = 'semana' | 'mes' | 'mes-pasado' | 'anio' | 'todo';

/** Desde y hasta de cada período. La semana empieza el lunes. */
export function rangoDe(periodo: Periodo, hoy = new Date()): { desde?: string; hasta?: string } {
  const a = hoy.getFullYear();
  const m = hoy.getMonth();
  switch (periodo) {
    case 'semana': {
      const lunes = new Date(a, m, hoy.getDate() - ((hoy.getDay() + 6) % 7));
      return { desde: isoDia(lunes), hasta: isoDia(hoy) };
    }
    case 'mes':
      return { desde: isoDia(new Date(a, m, 1)), hasta: isoDia(hoy) };
    case 'mes-pasado':
      return { desde: isoDia(new Date(a, m - 1, 1)), hasta: isoDia(new Date(a, m, 0)) };
    case 'anio':
      return { desde: `${a}-01-01`, hasta: isoDia(hoy) };
    default:
      return {};
  }
}
