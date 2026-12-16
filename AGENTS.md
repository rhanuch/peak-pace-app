# Instrucciones para agentes

Valen para cualquier agente que toque este repo (Claude incluido). La UI va en español y el código en inglés.

## Design system: una sola fuente

- **Tokens:** los colores y las familias tipográficas viven solo en `:root` de `src/style.css` (`--bg`, `--surface`, `--line`, `--text`, `--muted`, `--accent`, `--accent-text`, `--danger`, `--display`, `--body`). En el resto del CSS se usa `var(--…)`. No escribas colores literales (hex, `rgb()`, nombres) fuera de `:root`, ni estilos inline desde TS: un test lo prohíbe.
- **Marca:** sigue la guía de identidad. Los archivos fuente están en `brand/`, que es local y está en `.gitignore`; nunca lo subas.
  - **Colores:** negro, blanco y lima `#D7F34F`, que es el único acento y se reserva para la acción principal, el estado activo y los datos destacados (el gráfico). Las superficies y bordes son grises neutros.
  - **Tipografía:** `--display` (Michroma, en lugar de Eurostile Extended) va en `h1`, `h2` y las cifras destacadas; todo lo demás va en `--body` (Inter).
  - **Logo:** el isotipo y el logotipo salen de `public/icons/`; no los redibujes.
- **Componentes que ya existen:** reúsalos antes de crear uno nuevo. Están en `src/main.ts` y `src/style.css`:
  - en TS: `h()` (DOM), `act()` (acción con manejo de error y re-render), `header()`;
  - en CSS: `.block` (tarjeta), `.set-table`/`.set-row` (tabla de series), `.seg` (selector kg/lb), `.primary`, `.icon`, `.link`, `.sheet` (hoja inferior con `<dialog>`), `.empty`.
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

## Antes de cada commit: probar de verdad

Nada se commitea sin haberlo usado como lo usaría una persona y comprobado que funciona. Que compile, que pasen los tests unitarios o que se vea bien en una captura no basta.
- **Interactivo:** levanta el build (`npm run build && npm run preview`) y ejercita con clics y teclado reales (puppeteer-core) cada cosa que tocaste. Abre y cierra cada diálogo por todas sus salidas (botón, Escape, tocar afuera); guarda, cancela y borra; recarga y revisa que el dato quedó.
  - Ejemplo de lo que se escapa si no: «Listo» en la hoja «Instalar app» no la cerraba, porque un handler `onclick` devolvía `false` y cancelaba el envío del `<form method="dialog">`. Se veía bien en capturas y pasaba todos los tests de estilo.
- **Que quede cubierto:** todo botón, diálogo o flujo nuevo o cambiado entra en `e2e/flows.test.ts`, para que el CI lo vuelva a probar en cada push.
- **Comprueba que el test atrapa el error:** rompe a propósito lo que arreglaste y confirma que el test falla; después restáuralo.
- **Sin errores en consola** durante el recorrido.

## Tests: la interfaz no se rompe

- `npm test`: tests unitarios del modelo de datos y del respaldo.
- `npm run build && npm run test:e2e`: corre sobre la app construida en Chrome (`CHROME_PATH` si no está en la ruta estándar).
  - `e2e/flows.test.ts`: recorre la app con clics, teclado y diálogos reales (instalar, sesión, foto, series, edición, catálogo, respaldo, offline) y falla con errores en consola.
  - `e2e/ui.test.ts` revisa:
    - que solo se usen colores de los tokens y solo Michroma o Inter, que ambas fuentes carguen y que el acento marque el botón principal, el estado activo y el gráfico;
    - que ninguna vista se salga de la pantalla a 320, 390 y 768 px.
- **Vista nueva:** agrégala a `VIEWS` en `e2e/ui.test.ts`, con datos de ejemplo en `seed()` si los necesita.
- **Elemento clave de la marca nuevo:** agrega una aserción, como la del acento.
- **Si un test falla:** arregla la interfaz. No relajes el test ni amplíes las listas de colores o fuentes permitidas sin que lo pida el usuario.
- **Revisión visual:** después de un cambio de UI, saca capturas a 320 y 390 px (con puppeteer-core y Chrome, scripts en el scratchpad) y míralas antes de publicar.
- **CI:** corre unitarios, build, `test:e2e` y el límite de JS menor a 50 KB gzip, y despliega en cada push a `main`. No se publica con el CI en rojo.

