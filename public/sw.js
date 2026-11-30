// Service worker de la PWA — mínimo a propósito.
//
// Su único trabajo es hacer la app instalable. NO cachea nada ni intercepta
// `fetch`: las pantallas muestran planes, pagos y datos por usuario, y servir
// una copia vieja (o la de otra sesión) sería peor que no tener modo offline.
// Si algún día se agrega caché, hacerlo por allowlist de assets estáticos y
// medirlo contra docs/RENDIMIENTO.md.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
