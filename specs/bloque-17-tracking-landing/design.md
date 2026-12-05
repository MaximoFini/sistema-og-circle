# Design: Tracking de la landing y métricas en el admin

**Status:** Approved (2026-11-07)
**Last updated:** 2026-11-07
**Requirements:** [requirements.md](./requirements.md)

## Overview

Un solo proyecto de PostHog (región US, cuenta de VeGroup) recibe eventos de los dos sitios. La cookie de PostHog vive en `.ogcircle.com.ar`, así que el visitante anónimo de la landing es la misma persona cuando llega a `plataforma.ogcircle.com.ar`. Al registrarse, el **servidor** de la plataforma une ese visitante anónimo con el `user.id` de Supabase y, desde ahí, el registro y el pago se mandan desde el servidor con ese mismo id.

Meta recibe `PageView` y `ViewContent` del Pixel en el navegador, y `CompleteRegistration` y `Purchase` por la Conversions API desde el servidor.

El `/admin/metricas` consulta PostHog desde el servidor (HogQL), cachea 15 minutos y dibuja componentes propios. Cada métrica se define **una sola vez** en un módulo que tiene la consulta, el título, la explicación en lenguaje natural, la frase de lectura automática y el mínimo de datos para mostrarla.

## Architecture

```mermaid
graph LR
  subgraph Landing [ogcircle.com.ar · landing-og]
    LA[Analytics.tsx<br/>carga diferida] --> LT[track tipado<br/>catálogo]
    LT --> LPX[/ingest proxy/]
    LA --> PIX1[Meta Pixel]
  end
  subgraph Plataforma [plataforma.ogcircle.com.ar · sistema-og-circle]
    AU[Páginas /registro /login<br/>posthog-js + Pixel] --> PPX[/ingest proxy/]
    SA[Registro email · callback Google] --> SRV[lib/analytics/server.ts]
    CK[comprar/_actions · checkout] --> SRV
    WH[Webhook Mercado Pago] --> SRV
    ADM[/admin/metricas] --> Q[lib/metricas/<br/>definiciones + consulta]
  end
  LPX --> PH[(PostHog US)]
  PPX --> PH
  SRV -->|posthog-node| PH
  SRV -->|Conversions API| META[(Meta)]
  PIX1 --> META
  Q -->|HogQL · Personal API key| PH
  ADM -.link.-> PH
```

### Componentes por repo

**landing-og**
- `app/lib/analytics/catalogo.ts`: tipos del catálogo de eventos de la landing (ver § Catálogo).
- `app/lib/analytics/track.ts`: `track(evento, props)` tipado. Mientras PostHog no cargó, encola en memoria y vacía la cola al cargar. Nunca tira error.
- `app/lib/analytics/attrs.ts`: `trackAttrs(evento, props)` devuelve `data-*` tipados para los elementos que se renderizan en `page.tsx` (server component, sin `onClick`).
- `app/components/Analytics.tsx` (`'use client'`, renderiza `null`, se monta en `layout.tsx`):
  - espera `load` + `requestIdleCallback` (mismo patrón que `MoonLoader`) y recién ahí hace `import('posthog-js')` y agrega el script del Pixel;
  - solo inicializa si `NEXT_PUBLIC_APP_ENV === 'production'` y el host es `ogcircle.com.ar`;
  - tiene un listener de clicks delegado en `document` que lee los `data-evento`/`data-props`;
  - tiene un `IntersectionObserver` sobre los `[data-seccion]` (una vez por sección y por pageview).
- Los client components que ya existen (`FaqList`, `DemoModal`, `CostCalculator`, `ProblemStepper`, `WhatsAppFloat`, `SiteHeader`) llaman a `track()` directo.
- `next.config.js`: rewrites `/ingest/*` → PostHog, `skipTrailingSlashRedirect: true` y `env.NEXT_PUBLIC_APP_ENV` desde `VERCEL_ENV` (igual que en la plataforma).
- `page.tsx`: agregar `data-seccion` a cada sección (hero, triage, faq y footer hoy no tienen `id`) y `trackAttrs` a los CTAs de registro y a los links de WhatsApp. No cambia nada visible.

**sistema-og-circle**
- `lib/analytics/catalogo.ts`: tipos de los eventos de servidor y de las páginas de auth.
- `lib/analytics/server.ts` (`server-only`):
  - `capturarServidor(userId, evento, props)` con `posthog-node` (`captureImmediate`, apto para serverless);
  - `unirVisitante(userId, anonId)` (alias);
  - `marcarInterno(userId)`.
  - Todo best-effort: atrapa errores y los reporta a Sentry.
