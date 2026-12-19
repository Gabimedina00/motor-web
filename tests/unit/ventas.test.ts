import { describe, expect, it } from 'vitest';
import { productosSchema } from '../../src/schemas/productos';
import {
  insumosDeVenta,
  planilla,
  precioSugerido,
  rangoDe,
  resumir,
  validarVenta,
  type VentaGuardada,
} from '../../src/lib/ventas';

const productos = productosSchema.parse({
  categorias: [{ id: 'c', nombre: 'C' }],
  productos: [
    {
      id: 'guantes', nombre: 'Guantes', categoria: 'c',
      opciones: {
        unidad: { singular: 'caja', plural: 'cajas' },
        colores: [{ nombre: 'Rosa', muestra: '#f06aa8', talles: ['S', 'M'] }, { nombre: 'Negro', muestra: '#111216', talles: ['M', 'L'] }],
      },
      variantes: [
        { nombre: '1 caja', precio: 10000, unidades: 1 },
        { nombre: '3 cajas', precio: 27000, unidades: 3 },
      ],
    },
    { id: 'combo', nombre: 'Combo', categoria: 'c', opciones: { talles: ['S', 'M'] }, variantes: [{ nombre: 'Combo', precio: 15000 }] },
    { id: 'maceta', nombre: 'Maceta', categoria: 'c', variantes: [{ nombre: '12 cm', precio: 2200 }, { nombre: '24 cm', precio: 6400 }] },
  ],
});

describe('insumos del panel', () => {
  const insumos = insumosDeVenta(productos);

  it('arma un insumo por producto, y uno por presentación cuando no son packs', () => {
    expect(insumos.map((i) => i.nombre)).toEqual(['Guantes', 'Combo', 'Maceta · 12 cm', 'Maceta · 24 cm']);
    expect(insumos[0].colores).toEqual([{ nombre: 'Rosa', talles: ['S', 'M'] }, { nombre: 'Negro', talles: ['M', 'L'] }]);
    expect(insumos[1].talles).toEqual(['S', 'M']);
    expect(insumos[0].unidad.plural).toBe('cajas');
  });

  it('sugiere el precio del pack exacto o el unitario por la cantidad', () => {
    expect(precioSugerido(insumos[0], 3)).toBe(27000);
    expect(precioSugerido(insumos[0], 2)).toBe(20000);
    expect(precioSugerido(insumos[3], 2)).toBe(12800);
  });
});

describe('validar una venta', () => {
  const linea = { producto: 'guantes', nombre: 'Guantes', color: 'Rosa', talle: 'S', cantidad: 2, total: 19000 };

  it('acepta una venta bien cargada y limpia los textos', () => {
    const r = validarVenta({ fecha: '2026-12-10', nota: '  ', lineas: [{ ...linea, color: ' Rosa ' }] });
    expect(r).toEqual({ ok: true, venta: { fecha: '2026-12-10', nota: undefined, lineas: [linea] } });
  });

  it.each([
    [{ fecha: '10/12/2026', lineas: [linea] }, /fecha/],
    [{ fecha: '2026-12-10', lineas: [] }, /al menos/],
    [{ fecha: '2026-12-10', lineas: [{ ...linea, cantidad: 0 }] }, /cantidad/],
    [{ fecha: '2026-12-10', lineas: [{ ...linea, total: 10.5 }] }, /precio/],
    [{ fecha: '2026-12-10', lineas: [{ ...linea, producto: '' }] }, /insumo/],
    [null, /Faltan/],
  ])('rechaza %j', (datos, error) => {
    const r = validarVenta(datos);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(error);
  });
});

describe('métricas', () => {
  const filas: VentaGuardada[] = [
    { venta: 'a', fecha: '2026-11-28', producto: 'guantes', nombre: 'Guantes', color: 'Rosa', talle: 'S', cantidad: 3, total: 27000 },
    { venta: 'b', fecha: '2026-12-02', producto: 'guantes', nombre: 'Guantes', color: 'Negro', talle: 'M', cantidad: 2, total: 19000 },
    { venta: 'b', fecha: '2026-12-02', producto: 'combo', nombre: 'Combo', talle: 'S', cantidad: 1, total: 15000 },
    { venta: 'c', fecha: '2026-12-09', producto: 'guantes', nombre: 'Guantes', color: 'Rosa', talle: 'S', cantidad: 1, total: 9000, nota: 'precio amigo; "Ana"' },
  ];

  it('suma todo: plata, ventas, promedio, por producto, por color y talle y por mes', () => {
    const r = resumir(filas);
    expect(r).toMatchObject({ total: 70000, ventas: 3, promedio: 23333 });
    expect(r.porProducto).toEqual([
      { clave: 'Guantes', cantidad: 6, total: 55000 },
      { clave: 'Combo', cantidad: 1, total: 15000 },
    ]);
    expect(r.porVariante).toEqual([
      { producto: 'guantes', nombre: 'Guantes', filas: [{ clave: 'Rosa S', cantidad: 4, total: 36000 }, { clave: 'Negro M', cantidad: 2, total: 19000 }] },
      { producto: 'combo', nombre: 'Combo', filas: [{ clave: 'S', cantidad: 1, total: 15000 }] },
    ]);
    expect(r.porMes.map((m) => [m.clave, m.total])).toEqual([['2026-11', 27000], ['2026-12', 43000]]);
  });

  it('filtra por fechas, con los dos extremos incluidos', () => {
    expect(resumir(filas, '2026-12-01', '2026-12-09')).toMatchObject({ total: 43000, ventas: 2 });
    expect(resumir(filas, '2027-01-01')).toMatchObject({ total: 0, ventas: 0, promedio: 0 });
  });

  it('arma los períodos del panel (la semana empieza el lunes)', () => {
    const jueves = new Date(2026, 11, 10);
    expect(rangoDe('semana', jueves)).toEqual({ desde: '2026-12-07', hasta: '2026-12-10' });
    expect(rangoDe('mes', jueves)).toEqual({ desde: '2026-12-01', hasta: '2026-12-10' });
    expect(rangoDe('mes-pasado', jueves)).toEqual({ desde: '2026-11-01', hasta: '2026-11-30' });
    expect(rangoDe('mes-pasado', new Date(2027, 0, 15))).toEqual({ desde: '2026-12-01', hasta: '2026-12-31' });
    expect(rangoDe('anio', jueves)).toEqual({ desde: '2026-01-01', hasta: '2026-12-10' });
    expect(rangoDe('todo', jueves)).toEqual({});
  });

  it('arma la planilla para Excel, con comillas donde hace falta', () => {
    const csv = planilla(filas);
    expect(csv.startsWith('﻿Fecha;Insumo;Color;Talle;Cantidad;Total;Nota\r\n')).toBe(true);
    expect(csv).toContain('2026-12-02;Combo;;S;1;15000;\r\n');
    expect(csv).toContain('"precio amigo; ""Ana"""');
  });
});
