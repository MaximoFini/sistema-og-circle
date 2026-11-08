# Tasks: Tracking de la landing y métricas en el admin

**Status:** Approved (2026-11-07)
**Last updated:** 2026-11-07
**Design:** [design.md](./design.md)

Las tareas están ordenadas por dependencia: las primeras desbloquean las siguientes. Se marcan a medida que se completan, así este archivo queda como registro del avance.

**Tickets en Plane** (índice VGRP-91):

| Ticket | Tareas |
|---|---|
| VGRP-92 | T1–T3: cuentas y claves |
| VGRP-93 | T4–T6: base de tracking de la landing |
| VGRP-94 | T7–T10: eventos de la landing |
| VGRP-95 | T11–T14: base de servidor de la plataforma |
| VGRP-96 | T15–T17: registro, checkout y pago |
| VGRP-97 | T18–T19: analytics en auth y tráfico interno |
| VGRP-98 | T20–T21: capa de métricas |
| VGRP-99 | T22–T24: pantalla de métricas y link a grabaciones |
| VGRP-100 | T25: políticas de privacidad |
| VGRP-101 | T26: QA de punta a punta |

Cada tarea dice en qué repo va: **[L]** = `landing-og`, **[P]** = `sistema-og-circle`.

Verificación en cada tarea con código:
- **[P]:** `biome ci` (con el código de salida real), `tsc --noEmit` y los tests que se tocaron (vitest).
- **[L]:** `npm run lint` y `npm run build`. No tiene suite de tests, así que lo que se puede probar se prueba en el navegador con el dev server.

Los bloques B y C se pueden hacer en paralelo. D necesita B y C en producción para tener datos reales, pero se puede desarrollar antes contra datos de prueba.

## A. Cuentas y configuración (externo, del cliente)

- [ ] **T1 — Crear el proyecto de PostHog con el mail de VeGroup y pedir las claves**
  Satisfies: Constraints (cuentas del cliente)
  Notes:
  - Región **US**. Agregarnos como miembros.
  - Ajustes del proyecto:
    - autocapture **off**;
    - session recording **on** con "mask all inputs" y duración mínima de 3 s;
    - heatmaps **on**;
    - dominios autorizados para grabación: `ogcircle.com.ar` y `plataforma.ogcircle.com.ar`;
    - "Filter out internal and test users" = `es_interno = true` y `$host` no contiene `localhost` / `vercel.app`.
  - Generar una Personal API key con scope solo `query:read`.
  - Entregables: `NEXT_PUBLIC_POSTHOG_KEY`, `POSTHOG_PROJECT_ID`, `POSTHOG_PERSONAL_API_KEY`.

- [ ] **T2 — Pedir el Pixel y el token de Conversions API del Business Manager de VeGroup**
  Satisfies: US-4
  Notes:
  - Entregables: `NEXT_PUBLIC_META_PIXEL_ID` y `META_CAPI_TOKEN`.
  - Opcional, para QA: `META_TEST_EVENT_CODE`, que permite ver los eventos de prueba en Events Manager sin ensuciar los reales.
  - Verificar el dominio `ogcircle.com.ar` en el Business Manager si todavía no está.

- [ ] **T3 — Variables de entorno en los dos proyectos de Vercel y en los `.env.example`**
  Satisfies: US-9 (sin dev/preview)
  Depends on: T1, T2
  Notes:
  - Cargar solo en Production; Preview y Development quedan sin claves, y por lo tanto en no-op.
  - Documentar cada variable en los `.env.example` de los dos repos, con el mismo estilo de comentarios que ya tienen.

## B. Landing [L]

- [ ] **T4 — Catálogo y `track` tipado**
  Satisfies: US-8 (catálogo), US-9
  Notes:
  - `app/lib/analytics/catalogo.ts`: tipos `Seccion`, `PerfilTriage`, `UbicacionWhatsapp` y `EventosLanding`, según design.md § Catálogo.
  - `app/lib/analytics/track.ts`: cola en memoria hasta que cargue PostHog; nunca tira error.
  - `app/lib/analytics/attrs.ts`: `trackAttrs`.
  - Agregar `pregunta_id` (slug estable) a cada FAQ en `app/data/faqs.ts`.
  - Verificar que un evento o una propiedad fuera del catálogo no compila.