- `lib/analytics/meta-capi.ts` (`server-only`): `enviarEventoMeta({ nombre, eventId, userData, customData })`. Normaliza y hashea email/teléfono con SHA-256 y hace POST a `graph.facebook.com/v21.0/{PIXEL_ID}/events`.
- `lib/analytics/cookies.ts`: lee del request el `distinct_id` anónimo (cookie `ph_<token>_posthog`), `_fbp` y `_fbc`.
- `components/analytics/AuthAnalytics.tsx`: posthog-js + Pixel solo en el layout de `(auth)`; graba sesión solo en `/registro` y `/login`.
- `middleware.ts`: excluir `ingest` del `matcher` (no necesita sesión ni JWT), con un test.
- `next.config.ts`: los mismos rewrites `/ingest/*`.
- `lib/metricas/`:
  - `posthog-query.ts` (`server-only`): cliente HogQL y caché;
  - `definiciones.ts`: una entrada por métrica;
  - `filtros.ts`: los filtros de calidad, en un solo lugar;
  - `lectura.ts`: helpers de frases.
- `app/admin/metricas/page.tsx` + componentes en `app/admin/metricas/_componentes/` (KPI, embudo, barras horizontales, explicación, estado vacío/error), hechos con las primitivas glass del repo.
- `AdminNav.tsx`: sumar "Métricas".
- `app/admin/usuarios/[id]/page.tsx`: link "Ver sus sesiones grabadas" a la ficha de la persona en PostHog.
- Migración: columna `profiles.meta_contexto` (ver § Data model).
- `privacidad/page.tsx` en los dos repos.

## Data model

### Supabase — una columna nueva

```sql
alter table public.profiles
  add column meta_contexto jsonb;
comment on column public.profiles.meta_contexto is
  'Último contexto del navegador para la Conversions API de Meta: '
  '{fbp, fbc, user_agent, ip, actualizado}. Se escribe en el registro y al '
  'iniciar checkout; lo lee el webhook de MP (que no tiene cookies ni UA). '
  'Sólo service_role.';
```

¿Por qué hace falta? Meta exige `client_user_agent` en los eventos de sitio web, y el webhook de Mercado Pago no tiene el navegador del usuario. Sin esto, `Purchase` llega sin forma de matchear contra el anuncio. Es una columna `jsonb` y no cuatro, porque es un dato opaco que solo consume la integración con Meta.

### PostHog — propiedades de persona

| Propiedad | Quién la escribe | Para qué |
|---|---|---|
| `$initial_utm_*`, `$initial_referring_domain`, `$initial_fbclid` | posthog-js automático (`$set_once`) | Atribución de primer contacto (US-1) |
| `perfil_triage` | landing, en `triage_elegido` (`$set`, el último gana) | Cortar por perfil (US-2) |
| `origen_registro` | servidor en `registro_completado` | Cortar por CTA (US-6) |
| `es_interno` | servidor al entrar un admin o un usuario `es_prueba`; landing con `?og_interno=1` | Excluir tráfico interno (US-8) |

### Catálogo de eventos

Es la fuente de verdad (US-8) y se replica como tipos TypeScript en cada repo. Los nombres están en español, en snake_case y en pasado o sustantivo. Ninguna propiedad es texto libre.

**Landing (navegador)**

| Evento | Cuándo | Propiedades |
|---|---|---|
| `$pageview` / `$pageleave` | automático (`capture_pageview: 'history_change'`) | El `$pageleave` trae `$prev_pageview_max_scroll_percentage`, que da el scroll máximo sin evento propio |
| `seccion_vista` | primera vez que ≥40% de la sección entra en pantalla, en esa pageview | `seccion`: `hero \| triage \| problema \| pilares \| calculadora \| partners \| nosotros \| no_es_para_vos \| precios \| faq \| footer` |
| `cta_registro_click` | clic en un CTA de registro | `origen`: `OrigenCta` de `lib/site.ts` |
| `triage_elegido` | clic en una columna del triage | `perfil`: `nunca_importe \| me_fue_mal \| quiero_escalar` |
| `whatsapp_click` | clic en un link a `wa.me` (incluye "Enviar por WhatsApp" del FAQ) | `ubicacion`: `flotante \| no_es_para_vos \| footer \| faq_pregunta` |
| `faq_abierta` | se abre una pregunta (no al cerrarla) | `pregunta_id` (slug estable en `data/faqs.ts`) |
| `demo_abierta` | se abre el modal | `disparador`: `nav \| boton` |
| `demo_cerrada` | se cierra el modal | `segundos` (entero, con tope de 1800) |
| `demo_cta_click` | "Ver qué incluye" | — |
| `problema_paso` | se avanza a un paso del stepper | `paso` (1..N) |
| `problema_ver_todo` | "ver todo" | — |
| `problema_cta_click` | CTA final del stepper | — |

