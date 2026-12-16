# Peak Pace

PWA para registrar entrenamientos de fuerza funcional. Todos los datos quedan en el dispositivo (IndexedDB); no hay backend.

App: https://rhanuch.github.io/peak-pace-app/

## Local

Requiere Node 24 (`.nvmrc`).

```sh
npm install
npm run dev       # desarrollo (sin service worker)
npm test
npm run build && npm run preview   # build de producción, con offline
```

## Deploy

Cada push a `main` corre tests y build, y publica en GitHub Pages (`.github/workflows/ci.yml`).
