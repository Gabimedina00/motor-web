# Panel de ventas

Un panel privado en `/panel` donde el comercio carga a mano lo que vendió (insumo, color, talle,
cantidad y precio cobrado) y ve métricas: total vendido, cantidad de ventas, promedio, lo más
vendido, una tabla por color y talle y la evolución mes a mes. Se puede descargar todo en una
planilla para Excel.

Las ventas **no** salen de los pedidos por WhatsApp: se cargan a mano, porque el pago y la
confirmación pasan fuera de la página.

## Cómo está armado

| Pieza | Archivo | Qué hace |
| --- | --- | --- |
| Página | `src/pages/[panel].astro` | El panel. Solo se genera con `"panelVentas": true` en site.json. No se indexa en buscadores. |
| Pantalla | `src/scripts/panel.ts` | Entrar, cargar ventas, dibujar métricas y la lista. |
| Cuentas | `src/lib/ventas.ts` | Insumos a partir de productos.json, precio sugerido, validación, métricas y planilla. Tiene tests. |
| Servidor | `worker/index.ts` | Worker de Cloudflare: sirve el sitio y la API `/api/panel/*`. Guarda en D1 (SQLite de Cloudflare). |
| Config | `clients/<cliente>/wrangler.jsonc` | Nombre del Worker, carpeta del sitio y base de datos del cliente. |

- **Contraseña**: un "secret" del Worker llamado `PANEL_CLAVE`. Al entrar, el Worker guarda una
  cookie firmada por 30 días. Si se cambia la contraseña, se cierran todas las sesiones.
- **Lista de insumos**: sale de productos.json. Los packs ("1 caja", "3 cajas") son un solo insumo
  y se carga la cantidad de unidades; el precio se sugiere con el del pack si existe, y se puede
  cambiar. Presentaciones distintas ("Maceta 17 cm" y "24 cm") aparecen como insumos separados.
- **Costo**: entra en el plan gratis de Cloudflare (Workers y D1) con mucho margen.

## Activarlo para un cliente

1. En `clients/<cliente>/site.json`: `"panelVentas": true`.
2. Copiar `clients/cromo-insumos/wrangler.jsonc` a la carpeta del cliente y cambiar `name`
   (nombre del Worker), la carpeta en `assets.directory` y `database_name`.
3. En Cloudflare → Workers & Pages → el Worker → **Settings**:
   - **Variables and Secrets** (no las de Build) → Add → Type **Secret**, nombre `PANEL_CLAVE`, valor: una contraseña
     larga (por ejemplo cuatro palabras con números). Guardar.
   - **Build** → **Deploy command**: `npx wrangler deploy -c clients/<cliente>/wrangler.jsonc`
     (el build command queda igual: `CLIENT=<cliente> npm run build`).
4. Hacer merge a main. En el primer deploy, wrangler crea sola la base de datos y el Worker crea
   la tabla la primera vez que se usa.
5. Abrir `https://<dominio>/panel`, entrar con la contraseña y, en el celular del cliente,
   "Agregar a pantalla de inicio".

Si el deploy falla por la base de datos: Cloudflare → Storage & Databases → D1 → Create, con el
mismo nombre de `database_name`; copiar el ID y agregarlo en wrangler.jsonc como `"database_id"`.

## Probarlo en la compu

```bash
echo 'PANEL_CLAVE=prueba' > clients/<cliente>/.dev.vars   # no se sube a git
CLIENT=<cliente> npm run build
npx wrangler dev -c clients/<cliente>/wrangler.jsonc      # http://localhost:8787/panel
```

Los tests (`tests/unit/ventas.test.ts` y `tests/e2e/panel.spec.ts`) no necesitan el Worker: el
test de punta a punta lo imita.