**Plataforma**

| Evento | Dónde | Propiedades |
|---|---|---|
| `$pageview` | navegador, solo en las páginas de `(auth)` | — |
| `registro_completado` | servidor: `registrarse()` y el callback de Google, solo en el primer alta | `metodo`: `email \| google`, `origen` |
| `checkout_iniciado` | servidor: `comprar/_actions.ts` (ya existe en Vercel Analytics; se suma acá) | `nivel` |
| `pago_confirmado` | servidor: webhook de MP, solo si `esPrimerRegistro` | `nivel`, `monto` (número), `moneda`: `ARS` |

**Meta**

| Evento | Canal | `event_id` |
|---|---|---|
| `PageView` | Pixel (landing y páginas de `(auth)`) | automático |
| `ViewContent` | Pixel, junto con `seccion_vista{precios}` | automático |
| `CompleteRegistration` | CAPI desde el servidor | `registro_<userId>` |
| `Purchase` | CAPI desde el servidor, con `value` y `currency: ARS` | `pago_<paymentId>` |

## Interfaces / contracts

### Landing · `track`

```ts
type EventosLanding = {
  seccion_vista: { seccion: Seccion };
  cta_registro_click: { origen: OrigenCta };
  triage_elegido: { perfil: PerfilTriage };
  whatsapp_click: { ubicacion: UbicacionWhatsapp };
  faq_abierta: { pregunta_id: string };
  demo_abierta: { disparador: 'nav' | 'boton' };
  demo_cerrada: { segundos: number };
  demo_cta_click: Record<string, never>;
  problema_paso: { paso: number };
  problema_ver_todo: Record<string, never>;
  problema_cta_click: Record<string, never>;
};
export function track<E extends keyof EventosLanding>(evento: E, props: EventosLanding[E]): void;
export function trackAttrs<E extends keyof EventosLanding>(evento: E, props: EventosLanding[E]):
  { 'data-evento': E; 'data-props': string };
```

- **Errores:** ninguno hacia afuera. Si PostHog no carga (adblocker que pasa igual, error de red, no es producción), los eventos se descartan en silencio.

### Plataforma · servidor

```ts
capturarServidor<E extends keyof EventosServidor>(userId: string, evento: E, props: EventosServidor[E]): Promise<void>
unirVisitante(userId: string, anonId: string | null): Promise<void>   // no-op si anonId es null
marcarInterno(userId: string): Promise<void>
enviarEventoMeta(e: {
  nombre: 'CompleteRegistration' | 'Purchase';
  eventId: string;
  usuario: { email?: string; telefono?: string; externalId: string;
             fbp?: string; fbc?: string; userAgent: string; ip?: string };
  datos?: { value: number; currency: 'ARS' };
  urlOrigen: string;
}): Promise<void>
```

- Todas resuelven siempre (nunca rechazan). Los errores van a `console.error` y a Sentry, con el mismo criterio que hoy tiene `track('pago_aprobado')`.
- Si falta `POSTHOG_*` o `META_*` en el entorno, son no-op. Mismo fail-open que Sentry.

### Plataforma · consulta de métricas

```ts
// lib/metricas/posthog-query.ts
consultarHogQL<T>(sql: string, valores: Record<string, unknown>): Promise<T[]>
// POST https://us.posthog.com/api/projects/{POSTHOG_PROJECT_ID}/query/
// body: { query: { kind: 'HogQLQuery', query: sql, values: valores } }
// Authorization: Bearer POSTHOG_PERSONAL_API_KEY (scope: query:read)
// Cacheado con unstable_cache, revalidate 900 s, clave = sql + valores.

// lib/metricas/definiciones.ts
type DefinicionMetrica<T> = {
  id: string;
  titulo: string;               // sin jerga: "Personas que entraron a la landing"
  explicacion: string;          // qué es
  paraQueSirve: string;         // qué decisión ayuda a tomar
  glosario?: Record<string, string>; // términos inevitables: "Campaña (UTM)": "..."
  consulta: (rango: Rango) => Promise<T>;
  muestraMinima: (datos: T) => { suficiente: boolean; n: number };
  lectura: (datos: T) => string; // "Solo 3 de cada 10 llegan a Precios."
};
```

