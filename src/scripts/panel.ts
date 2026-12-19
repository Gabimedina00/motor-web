// Comportamiento del panel de ventas (/panel): entrar, cargar ventas, métricas y lista.
// Los datos viven en el Worker (worker/index.ts); acá solo se piden y se muestran.
import { formatoPrecio } from '../lib/precio';
import {
  isoDia,
  planilla,
  precioSugerido,
  rangoDe,
  resumir,
  type Fila,
  type InsumoVenta,
  type LineaVenta,
  type Periodo,
  type VentaGuardada,
} from '../lib/ventas';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

async function llamar<T>(ruta: string, metodo = 'GET', datos?: unknown): Promise<T> {
  const respuesta = await fetch(`/api/panel/${ruta}`, {
    method: metodo,
    credentials: 'same-origin',
    headers: datos === undefined ? {} : { 'content-type': 'application/json' },
    body: datos === undefined ? undefined : JSON.stringify(datos),
  });
  const cuerpo = await respuesta.json().catch(() => ({}));
  // Sin Worker (sitio solo estático) la API no existe: se avisa que falta configurar.
  const porDefecto = respuesta.status === 404 ? 'El panel todavía no está configurado' : 'No se pudo conectar';
  if (!respuesta.ok) throw Object.assign(new Error(cuerpo.error ?? porDefecto), { estado: respuesta.status });
  return cuerpo as T;
}