- [ ] **T5 — Proxy `/ingest` y entorno en `next.config.js`**
  Satisfies: US-9 (proxy, sin dev/preview)
  Notes:
  - Rewrites `/ingest/static/:path*` → `https://us-assets.i.posthog.com/static/:path*` y `/ingest/:path*` → `https://us.i.posthog.com/:path*`.
  - `skipTrailingSlashRedirect: true`.
  - `env.NEXT_PUBLIC_APP_ENV` desde `VERCEL_ENV`.
  - No tocar los headers existentes ni `reactStrictMode`.

- [ ] **T6 — `Analytics.tsx` con carga diferida de PostHog y del Pixel**
  Satisfies: US-2 (pageview), US-4 (PageView), US-5 (grabación landing), US-8 (bots), US-9
  Depends on: T4, T5
  Notes:
  - `'use client'`, renderiza `null`, se monta en `app/layout.tsx`.
  - Espera `load` + `requestIdleCallback`, igual que `MoonLoader`.
  - Inicializa solo si es producción y el host es `ogcircle.com.ar`.
  - Config de posthog-js:
    - `api_host: '/ingest'`, `ui_host: 'https://us.posthog.com'`;
    - `capture_pageview: 'history_change'`, `capture_pageleave: true`;
    - `autocapture: false`, `enable_heatmaps: true`;
    - `session_recording.maskAllInputs: true`;
    - `cross_subdomain_cookie: true`, `person_profiles: 'always'`.
  - Script del Pixel con `PageView`.
  - Si viene `?og_interno=1`: cookie `og_interno=1` en `.ogcircle.com.ar` (1 año) y `$set es_interno`. Si la cookie ya existe, también se hace `$set`.
  - Medir con Lighthouse antes y después: el LCP y el JS inicial no pueden empeorar.

- [ ] **T7 — Secciones vistas con `IntersectionObserver` y `ViewContent`**
  Satisfies: US-2 (secciones), US-4 (ViewContent)
  Depends on: T6
  Notes:
  - Agregar `data-seccion` a las 11 secciones en `page.tsx` (hero, triage, faq y footer no tienen `id`). No cambia nada visible.
  - En `Analytics.tsx`: umbral del 40%, una vez por sección y por pageview.
  - En `precios`, mandar además `fbq('track','ViewContent')`.

- [ ] **T8 — Clicks de CTAs de registro y de WhatsApp**
  Satisfies: US-1 (origen sin cambios), US-2 (CTAs, WhatsApp)
  Depends on: T6
  Notes:
  - `trackAttrs` en los CTAs de `page.tsx` (hero y precios) y en los links de WhatsApp (no-es-para-vos y footer); listener delegado en `Analytics.tsx`.
  - `track()` directo en:
    - `SiteHeader` (nav y menú mobile);
    - `WhatsAppFloat`;
    - "Enviar por WhatsApp" del FAQ (`ubicacion: faq_pregunta`, **sin texto**).
  - Confirmar que `href`/`?origen=` quedan idénticos.

- [ ] **T9 — Triage, FAQ, demo y stepper**
  Satisfies: US-2 (triage, FAQ, demo, stepper)
  Depends on: T6
  Notes:
  - Triage (`page.tsx`): `trackAttrs` con el perfil; el listener además hace `$set perfil_triage`.
  - `FaqList`: `faq_abierta` solo al abrir.
  - `DemoModal`/`CostCalculator`: `demo_abierta` con disparador (agregar `detail` al `CustomEvent`), `demo_cerrada` con los segundos (tope 1800) y `demo_cta_click` en `DemoFlow`.
  - `ProblemStepper`: `problema_paso`, `problema_ver_todo` y `problema_cta_click`.

- [ ] **T10 — Probar sin JS y con adblocker**
  Satisfies: US-9 (sin JS funciona)
  Depends on: T7, T8, T9
  Notes:
  - Con JS desactivado, la página se ve y navega igual que hoy.
  - Con uBlock, los eventos pasan por `/ingest`.
  - En dev y en preview no sale ningún evento.

## C. Plataforma [P]

- [ ] **T11 — Migración `profiles.meta_contexto`**
  Satisfies: US-4 (datos para CAPI)
  Notes:
  - `jsonb`, nullable, con comentario (design.md § Data model). Sin permisos para el usuario: solo `service_role`.
  - Regenerar `lib/database.types.ts`.

- [ ] **T12 — Catálogo de servidor y `lib/analytics/server.ts`**
  Satisfies: US-3, US-8 (catálogo)
  Depends on: T3
  Notes:
  - Agregar `posthog-node`.
  - `capturarServidor`, `unirVisitante`, `marcarInterno`: usan `captureImmediate`, nunca rechazan, reportan a Sentry y son no-op sin claves.
  - `lib/analytics/cookies.ts`: lee el anon id de `ph_<token>_posthog`, `_fbp` y `_fbc`.
  - Tests unitarios: no-op sin claves; un error de red no propaga; parseo de la cookie (válida, corrupta, ausente).