- **Errores:** HTTP ≠ 2xx o timeout de 10 s → `ErrorMetrica`. Cada tarjeta está envuelta en su propio error boundary + `Suspense`: si una consulta falla, esa tarjeta muestra "No pudimos traer este dato ahora. Probá en unos minutos." y el resto de la página carga igual.
- **Rango:** `?rango=7|30|90` (por defecto 30), validado con zod. Si viene un valor inválido se usa 30.
- **Muestra mínima:** si el denominador tiene menos de **30 personas**, la tarjeta no muestra porcentajes: "Todavía hay pocos datos (12 personas) para sacar conclusiones."

### Filtros de calidad (`lib/metricas/filtros.ts`)

Un único fragmento HogQL que agregan **todas** las consultas:

```sql
properties.$host IN ('ogcircle.com.ar', 'plataforma.ogcircle.com.ar')
  OR event IN ('registro_completado','checkout_iniciado','pago_confirmado')  -- servidor, sin $host
AND coalesce(person.properties.es_interno, false) = false
```

Los bots ya los descarta posthog-js antes de enviar (lista de user-agents). Además se activa "Filter out internal and test users" en el proyecto con el mismo criterio, así PostHog y el admin dan los mismos números.

### Métricas del admin (definición única)

| Tarjeta | Definición | Explicación (resumida) |
|---|---|---|
| Personas que entraron | personas únicas con `$pageview` en la landing | "Cuántas personas distintas visitaron la landing. Si alguien entra 3 veces, cuenta una." |
| Tocaron "Anotarme" | % de esas personas con algún `cta_registro_click` | "De cada 100 que entraron, cuántas mostraron interés real tocando un botón para registrarse." |
| Se registraron | personas con `registro_completado` | — |
| Pagaron | personas con `pago_confirmado` | — |
| Conversión total | pagaron ÷ entraron | "De cada 100 personas que entraron, cuántas terminaron pagando. Es el número que dice si la landing vende." |
| Embudo | entraron → vieron Precios → tocaron Anotarme → se registraron → fueron a pagar → pagaron (ventana de 30 días) | Cuánta gente se pierde en cada paso y en cuál se pierde más. |
| Embudo por… | selector: canal (`$initial_utm_source`, o dominio de referencia, o "directo"), campaña (`$initial_utm_campaign`), perfil del triage, botón de origen | "Qué canal/perfil trae gente que paga, no solo visitas." |
| Hasta dónde leen | % de personas con `seccion_vista` por sección, en el orden de la página | "Dónde deja de leer la gente." |
| Dudas más frecuentes | top de `faq_abierta` | "Qué preguntas abren más: son las dudas que el resto de la página no resolvió." |
| WhatsApp | `whatsapp_click` por ubicación | — |
| Simulador | aperturas, tiempo promedio abierto, % que toca "Ver qué incluye" | — |

"Fueron a pagar" (`checkout_iniciado`) es un paso intermedio que no estaba en el embudo de la US-3. Lo sumo porque el evento ya existe y muestra si la gente abandona en el pago.

## Key flows

### Registro: unir al visitante anónimo con el usuario

```mermaid
sequenceDiagram
  participant B as Navegador
  participant L as Landing
  participant P as Plataforma (server)
  participant PH as PostHog
  participant M as Meta CAPI
  B->>L: visita (?utm_*, fbclid)
  L->>PH: $pageview, seccion_vista… (distinct_id = anon, cookie en .ogcircle.com.ar)
  B->>P: /registro?origen=landing-hero (la cookie viaja)
  B->>P: registrarse() o callback Google
  P->>P: crear cuenta + guardarOrigenSiFalta (ya existe)
  alt primer alta (origen era null)
    P->>PH: alias(user.id ← anon)  · $set origen_registro
    P->>PH: registro_completado {metodo, origen}
    P->>P: profiles.meta_contexto = {fbp, fbc, ua, ip}
    P->>M: CompleteRegistration (event_id registro_<id>, email/tel hasheados)
  end
  P-->>B: redirect /dashboard
```