## Datos (`src/db.ts`)

- **Modelo:** `Exercise` (catálogo) ← `SessionExercise` (ejercicio dentro de una sesión) → `Session`; y `ExerciseSet` (serie) cuelga de `SessionExercise`.
  - **Medidas:** cada `SessionExercise` elige de 1 a 3 (`measures`: reps, peso, distancia, tiempo, calorías), que son las columnas de su tabla; por defecto, las de la última vez. Sirve igual para Hyrox o para cualquier entrenamiento, sin modos aparte.
  - **Tiempo en tres niveles, todos opcionales:** el total de la sesión y el del ejercicio (`durationSeconds`, que se escriben en h/min/s) y el de cada serie (la medida «tiempo»). Ninguno se calcula a partir de otro.
  - Usa los términos del dominio del usuario («sesión», «serie»), en inglés en el código.
  - No uses nombres que choquen con globales de JS (`Set`).
- **Acceso:** las vistas nunca tocan IndexedDB directo; todo pasa por funciones de `db.ts`.
  - IndexedDB no tiene FK: `db.ts` verifica que el padre exista al insertar y borra en cascada.
  - Cada escritura que toca varios registros va en una sola transacción (`write()`).
- **Fechas:**
  - un instante (`createdAt`, `updatedAt`) es un `Date`;
  - un día de calendario es un `LocalDate` `"YYYY-MM-DD"` local. Nunca lo guardes como `Date` ni lo calcules con `toISOString()` (cambia de día según la zona horaria); para hoy usa `today()`.
- **Unidad:** se guarda con el registro (`SessionExercise.weightUnit` y `distanceUnit`), nunca solo como preferencia, para que el historial no cambie de significado.
- **Cambios de modelo:**
  - sube la versión de `openDB` con una migración en `upgrade`;
  - sube `schemaVersion` del respaldo y mantén `parseBackup` capaz de leer las versiones anteriores;
  - nada de borrar datos del usuario.
- **Import:** el archivo de respaldo es entrada no confiable. Se valida todo en `parseBackup` antes de escribir, se descartan los huérfanos y se informa cuántos fueron.

## Local, privada y offline

- **Sin red para datos:** ni backend, ni cuentas, ni analytics, ni librerías con tracking, ni CDNs en runtime. Las fuentes y los íconos se sirven desde `public/`.
- **Service worker:** `src/sw.js`, con el precache generado por el plugin de `vite.config.ts`. El HTML se pide primero a la red; lo demás sale del caché, con hash o `?v=` en la URL.
- **Archivos de `public/`:** referéncialos solo desde `index.html` o `src/style.css`, así el plugin les agrega `?v=` y entran al precache. Una URL armada en runtime desde TS no se versiona y falla offline.
- **Verificación:** después de tocar el SW o el build, prueba sin conexión, con DevTools en Offline y recargando.

## Formato y texto

- **Números y fechas:** se muestran con `fmtNum` / `fmtDate` (locale `es`, coma decimal), y los campos numéricos aceptan coma (`parseNum`).
- **Mensajes:** los errores para el usuario van en español y dicen qué hacer, no el error técnico.

## Rendimiento

- **Presupuesto:** JS menor a 50 KB gzip, que el CI verifica, y Lighthouse Performance y Accesibilidad de 90 o más.
- **Fotos:** se comprimen antes de guardar (`compressPhoto`) y en las listas se cargan de forma diferida; cada `URL.createObjectURL` se libera (`onLeave`).

## Forma de trabajar

- **Código mínimo:** el más simple que funcione. Primero la plataforma nativa (`<dialog>`, `<input type="date">`, CSS); sin abstracciones ni dependencias no pedidas. Las simplificaciones deliberadas se marcan con `// ponytail:`.
- **Decisiones:** las de modelo de datos o de UX visibles se proponen antes. Si el usuario hace una pregunta, se responde con una propuesta, sin implementar.
- **Commits y deploy:** commits chicos y descriptivos. El deploy es automático en cada push a `main`, así que solo se hace push con los tests en verde.
- **README:** mínimo, solo lo necesario.

## Entorno

Node 24 (`.nvmrc`). La app es 100% local (IndexedDB), sin backend, y no agrega dependencias de runtime sin justificarlo.