export function iniciarPanel() {
  const raiz = document.querySelector<HTMLElement>('.panel')!;
  const plata = (n: number) => formatoPrecio(n, raiz.dataset.moneda);
  const insumos: InsumoVenta[] = JSON.parse($('insumos').textContent || '[]');
  const porId = new Map(insumos.map((i) => [i.id, i]));
  let ventas: VentaGuardada[] = [];
  let periodo: Periodo = 'mes';

  // ---------- Entrar y salir ----------
  function mostrar(adentro: boolean) {
    $('entrar').hidden = adentro;
    $('tablero').hidden = !adentro;
    $('salir').hidden = !adentro;
    if (!adentro) $('clave').focus();
  }

  async function cargarVentas() {
    try {
      const { adentro } = await llamar<{ adentro: boolean }>('sesion');
      if (!adentro) return mostrar(false);
      ({ ventas } = await llamar<{ ventas: VentaGuardada[] }>('ventas'));
      mostrar(true);
      pintar();
    } catch (e) {
      mostrar(false);
      const estado = (e as { estado?: number }).estado;
      if (estado !== 401) avisar($('error-entrar'), (e as Error).message, 'error');
    }
  }

  $('form-entrar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const campo = $<HTMLInputElement>('clave');
    avisar($('error-entrar'), 'Entrando…');
    try {
      await llamar('entrar', 'POST', { clave: campo.value });
      campo.value = '';
      avisar($('error-entrar'), '');
      await cargarVentas();
    } catch (e) {
      campo.setAttribute('aria-invalid', 'true');
      avisar($('error-entrar'), (e as Error).message, 'error');
      campo.select();
    }
  });

  $('salir').addEventListener('click', async () => {
    await llamar('salir', 'POST', {}).catch(() => undefined);
    ventas = [];
    mostrar(false);
  });

  // ---------- Cargar una venta ----------
  const lineas = $<HTMLOListElement>('lineas');
  const plantilla = $<HTMLTemplateElement>('tpl-linea');
  let contador = 0;

  const opcion = (valor: string, texto = valor) => new Option(texto, valor);

  function agregarLinea() {
    const li = plantilla.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
    const n = ++contador;
    // Cada campo con su id y su etiqueta, para lectores de pantalla.
    li.querySelectorAll<HTMLElement>('[data-campo]').forEach((campo) => {
      if (!(campo instanceof HTMLSelectElement || campo instanceof HTMLInputElement)) return;
      campo.id = `l${n}-${campo.dataset.campo}`;
      campo.closest('.campo')!.querySelector('label')!.htmlFor = campo.id;
    });
    const campo = <T extends HTMLElement>(nombre: string) => li.querySelector<T>(`[data-campo="${nombre}"]`)!;
    const producto = campo<HTMLSelectElement>('producto');
    const color = campo<HTMLSelectElement>('color');
    const talle = campo<HTMLSelectElement>('talle');
    const cantidad = campo<HTMLInputElement>('cantidad');
    const total = campo<HTMLInputElement>('total');
    let totalTocado = false;

    producto.append(opcion('', 'Elegí un insumo'), ...insumos.map((i) => opcion(i.id, i.nombre)));

    const insumo = () => porId.get(producto.value);
    function actualizarTalles() {
      const i = insumo();
      const talles = i?.colores.length ? (i.colores.find((c) => c.nombre === color.value)?.talles ?? []) : (i?.talles ?? []);
      talle.replaceChildren(...talles.map((t) => opcion(t)));
      li.querySelector<HTMLElement>('[data-si="talle"]')!.hidden = talles.length === 0;
    }
    function sugerirPrecio() {
      const i = insumo();
      const c = Number(cantidad.value);
      if (i && !totalTocado && Number.isInteger(c) && c > 0) total.value = String(precioSugerido(i, c));
      sumarTotal();
    }
    producto.addEventListener('change', () => {
      const i = insumo();
      color.replaceChildren(...(i?.colores ?? []).map((c) => opcion(c.nombre)));
      li.querySelector<HTMLElement>('[data-si="color"]')!.hidden = !i?.colores.length;
      campo('unidad').textContent = i ? `(${i.unidad.plural})` : '';
      producto.removeAttribute('aria-invalid');
      actualizarTalles();
      totalTocado = false;
      sugerirPrecio();
    });
    color.addEventListener('change', actualizarTalles);
    cantidad.addEventListener('input', sugerirPrecio);
    total.addEventListener('input', () => {
      totalTocado = true;
      sumarTotal();
    });
    li.querySelector('[data-quitar]')!.addEventListener('click', () => {
      li.remove();
      if (!lineas.children.length) agregarLinea();
      sumarTotal();
      (lineas.querySelector('select') as HTMLElement | null)?.focus();
    });

    li.querySelectorAll<HTMLElement>('[data-si]').forEach((el) => (el.hidden = true));
    lineas.append(li);
    return producto;
  }

  function leerLineas(): LineaVenta[] | undefined {
    let bien = true;
    const resultado = [...lineas.children].map((li) => {
      const valor = (nombre: string) => li.querySelector<HTMLInputElement>(`[data-campo="${nombre}"]`)!;
      const i = porId.get(valor('producto').value);
      const visible = (nombre: string) => !valor(nombre).closest<HTMLElement>('.campo')!.hidden;
      const cantidad = Number(valor('cantidad').value);
      const total = Number(valor('total').value);
      const marcar = (nombre: string, mal: boolean) => {
        if (!mal) return valor(nombre).removeAttribute('aria-invalid');
        valor(nombre).setAttribute('aria-invalid', 'true');
        if (bien) valor(nombre).focus();
        bien = false;
      };
      marcar('producto', !i);
      marcar('cantidad', !Number.isInteger(cantidad) || cantidad < 1);
      marcar('total', valor('total').value === '' || !Number.isInteger(total) || total < 0);
      return {
        producto: i?.id ?? '',
        nombre: i?.nombre ?? '',
        color: visible('color') ? valor('color').value || undefined : undefined,
        talle: visible('talle') ? valor('talle').value || undefined : undefined,
        cantidad,
        total,
      };
    });
    return bien ? resultado : undefined;
  }

  function sumarTotal() {
    const suma = [...lineas.querySelectorAll<HTMLInputElement>('[data-campo="total"]')].reduce(
      (t, c) => t + (Number(c.value) || 0),
      0,
    );
    $('total-venta').textContent = plata(suma);
  }

  function reiniciarFormulario() {
    lineas.replaceChildren();
    agregarLinea();
    $<HTMLInputElement>('nota').value = '';
    sumarTotal();
  }

  $('otra-linea').addEventListener('click', () => agregarLinea().focus());
  $<HTMLInputElement>('fecha').value = isoDia(new Date());

  $('form-venta').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const estado = $('estado-venta');
    const lineasLeidas = leerLineas();
    const fecha = $<HTMLInputElement>('fecha').value;
    if (!lineasLeidas) return avisar(estado, 'Revisá los campos marcados.', 'error');
    if (!fecha) return avisar(estado, 'Elegí la fecha.', 'error');
    const boton = (ev.target as HTMLFormElement).querySelector<HTMLButtonElement>('button[type="submit"]')!;
    boton.disabled = true;
    avisar(estado, 'Guardando…');
    try {
      await llamar('ventas', 'POST', { fecha, nota: $<HTMLInputElement>('nota').value, lineas: lineasLeidas });
      const total = lineasLeidas.reduce((t, l) => t + l.total, 0);
      reiniciarFormulario();
      avisar(estado, `Venta de ${plata(total)} guardada.`, 'ok');
      await cargarVentas();
    } catch (e) {
      avisar(estado, (e as Error).message, 'error');
      if ((e as { estado?: number }).estado === 401) mostrar(false);
    } finally {
      boton.disabled = false;
    }
  });

  // ---------- Métricas ----------
  document.querySelectorAll<HTMLButtonElement>('[data-periodo]').forEach((b) =>
    b.addEventListener('click', () => {
      periodo = b.dataset.periodo as Periodo;
      document.querySelectorAll('[data-periodo]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      pintar();
    }),
  );

  function barras(lista: HTMLElement, filas: Fila[], texto: (f: Fila) => string, medida: (f: Fila) => number) {
    const maximo = Math.max(1, ...filas.map(medida));
    lista.replaceChildren(
      ...filas.map((f) => {
        const li = document.createElement('li');
        li.className = 'barra';
        li.innerHTML = '<div class="barra__texto"><span></span><span></span></div><div class="barra__pista" aria-hidden="true"><div class="barra__relleno"></div></div>';
        const [nombre, valor] = li.querySelectorAll('span');
        nombre.textContent = f.clave;
        valor.textContent = texto(f);
        li.querySelector<HTMLElement>('.barra__relleno')!.style.width = `${(medida(f) / maximo) * 100}%`;
        return li;
      }),
    );
  }

  const nombreMes = (clave: string) => {
    const [a, m] = clave.split('-').map(Number);
    const texto = new Date(a, m - 1, 1).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  };

  /** Tabla color × talle con la cantidad vendida; cuanto más vendido, más verde. */
  function tablaVariantes(contenedor: HTMLElement, grupos: ReturnType<typeof resumir>['porVariante']) {
    contenedor.replaceChildren();
    contenedor.hidden = grupos.length === 0;
    if (!grupos.length) return;
    const h3 = document.createElement('h3');
    h3.textContent = 'Por color y talle';
    contenedor.append(h3);
    for (const g of grupos) {
      const insumo = porId.get(g.producto);
      const bloque = document.createElement('div');
      bloque.className = 'variante';
      const titulo = document.createElement('h4');
      const unidad = insumo?.unidad.plural ?? 'unidades';
      titulo.textContent = `${g.nombre} (${unidad})`;
      bloque.append(titulo);
      const colores = [...new Set(insumo?.colores.map((c) => c.nombre) ?? [])];
      const talles = [...new Set([...(insumo?.colores.flatMap((c) => c.talles) ?? []), ...(insumo?.talles ?? [])])];
      const cantidad = new Map(g.filas.map((f) => [f.clave, f.cantidad]));
      const maximo = Math.max(1, ...g.filas.map((f) => f.cantidad));
      const tabla = document.createElement('table');
      tabla.className = 'cruce';
      const filas = colores.length ? colores : [''];
      const columnas = talles.length ? talles : [''];
      // Si el catálogo cambió y quedaron ventas de un color o talle que ya no está, se listan igual.
      const conocidas = new Set(filas.flatMap((c) => columnas.map((t) => [c, t].filter(Boolean).join(' '))));
      const sueltas = g.filas.filter((f) => !conocidas.has(f.clave));
      tabla.innerHTML = `<caption class="solo-lectores">${g.nombre}: ${unidad} vendidas por color y talle</caption>`;
      const cabeza = tabla.createTHead().insertRow();
      cabeza.append(Object.assign(document.createElement('th'), { scope: 'col', textContent: colores.length ? 'Color' : '' }));
      for (const t of columnas) cabeza.append(Object.assign(document.createElement('th'), { scope: 'col', textContent: t ? `Talle ${t}` : 'Cantidad' }));
      const cuerpo = tabla.createTBody();
      for (const c of filas) {
        const fila = cuerpo.insertRow();
        fila.append(Object.assign(document.createElement('th'), { scope: 'row', textContent: c || 'Vendidos' }));
        const disponibles = insumo?.colores.find((x) => x.nombre === c)?.talles;
        for (const t of columnas) {
          const celda = fila.insertCell();
          if (disponibles && t && !disponibles.includes(t)) continue; // ese color no viene en ese talle
          const n = cantidad.get([c, t].filter(Boolean).join(' ')) ?? 0;
          celda.textContent = String(n);
          // Dos tramos de verde para que el número siempre se lea (claro sobre oscuro u oscuro sobre verde).
          const nivel = n / maximo;
          const mezcla = n === 0 ? 0 : nivel < 0.5 ? 8 + nivel * 54 : 65 + (nivel - 0.5) * 70;
          celda.style.setProperty('--mezcla', `${Math.round(mezcla)}%`);
          if (mezcla >= 65) celda.dataset.claro = '';
        }
      }
      bloque.append(tabla);
      if (sueltas.length) {
        const extra = document.createElement('p');
        extra.className = 'atenuado';
        extra.textContent = `Otros: ${sueltas.map((f) => `${f.clave} (${f.cantidad})`).join(', ')}`;
        bloque.append(extra);
      }
      contenedor.append(bloque);
    }
  }

  function pintar() {
    const { desde, hasta } = rangoDe(periodo);
    const r = resumir(ventas, desde, hasta);
    $('m-total').textContent = plata(r.total);
    $('m-ventas').textContent = String(r.ventas);
    $('m-promedio').textContent = plata(r.promedio);
    $('m-vacio').hidden = r.ventas > 0;
    document.querySelector<HTMLElement>('.graficos')!.hidden = r.ventas === 0;
    barras($('m-productos'), r.porProducto, (f) => `${f.cantidad} · ${plata(f.total)}`, (f) => f.total);
    tablaVariantes($('m-variantes'), r.porVariante);
    // Mes a mes siempre muestra los últimos 12 meses con ventas, sin importar el período elegido.
    barras($('m-meses'), resumir(ventas).porMes.slice(-12).map((f) => ({ ...f, clave: nombreMes(f.clave) })), (f) => plata(f.total), (f) => f.total);
    pintarLista();
  }

  // ---------- Lista de ventas ----------
  function pintarLista() {
    const lista = $('lista');
    const grupos = new Map<string, VentaGuardada[]>();
    for (const v of ventas) grupos.set(v.venta, [...(grupos.get(v.venta) ?? []), v]);
    if (!grupos.size) {
      lista.innerHTML = '<li class="atenuado">Todavía no cargaste ventas.</li>';
      return;
    }
    lista.replaceChildren(
      ...[...grupos.entries()].slice(0, 100).map(([id, ls]) => {
        const li = document.createElement('li');
        li.className = 'item';
        const fecha = new Date(`${ls[0].fecha}T12:00`).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
        li.innerHTML = '<span class="item__fecha"></span><span class="item__total"></span><span class="item__detalle"></span><button type="button" class="item__borrar">Borrar</button>';
        li.querySelector('.item__fecha')!.textContent = fecha;
        li.querySelector('.item__total')!.textContent = plata(ls.reduce((t, l) => t + l.total, 0));
        li.querySelector('.item__detalle')!.textContent =
          ls.map((l) => `${l.cantidad} × ${[l.nombre, l.color, l.talle].filter(Boolean).join(' ')}`).join(' · ') + (ls[0].nota ? ` — ${ls[0].nota}` : '');
        const borrar = li.querySelector<HTMLButtonElement>('.item__borrar')!;
        borrar.addEventListener('click', async () => {
          // Primer toque pide confirmación; el segundo borra.
          if (!borrar.hasAttribute('data-confirmar')) {
            borrar.setAttribute('data-confirmar', '');
            borrar.textContent = '¿Seguro? Tocá de nuevo para borrar';
            return;
          }
          borrar.disabled = true;
          try {
            await llamar(`ventas/${id}`, 'DELETE', {});
            await cargarVentas();
          } catch (e) {
            borrar.disabled = false;
            borrar.textContent = (e as Error).message;
          }
        });
        return li;
      }),
    );
  }

  $('descargar').addEventListener('click', () => {
    const blob = new Blob([planilla(ventas)], { type: 'text/csv;charset=utf-8' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `ventas-${isoDia(new Date())}.csv` });
    a.click();
    URL.revokeObjectURL(a.href);
  });

  reiniciarFormulario();
  cargarVentas();
}

function avisar(el: HTMLElement, texto: string, tipo?: 'error' | 'ok') {
  el.textContent = texto;
  if (tipo) el.dataset.tipo = tipo;
  else delete el.dataset.tipo;
}