- [ ] **T13 — `lib/analytics/meta-capi.ts`**
  Satisfies: US-4 (CAPI, hasheo)
  Depends on: T3
  Notes:
  - Normalizar email (trim + lowercase) y teléfono (solo dígitos, con 54) antes de SHA-256.
  - `action_source: 'website'`; `event_source_url`; `test_event_code` si existe la variable.
  - Nunca rechaza.
  - Tests: hash correcto con vectores conocidos; nunca se manda email ni teléfono en claro; no-op sin token.

- [ ] **T14 — Proxy `/ingest` y exclusión en el middleware**
  Satisfies: US-9 (proxy)
  Notes:
  - Rewrites en `next.config.ts` (los mismos que en T5) y `skipTrailingSlashRedirect`.
  - Excluir `ingest` en el `matcher` de `middleware.ts`.
  - Test en `middleware.test.ts`: `/ingest/e` no pasa por el gating y `/ingestx` sigue protegido.

- [ ] **T15 — Registro: alias, `registro_completado`, `meta_contexto` y `CompleteRegistration`**
  Satisfies: US-1 (ligar registro), US-3 (registro, una vez, sin bloquear), US-4 (CompleteRegistration), US-8 (es_prueba interno)
  Depends on: T11, T12, T13
  Notes:
  - `guardarOrigenSiFalta` pasa a devolver `{ esPrimerAlta: boolean, origen }` (con `.select()` en el UPDATE).
  - Si es el primer alta, dentro de `after()`:
    - `unirVisitante`;
    - `capturarServidor('registro_completado', {metodo, origen})` con `$set origen_registro`;
    - guardar `meta_contexto` (fbp, fbc, UA, IP de `x-forwarded-for`);
    - `enviarEventoMeta('CompleteRegistration', eventId: registro_<id>)`;
    - si `es_prueba`, `marcarInterno`.
  - Aplica en `registrarse()` y en `app/auth/callback/google/route.ts`.
  - Tests: el doble callback no duplica; si falla PostHog o Meta, el redirect sale igual.

- [ ] **T16 — Checkout: `checkout_iniciado` y refresco de `meta_contexto`**
  Satisfies: US-3 (paso "fueron a pagar"), US-4
  Depends on: T11, T12
  Notes:
  - En `app/(app)/comprar/_actions.ts`, junto al `track` de Vercel que ya existe (no se saca).
  - Es best-effort.

- [ ] **T17 — Webhook: `pago_confirmado` y `Purchase`**
  Satisfies: US-1 (ligar pago), US-3 (pago, servidor, una vez), US-4 (Purchase)
  Depends on: T12, T13, T16
  Notes:
  - Dentro del `if (esPrimerRegistro)` de `app/api/webhooks/mercadopago/route.ts`, junto a `track('pago_aprobado')`.
  - `capturarServidor(userId,'pago_confirmado',{nivel, monto, moneda:'ARS'})`.
  - Leer email, teléfono y `meta_contexto`, y mandar `Purchase` con `event_id: pago_<paymentId>`.
  - Tests en `route.test.ts`: un reintento no manda nada; si falla PostHog o Meta, el webhook igual responde 200.

- [ ] **T18 — `AuthAnalytics.tsx` en el layout de `(auth)`**
  Satisfies: US-4 (Pixel en registro), US-5 (grabación solo en auth)
  Depends on: T12, T14
  Notes:
  - Misma config que la landing, pero con `disable_session_recording: true`: `startSessionRecording()` solo en `/registro` y `/login`, y `stop` al salir.
  - Pixel con `PageView`.
  - No se carga fuera de `(auth)`. Verificar que `/dashboard` y `/admin` no piden nada a `/ingest`.

- [ ] **T19 — Marcar admins como tráfico interno**
  Satisfies: US-8 (interno)
  Depends on: T12
  Notes:
  - En `requireAdminPage()`: si no está la cookie `og_interno`, setearla en `.ogcircle.com.ar` y llamar a `marcarInterno(userId)` en `after()`.
  - Test: la segunda carga no vuelve a llamar a PostHog.

## D. Métricas en el admin [P]