- "Primer alta" se detecta con el mismo `UPDATE … WHERE origen_registro IS NULL` de `guardarOrigenSiFalta`: se cambia para que devuelva si escribió la fila. Así un doble callback de Google no manda dos `registro_completado`.
- Si no hay cookie anónima (por ejemplo, entró directo a la plataforma con un adblocker), igual se manda `registro_completado` con el `user.id`. Ese registro queda en el embudo como "directo".
- Las llamadas a PostHog y Meta corren después de crear la cuenta y nunca bloquean el `redirect`. Se usa `after()` de Next 15 para que no sumen latencia.

### Pago confirmado

```mermaid
sequenceDiagram
  participant MP as Mercado Pago
  participant W as Webhook
  participant DB as Supabase
  participant PH as PostHog
  participant M as Meta CAPI
  MP->>W: notificación (firma válida)
  W->>DB: insertarPago (idempotente) → esPrimerRegistro
  alt approved && esPrimerRegistro
    W->>PH: pago_confirmado {nivel, monto, ARS} (distinct_id = userId)
    W->>DB: leer email, telefono, meta_contexto
    W->>M: Purchase (event_id pago_<paymentId>, value, ARS)
  end
  W-->>MP: 200
```

- Se engancha exactamente en el bloque `if (esPrimerRegistro)` que ya existe, junto a `track('pago_aprobado')`. Un reintento de MP no vuelve a mandar nada. Además, el `event_id` determinístico hace que Meta deduplique si algo se escapa.

### Marcado de tráfico interno

- `requireAdminPage()`, en cada carga del admin: si el usuario es admin y todavía no está marcado, se llama `marcarInterno(userId)`. El chequeo se hace con una cookie `og_interno=1` en `.ogcircle.com.ar` para no llamar a PostHog en cada request. La misma cookie hace que la landing mande `$set es_interno=true` al cargar.
- Usuarios con `profiles.es_prueba = true`: se marcan en `registro_completado`.
- Personas del equipo que no son admin: entran una vez a `ogcircle.com.ar/?og_interno=1`, que deja la cookie y la marca.

### Grabaciones

- Landing: `session_recording: { maskAllInputs: true }`, `enable_heatmaps: true` y duración mínima de 3 s (los rebotes instantáneos no gastan cupo de grabación).
- Plataforma: `disable_session_recording: true` por defecto. `AuthAnalytics` llama a `startSessionRecording()` solo en `/registro` y `/login`, y `stopSessionRecording()` al salir de esas rutas. Fuera de `(auth)` no se carga posthog-js.
- Link en el admin: `https://us.posthog.com/project/{id}/person/{userId}#activeTab=sessionRecordings`.

## Trade-offs and alternatives considered

| Decisión | Alternativa | Por qué no |
|---|---|---|
| **Unir visitante en el servidor** (alias en el registro) | `posthog.identify()` en el navegador al entrar al dashboard | Obliga a cargar posthog-js dentro de la app (que quedó fuera de alcance) y el flujo de Google pasa por varias redirecciones donde se puede perder. El servidor ya tiene el momento exacto del primer alta. |
| **CAPI solo desde servidor** para registro y compra | Pixel + CAPI duplicados con el mismo `event_id` (lo que pedía US-4) | Después del registro el usuario cae en `/dashboard`, donde no hay Pixel, así que habría que cargarlo en la app solo para un evento. Con `fbp`/`fbc` + email y teléfono hasheados + UA, el matcheo del servidor es igual de bueno y hay **una sola fuente** del evento (calidad > volumen). **Esto cambia un criterio de US-4: lo actualicé en requirements.md.** |
| **HogQL propio + componentes propios** | Insights guardados en PostHog y leer sus resultados | Las definiciones quedarían en la UI de PostHog, fuera del repo: alguien las edita y el admin cambia sin que nadie lo note. En código quedan versionadas, junto a su explicación. |
| **Gráficos en SVG/CSS propios** | Recharts | Los gráficos son barras, embudo y KPIs, que salen fácil con SVG/CSS. Recharts suma ~100 KB y pelea con el sistema glass (estilos inline). Si más adelante hace falta una serie temporal compleja, se reevalúa. |
| **Autocapture apagado + catálogo tipado** | Autocapture + filtrar después | Pedido explícito de calidad > volumen. Los nombres de autocapture dependen de clases/textos y se rompen con cada cambio de diseño. |
| **Proxy `/ingest` en cada dominio** | Mandar directo a `us.i.posthog.com` | Los adblockers cortan el dominio de PostHog (en este público, fácil un 20–30% de los eventos). El proxy es first-party y gratis (rewrites de Vercel). |
| **Región US** | EU | No hay requisito de residencia de datos UE, y la latencia desde AR es similar. Va mencionado en las políticas de privacidad como transferencia internacional. |
| **`meta_contexto` en `profiles`** | Pasar fbp/UA en `metadata` de la preferencia de MP | Acopla la integración con Meta al checkout y no cubre el registro. La columna es un solo lugar, y se actualiza en el checkout para tener el dato más reciente. |
| **Caché de 15 min** | Sin caché | La API de consultas de PostHog tiene límite por hora y cada carga del admin dispara unas 10 consultas. Los requirements aceptan minutos de atraso. |

