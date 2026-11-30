"use client";

import { useEffect } from "react";

// Registra `public/sw.js` para que el navegador ofrezca instalar la app.
// Sólo en producción: en dev un SW activo complica el hot reload y no aporta.
export function RegistrarServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Sin SW la app sigue funcionando igual; sólo no es instalable.
    });
  }, []);

  return null;
}
