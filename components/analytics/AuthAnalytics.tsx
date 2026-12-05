"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Tracking de cliente para `(auth)` (Bloque 17, T18): PostHog + Pixel de Meta,
 * SOLO en `/login` y `/registro`. Se monta en `app/(auth)/layout.tsx` — ese es
 * el ÚNICO lugar: `/dashboard`, `/admin` y el resto de la plataforma no
 * renderizan este componente, así que no cargan ni posthog-js ni el Pixel ni
 * pegan nunca a `/ingest`. No lo confirma este archivo (no hay nada que
 * confirmar desde adentro de un componente que, por construcción, no existe
 * fuera de `(auth)`); lo confirma un test de ese layout.
 *
 * `'use client'`, renderiza `null`: es puro side-effect, mismo patrón que
 * `LimpiarCacheDatos` en este mismo route group.
 *
 * Carga diferida: `posthog-js` (que pesa) recién se importa después de que la
 * página ya cargó (`load` + `requestIdleCallback`, con fallback a
 * `setTimeout` si el navegador no tiene `requestIdleCallback` — Safari,
 * notablemente). Mismo criterio que el `Analytics.tsx` de la landing
 * (design.md § Componentes por repo / landing-og): no sumarle JS al camino
 * crítico del login/registro.
 *
 * Diferencia explícita con la landing (eso es lo que pide T18): la grabación
 * de sesión arranca APAGADA (`disable_session_recording: true` en el init) y
 * se prende/apaga a mano según la ruta actual, nunca por default — acá SÍ hay
 * más de una ruta bajo `(auth)` donde este componente vive (`/login` y
 * `/registro`, y lo que venga después, como `/recuperar`), y la consigna es
 * grabar sólo esas dos.
 */

const RUTAS_CON_GRABACION = ["/registro", "/login"];

/** Exportada para poder testear la regla de rutas sin montar el componente
 *  entero (que depende de `usePathname()` y de `posthog-js`). */
export function debeGrabarSesion(pathname: string | null): boolean {
  if (!pathname) return false;
  return RUTAS_CON_GRABACION.some((r) => pathname === r || pathname.startsWith(`${r}/`));
}

/** `requestIdleCallback` con fallback a `setTimeout` (mismo patrón que la landing). */
function alCargarOcioso(cb: () => void): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(cb);
  } else {
    setTimeout(cb, 0);
  }
}

type FbqFn = ((...args: unknown[]) => void) & {
  queue: unknown[][];
  loaded: boolean;
  version: string;
};

/** Inyecta el script estándar del Pixel de Meta una sola vez y dispara `PageView`. */
function inicializarPixel(pixelId: string): void {
  const w = window as typeof window & { fbq?: FbqFn; _fbq?: unknown };
  if (w.fbq) {
    w.fbq("track", "PageView");
    return;
  }

  // Snippet estándar de Meta Pixel, adaptado: acá no hace falta el shim de
  // `fbq.callMethod`/cola completo porque el script se carga antes de llamar
  // a `fbq(...)` (no hay un `fbq('init', ...)` disparado en paralelo que
  // necesite encolarse) — simplemente se espera a que cargue.
  const n = ((...args: unknown[]) => {
    n.queue.push(args);
  }) as FbqFn;
  n.queue = [];
  n.loaded = true;
  n.version = "2.0";
  w.fbq = n;
  w._fbq = n;

  const script = document.createElement("script");
  script.async = true;
  script.src = "https://connect.facebook.net/en_US/fbevents.js";
  script.onload = () => {
    w.fbq?.("init", pixelId);
    w.fbq?.("track", "PageView");
  };
  document.head.appendChild(script);
}

export function AuthAnalytics() {
  const pathname = usePathname();

  // Carga diferida de posthog-js + Pixel: una sola vez, después de que la
  // página terminó de cargar.
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_APP_ENV !== "production") return;

    const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
    if (!posthogKey && !pixelId) return;

    let cancelado = false;

    const iniciar = () => {
      if (cancelado) return;

      if (posthogKey) {
        import("posthog-js").then(({ default: posthog }) => {
          if (cancelado) return;
          posthog.init(posthogKey, {
            api_host: "/ingest",
            ui_host: "https://us.posthog.com",
            capture_pageview: "history_change",
            capture_pageleave: true,
            autocapture: false,
            enable_heatmaps: true,
            // Apagada por default: sólo se prende en /login y /registro, ver
            // el efecto de abajo.
            disable_session_recording: true,
            session_recording: { maskAllInputs: true },
            cross_subdomain_cookie: true,
            person_profiles: "always",
          });
        });
      }

      if (pixelId) {
        inicializarPixel(pixelId);
      }
    };

    if (document.readyState === "complete") {
      alCargarOcioso(iniciar);
    } else {
      window.addEventListener("load", () => alCargarOcioso(iniciar), { once: true });
    }

    return () => {
      cancelado = true;
    };
    // Sólo una vez: init de PostHog y del Pixel no se repite entre
    // navegaciones dentro de (auth) (posthog-js ya trackea los pageviews
    // siguientes solo, vía `capture_pageview: 'history_change'`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Prender/apagar la grabación de sesión según la ruta actual. Corre en un
  // efecto separado del de arriba porque depende de `pathname` (cambia en
  // cada navegación), mientras que el init de PostHog es una sola vez.
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_APP_ENV !== "production") return;
    if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;

    let cancelado = false;
    const grabar = debeGrabarSesion(pathname);

    import("posthog-js").then(({ default: posthog }) => {
      if (cancelado) return;
      if (grabar) {
        posthog.startSessionRecording();
      } else {
        posthog.stopSessionRecording();
      }
    });

    // Al desmontar (navegar fuera de (auth), p.ej. a /dashboard tras login) o
    // al re-ejecutar este efecto por un cambio de `pathname`, se apaga la
    // grabación incondicionalmente: si la ruta nueva también grabara, el
    // `import().then()` de arriba (que corre para esa ruta nueva) la vuelve a
    // prender. Así nunca queda una grabación encendida de una ruta en la que
    // este componente ya no está montado.
    return () => {
      cancelado = true;
      import("posthog-js").then(({ default: posthog }) => {
        posthog.stopSessionRecording();
      });
    };
  }, [pathname]);

  return null;
}