## Requirement traceability

| Criterio | Dónde |
|---|---|
| US-1 UTMs/fbclid/referrer de primer contacto | `$initial_*` automáticos de posthog-js; flujo de registro (alias) |
| US-1 registro y pago ligados a la atribución | alias en el registro + `distinct_id = userId` en el webhook |
| US-1 `?origen=` sin cambios | `registroHref` no se toca; `trackAttrs` solo agrega `data-*` |
| US-1 "directo" | definición de canal en `definiciones.ts` |
| US-2 pageviews, dispositivo, país | `$pageview` + propiedades automáticas (GeoIP de PostHog) |
| US-2 secciones, scroll, CTAs, triage, WhatsApp, FAQ, demo, stepper | Catálogo · landing |
| US-2 "otra pregunta" sin texto | `whatsapp_click{faq_pregunta}`, sin propiedad de texto + `maskAllInputs` |
| US-3 registro y pago, una sola vez, sin bloquear | flujos de registro y pago; `after()`; `esPrimerRegistro`; API que nunca rechaza |
| US-4 Pixel PageView/ViewContent; CAPI registro y compra; hasheo | Catálogo · Meta; `meta-capi.ts` (**criterio de registro ajustado**, ver trade-offs) |
| US-5 grabación landing / solo auth en plataforma / inputs enmascarados / link | § Grabaciones |
| US-6 página admin, KPIs, embudo, cortes, secciones, señales, propios, server-only, errores | § Métricas del admin, `posthog-query.ts`, error boundaries |
| US-7 explicación, sin jerga, lectura automática, poca muestra | `DefinicionMetrica` (`explicacion`, `paraQueSirve`, `glosario`, `lectura`, `muestraMinima`) |
| US-8 catálogo tipado | `catalogo.ts` en los dos repos + tipos genéricos de `track` |
| US-8 bots, interno | filtros de posthog-js + `filtros.ts` + § Marcado de tráfico interno |
| US-8 contar una vez | una vez por pageview en `seccion_vista`; personas únicas en las consultas; `esPrimerRegistro`; `event_id` determinístico |
| US-8 misma definición | `definiciones.ts` única + filtro de test accounts del proyecto igual a `filtros.ts` |
| US-8 verificación | tarea de QA con checklist por evento (en tasks.md) |
| US-9 sin bloquear LCP, proxy, sin JS funciona, privacidad, sin dev/preview | `Analytics.tsx` diferido; `/ingest`; todo aditivo; políticas; chequeo de `NEXT_PUBLIC_APP_ENV` + host |

## Open questions / risks

- **Claves del cliente (bloquea la implementación, no el diseño):** Project API key y Project ID de PostHog, Personal API key con scope `query:read`, Pixel ID y token de la Conversions API.
- **Atribución entre dispositivos:** si alguien ve el anuncio en el celular y se registra en la compu, PostHog no los une (no hay identidad hasta el registro). Es una limitación aceptada de cualquier herramienta. Meta lo compensa en parte con el email hasheado.
- **Aviso de cookies:** la ley argentina no exige banner para analytics como el GDPR. Se cubre con la política de privacidad. Si el cliente quiere banner, es un agregado chico.
- **`after()` en Server Actions:** está disponible en Next 15.1+ y el repo está en 15.5. Si en algún flujo no aplica, se hace un `await` con timeout corto (1,5 s).
