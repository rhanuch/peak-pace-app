# Instrucciones para agentes

Valen para cualquier agente que toque este repo (Claude incluido). La UI va en español y el código en inglés.

## Design system: una sola fuente

- **Tokens:** los colores y las familias tipográficas viven solo en `:root` de `src/style.css` (`--bg`, `--surface`, `--line`, `--text`, `--muted`, `--accent`, `--accent-text`, `--danger`, `--display`, `--body`). En el resto del CSS se usa `var(--…)`. No escribas colores literales (hex, `rgb()`, nombres) fuera de `:root`, ni estilos inline desde TS: un test lo prohíbe.
- **Marca:** sigue la guía de identidad. Los archivos fuente están en `brand/`, que es local y está en `.gitignore`; nunca lo subas.
  - **Colores:** negro, blanco y lima `#D7F34F`, que es el único acento y se reserva para la acción principal, los PB y el estado activo. Las superficies y bordes son grises neutros.
  - **Tipografía:** `--display` (Michroma, en lugar de Eurostile Extended) va en `h1`, `h2`, `.badge` y las cifras destacadas; todo lo demás va en `--body` (Inter).
  - **Logo:** el isotipo y el logotipo salen de `public/icons/`; no los redibujes.
- **Componentes que ya existen:** reúsalos antes de crear uno nuevo. Están en `src/main.ts` y `src/style.css`:
  - en TS: `h()` (DOM), `act()` (acción con manejo de error y re-render), `header()`;
  - en CSS: `.block` (tarjeta), `.set-table`/`.set-row` (tabla de series), `.seg` (selector kg/lb), `.badge`, `.primary`, `.icon`, `.link`, `.sheet` (hoja inferior con `<dialog>`), `.empty`.
  Si un patrón nuevo se repite, conviértelo en clase o helper en lugar de copiarlo.

## Adaptativo (mobile-first)

- **Anchos:** todo debe verse bien de 320 px a escritorio, sin scroll horizontal. Usa `minmax(0, 1fr)` en las grillas, `min-width: 0` en los hijos flex o grid con texto y `max-width: 100%` en imágenes y campos. No uses anchos fijos en px para contenido.
- **Toque e iOS:** los targets táctiles miden 44 px o más. Los inputs van a 16 px para que iOS no haga zoom. Respeta `env(safe-area-inset-*)`.
- **Safari de iPhone:** tiene peculiaridades, por ejemplo `input[type=date]` impone un ancho mínimo. Los tests corren en Chrome y no las ven, así que una corrección para iOS se marca con un comentario y se le pide al usuario que la confirme en su teléfono.

## Intuitiva

- **Acción principal:** cada vista tiene una sola, en lima (`.primary`). Lo destructivo va en `--danger`, pide `confirm()` y no queda al lado de la acción principal.
- **Datos:** la unidad se muestra una sola vez, en el encabezado de la columna, no en cada celda. Las sugerencias (por ejemplo la serie anterior) van como placeholder en gris, no como valor ya escrito.
- **Edición:** se edita en el mismo lugar donde se ve el dato, sin pantallas extra, y con un máximo de unos 4 campos por fila.
- **Texto:**
  - etiquetas en mayúscula inicial (sentence case);
  - sin emojis como íconos;
  - sin texto de relleno;
  - cada vacío tiene un estado vacío que dice qué hacer.
- **Accesibilidad:** todo input tiene `<label>` o `aria-label`, los botones de solo ícono llevan `aria-label` y el foco queda visible.
- **Antes de inventar un patrón:** mira cómo lo resuelven las apps de registro de entrenamiento conocidas (Hevy, Strong).

## Tests: la interfaz no se rompe

- `npm test`: tests unitarios del modelo de datos y del respaldo.
- `npm run build && npm run test:e2e`: `e2e/ui.test.ts` corre sobre la app construida en Chrome (`CHROME_PATH` si no está en la ruta estándar). Revisa:
  - que solo se usen colores de los tokens y solo Michroma o Inter, que ambas fuentes carguen y que el acento marque el botón principal y los PB;
  - que ninguna vista se salga de la pantalla a 320, 390 y 768 px.
- **Vista nueva:** agrégala a `VIEWS` en `e2e/ui.test.ts`, con datos de ejemplo en `seed()` si los necesita.
- **Elemento clave de la marca nuevo:** agrega una aserción, como la del acento.
- **Si un test falla:** arregla la interfaz. No relajes el test ni amplíes las listas de colores o fuentes permitidas sin que lo pida el usuario.
- **Revisión visual:** después de un cambio de UI, saca capturas a 320 y 390 px (con puppeteer-core y Chrome, scripts en el scratchpad) y míralas antes de publicar.
- **CI:** corre unitarios, build, `test:e2e` y el límite de JS menor a 50 KB gzip, y despliega en cada push a `main`. No se publica con el CI en rojo.

## Entorno

Node 24 (`.nvmrc`). La app es 100% local (IndexedDB), sin backend, y no agrega dependencias de runtime sin justificarlo.