- [ ] **T20 — Cliente HogQL con caché y filtros de calidad**
  Satisfies: US-6 (server-only, errores), US-8 (misma definición)
  Depends on: T3
  Notes:
  - `lib/metricas/posthog-query.ts` (`server-only`):
    - POST a `/api/projects/{id}/query/`;
    - timeout de 10 s y error `ErrorMetrica`;
    - `unstable_cache` con revalidate de 900 s.
  - `lib/metricas/filtros.ts`: fragmento HogQL único.
  - Tests con `fetch` mockeado: 2xx, 4xx/5xx y timeout. La key no aparece en ningún módulo importable desde el cliente.

- [ ] **T21 — `definiciones.ts` y `lectura.ts`: todas las métricas con su texto**
  Satisfies: US-6 (KPIs, embudo, cortes, secciones, señales), US-7 (explicación, sin jerga, lectura, muestra mínima)
  Depends on: T20
  Notes:
  - Una `DefinicionMetrica` por tarjeta de la tabla de design.md § Métricas del admin, con `titulo`, `explicacion`, `paraQueSirve`, `glosario`, `consulta`, `muestraMinima` (30 personas) y `lectura`.
  - Embudo de 6 pasos con ventana de 30 días y cortes por canal, campaña, perfil y origen.
  - Tests de `lectura` y `muestraMinima` con datos fijos: frases correctas y el mensaje de "pocos datos" por debajo de 30.
  - **Revisar los textos con alguien no técnico antes de cerrar.**

- [ ] **T22 — Componentes visuales**
  Satisfies: US-6 (gráficos propios), US-7
  Notes:
  - En `app/admin/metricas/_componentes/`:
    - `TarjetaKpi`;
    - `Embudo` (barras con la caída entre pasos);
    - `BarrasHorizontales`;
    - `Explicacion` (qué es / para qué sirve / glosario, desplegable);
    - `LecturaAutomatica`;
    - `EstadoPocosDatos`;
    - `ErrorTarjeta`.
  - SVG/CSS con primitivas glass vía `composes`, sin librería de gráficos.
  - Accesible: los números también en texto, sin depender solo del color.

- [ ] **T23 — Página `/admin/metricas` y entrada en el nav**
  Satisfies: US-6 (página solo admin, rango, errores)
  Depends on: T21, T22
  Notes:
  - Server component, `?rango=7|30|90` validado con zod (por defecto 30).
  - Cada tarjeta en su propio `Suspense` + error boundary.
  - Sumar "Métricas" a `AdminNav.tsx`.
  - Test: un no-admin no accede (ya lo cubre el layout, pero se verifica).

- [ ] **T24 — Link a las grabaciones en `/admin/usuarios/[id]`**
  Satisfies: US-5 (link)
  Depends on: T3
  Notes:
  - "Ver sus sesiones grabadas" → `https://us.posthog.com/project/{id}/person/{userId}#activeTab=sessionRecordings`, en pestaña nueva.
  - Oculto si falta `POSTHOG_PROJECT_ID`.

## E. Legal

- [ ] **T25 — Actualizar las políticas de privacidad [L] y [P]**
  Satisfies: US-9 (privacidad)
  Notes:
  - Agregar:
    - analytics (PostHog, región EE.UU.: transferencia internacional);
    - grabación de sesiones con campos enmascarados;
    - Meta Pixel y Conversions API (datos hasheados);
    - cookies usadas;
    - cómo pedir la baja (Ley 25.326).
  - El texto lo valida VeGroup antes de publicar.

## F. Verificación

- [ ] **T26 — QA de punta a punta en producción**
  Satisfies: US-8 (verificación), todas las US
  Depends on: B, C, D y E completos
  Notes:
  - Con una cuenta de prueba y `META_TEST_EVENT_CODE`:
    1. Entrar con `?utm_source=qa&utm_campaign=qa-bloque17&fbclid=test`.
    2. Disparar cada evento del catálogo y tildarlo en un checklist (PostHog Live events + Events Manager).
    3. Registrarse con email y con Google, y confirmar que es la misma persona que navegó la landing.
    4. Pagar con MP de prueba, reenviar el webhook y confirmar que `pago_confirmado` y `Purchase` hay uno solo de cada uno.
    5. Ver la grabación (inputs enmascarados) y que `/dashboard` no se grabó.
    6. Verificar que la cuenta de QA queda excluida por `es_interno`.
  - El admin de métricas recién se considera confiable cuando este checklist da todo OK.
  - Dejar el checklist resultante en `specs/bloque-17-tracking-landing/qa.md`.
