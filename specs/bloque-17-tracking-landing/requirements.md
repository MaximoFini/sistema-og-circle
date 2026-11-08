# Requirements: Tracking de la landing y métricas en el admin

**Status:** Approved (2026-11-07)
**Last updated:** 2026-11-07
**Autor:** Máximo Fini
**Repos afectados:** `landing-og` (`ogcircle.com.ar`) y `sistema-og-circle` (este, `plataforma.ogcircle.com.ar`).

## Summary

Medir todo lo que hacen los visitantes en la landing y seguirlos hasta el registro y el pago en la plataforma, con PostHog para producto y Meta Pixel + Conversions API para la pauta. Las métricas se muestran con gráficos propios en una pantalla nueva del `/admin`, así el equipo ve todo en un solo lugar.

## Goals

- Saber **de dónde viene** cada visitante (canal, campaña, anuncio) y **cuál convierte**, hasta el pago real.
- Saber **qué hace** en la landing: hasta dónde llega, qué secciones ve, qué CTA toca, qué dudas tiene (FAQ) y por dónde se va a WhatsApp.
- Ver el **embudo completo** visita → precios → CTA → registro → pago, cortado por canal, perfil del triage y CTA de origen.
- Darle a Meta las señales de conversión (registro y compra) para que optimice las campañas.
- Poder **ver sesiones grabadas** para entender comportamientos que los números no explican.
- Tener todo eso **dentro del `/admin`**, sin entrar a PostHog para el día a día.
- Que **cualquier persona del equipo entienda cada métrica** sin saber de analítica: qué es, cómo leerla y para qué sirve.
- **Calidad antes que volumen:** pocos eventos, bien definidos y confiables, en vez de capturar todo y filtrar después.

## Non-goals

- **Datos de gasto de Meta Ads** (inversión, CPC, CPA en pesos) dentro del admin. Requiere la Marketing API; se evalúa en otro bloque. Acá sí se ven conversiones por campaña vía UTM.
- **Embudo interno de la demo** (producto → costo → lead → análisis). La demo sigue bloqueada; solo se mide apertura, cierre y CTA.
- **Guardar el texto** de "¿Tenés otra pregunta?" del FAQ. Solo se registra que se usó.
- **Analítica del uso de la plataforma** por usuarios con plan (videos vistos, uso de la calculadora, etc.). Este bloque llega hasta el pago.
- **Embeber grabaciones de sesión** en el admin. Se abren en PostHog desde un link.
- **Tiempo real.** Las métricas del admin pueden tener unos minutos de atraso.
- Google Ads / GA4.
- Cambios de copy o diseño de la landing (salvo agregar el `id` que falta en la sección FAQ).
- **Eventos para interacciones que no llevan a ninguna decisión** (audio ambiente, "historia" de Quiénes Somos, clics en links del nav, menú mobile, Instagram). Se ven igual en los mapas de calor y las grabaciones.
- **Autocapture de PostHog** (registrar automáticamente todos los clics). Mete ruido y nombres de eventos inestables que se rompen cuando cambia el diseño.

## User stories

### US-1: Atribución de origen

As an admin, I want to know the source of every visitor and every registration, so that I can tell which channel and campaign brings customers who pay.

**Acceptance criteria:**

- WHEN a visitor lands on the landing with UTM parameters, `fbclid` or a referrer THE SYSTEM SHALL record them on the first visit and keep them as the visitor's first-touch attribution.
- WHEN that visitor later registers in the platform (same browser, any later day within cookie life) THE SYSTEM SHALL link the registration and any later payment to that first-touch attribution.
- WHEN a visitor clicks a registration CTA THE SYSTEM SHALL keep sending the existing `?origen=` parameter unchanged (the platform's closed list stays valid).
- IF a visitor arrives with no UTM and no referrer THEN THE SYSTEM SHALL classify the source as "directo".

### US-2: Comportamiento en la landing

As an admin, I want to see what visitors do on the landing, so that I can find where they lose interest and what convinces them.

**Acceptance criteria:**

- THE SYSTEM SHALL record a page view for every visit to the landing, `/terminos` and `/privacidad`, including device type and country.
- WHEN a section becomes visible for the first time in a visit THE SYSTEM SHALL record which section it is (hero, triage, problema, pilares-servicio, calculadora, partners, nosotros, no-es-para-vos, precios, faq, footer).
- THE SYSTEM SHALL record the maximum scroll depth reached in each visit.
- WHEN a visitor clicks any registration CTA THE SYSTEM SHALL record the click with its `origen` (nav, hero, menú mobile, precios).
- WHEN a visitor picks a triage profile THE SYSTEM SHALL record the profile ("nunca importé", "me fue mal", "quiero escalar") and SHALL attach it to the visitor so later events and the registration can be segmented by it.
- WHEN a visitor clicks a WhatsApp link THE SYSTEM SHALL record which location it came from (botón flotante, no-es-para-vos, footer, FAQ "otra pregunta").
- WHEN a visitor opens an FAQ item THE SYSTEM SHALL record which question was opened.
- WHEN a visitor sends a question through "¿Tenés otra pregunta?" THE SYSTEM SHALL record that the feature was used and SHALL NOT record the text written.
- WHEN a visitor opens the demo modal THE SYSTEM SHALL record the trigger (link "Demo" del nav o botón "Ver simulador"); WHEN it closes THE SYSTEM SHALL record how long it was open; WHEN the visitor clicks "Ver qué incluye" THE SYSTEM SHALL record it.
- THE SYSTEM SHALL record progress through the "Problema" stepper (step reached, "ver todo", CTA final).

### US-3: Embudo hasta el pago

As an admin, I want a single funnel from the first visit to the confirmed payment, so that I know the real conversion rate of the landing.

**Acceptance criteria:**

- WHEN a user completes registration in the platform THE SYSTEM SHALL record a registration event linked to the same person who browsed the landing.
- WHEN Mercado Pago confirms a payment through the webhook THE SYSTEM SHALL record a payment event with amount and currency, linked to that person, from the server (not the browser).
- IF the same payment notification arrives more than once THEN THE SYSTEM SHALL record the payment event only once.
- IF sending an event to PostHog or Meta fails THEN THE SYSTEM SHALL NOT block or fail the registration, the payment processing or the page load.

### US-4: Señales para Meta Ads

As the marketing team, I want Meta to receive registrations and purchases, so that campaigns optimize for people who actually convert.

**Acceptance criteria:**

- THE SYSTEM SHALL load the Meta Pixel on the landing and on the platform's public registration pages and SHALL send `PageView`.
- WHEN the pricing section becomes visible THE SYSTEM SHALL send `ViewContent` to Meta.
- WHEN a registration completes THE SYSTEM SHALL send `CompleteRegistration` once, from the server (Conversions API), with a deterministic event id so Meta never counts it twice. *(Ajustado en diseño, 2026-11-07: antes pedía navegador + servidor; ver design.md § Trade-offs.)*
- WHEN a payment is confirmed THE SYSTEM SHALL send `Purchase` through the Conversions API with value and currency (ARS).
- THE SYSTEM SHALL send hashed user data (email, phone) and the `fbc`/`fbp` identifiers to the Conversions API when available, and SHALL NOT send them in clear text.

### US-5: Grabaciones de sesión y mapas de calor

As an admin, I want to watch recorded sessions and heatmaps, so that I can understand behaviour the numbers don't explain.

**Acceptance criteria:**

- THE SYSTEM SHALL record sessions and heatmaps on the landing.
- THE SYSTEM SHALL record sessions on the platform's registration and login pages, and SHALL NOT record sessions inside the authenticated app or the admin.
- THE SYSTEM SHALL mask every text input in recordings (names, emails, phones, passwords, the FAQ question).
- WHEN an admin opens a user in `/admin/usuarios/[id]` THE SYSTEM SHALL show a link that opens that person's recorded sessions in PostHog.

### US-6: Métricas en el admin

As an admin, I want a metrics screen inside `/admin`, so that I can follow the landing without leaving the system.

**Acceptance criteria:**

- THE SYSTEM SHALL provide a page `/admin/metricas` accessible only to users with the admin role.
- THE SYSTEM SHALL show, for a selectable date range (default: last 30 days): unique visitors, % of visitors who clicked a registration CTA, registrations, payments and visit-to-payment conversion.
- THE SYSTEM SHALL show the funnel visita → vio precios → clic en CTA → registro → pago, with the drop-off between steps.
- THE SYSTEM SHALL let the admin break down the funnel by source (UTM source/campaign), by triage profile and by CTA `origen`.
- THE SYSTEM SHALL show the % of visitors who reached each section of the landing.
- THE SYSTEM SHALL show the most opened FAQ questions, WhatsApp clicks by location and demo opens.
- THE SYSTEM SHALL render the charts with the platform's own components and style (no PostHog iframe).
- THE SYSTEM SHALL query PostHog only from the server; the PostHog personal API key SHALL never reach the browser.
- IF PostHog is unavailable or the query fails THEN THE SYSTEM SHALL show a clear error state on the affected chart and SHALL keep the rest of the admin working.

### US-7: Métricas explicadas en lenguaje natural

As an admin without analytics background, I want every metric explained in plain Spanish, so that I understand what I'm looking at and what to do with it.

**Acceptance criteria:**

- THE SYSTEM SHALL show, next to every KPI and chart, a short explanation in plain Spanish (es-AR) of what it measures and what it is useful for (e.g. "Tasa de conversión: de cada 100 personas que entraron a la landing, cuántas terminaron pagando. Sirve para saber si la landing vende.").
- THE SYSTEM SHALL avoid technical jargon in titles and labels (no "distinct_id", "UTM", "drop-off", "bounce rate" without explanation); IF a technical term is unavoidable THEN THE SYSTEM SHALL explain it the first time it appears (e.g. "Campaña (UTM): la etiqueta que le ponemos a cada anuncio para saber de cuál vino la persona").
- THE SYSTEM SHALL show, for each chart, a one-sentence automatic reading of the current data (e.g. "La mayoría de la gente se va antes de llegar a Precios: solo 3 de cada 10 llegan").
- IF a chart has too little data to draw conclusions (threshold defined in design) THEN THE SYSTEM SHALL say so in plain language instead of showing percentages that could mislead.

### US-8: Calidad de los datos

As an admin, I want the numbers to be trustworthy, so that I can make decisions based on them.

**Acceptance criteria:**

- THE SYSTEM SHALL only send events that are listed in a written event catalog (name, when it fires, properties and their allowed values); IF code tries to send an event or property outside the catalog THEN it SHALL fail type-checking.
- THE SYSTEM SHALL exclude bots and crawlers from all metrics.
- THE SYSTEM SHALL exclude internal traffic (team members, developers, admins logged into the platform) from all metrics.
- THE SYSTEM SHALL count each person once per metric even if they visit several times or from several tabs, and SHALL count each section view, CTA click and payment at most once per occurrence (no double fires from re-renders or repeated webhooks).
- THE SYSTEM SHALL use the same definition of every metric in PostHog, in the admin and in the explanations (e.g. "visitante único" means the same everywhere).
- WHEN the tracking is released THE SYSTEM SHALL go through a verification step where every catalog event is fired manually and checked in PostHog and Meta (Events Manager) before the admin metrics are considered reliable.

### US-9: Rendimiento y privacidad

As the business, I want tracking to not hurt the landing or break the law, so that measuring doesn't cost conversions or create legal risk.

**Acceptance criteria:**

- THE SYSTEM SHALL load analytics scripts on the landing after the first render, without blocking the hero (LCP) or adding to the initial server-rendered chunk.
- THE SYSTEM SHALL send PostHog events through a first-party path on each domain, so ad blockers don't drop most of them.
- IF JavaScript or analytics fail to load THEN the landing SHALL keep working exactly as today.
- THE SYSTEM SHALL update the privacy policies of the landing and the platform to describe analytics, session recording and Meta Pixel (Ley 25.326).
- THE SYSTEM SHALL NOT record visits from local development or preview deployments into the production project.

## Constraints

- La landing tiene que mantener sus invariantes (CSS-first, nunca romper el estado sin JS, three.js y bundles grandes diferidos). Ver `CLAUDE.md` de `landing-og`.
- La lista cerrada de `origen` en la plataforma no se toca.
- Landing (Next 14) y plataforma (Next 15, React 19) son repos y deploys separados en Vercel; comparten dominio raíz `ogcircle.com.ar`.
- Supabase sigue siendo la fuente de verdad de usuarios y pagos; PostHog es la fuente del comportamiento.
- Plan gratuito de PostHog como objetivo (1M eventos y 5.000 grabaciones por mes).
- El acceso a `/admin/metricas` usa el chequeo de rol admin que ya existe.
- **Cuentas a nombre del cliente:** el proyecto de PostHog se crea con el mail de VeGroup y el Pixel y el token de Conversions API salen de su Business Manager de Meta. Nosotros solo recibimos las claves para configurar (Project API key, Personal API key de solo lectura, Pixel ID, token de CAPI). Hay que pedírselas antes de implementar.

## Open questions

- Ninguna. Las grabaciones en la plataforma quedan limitadas a registro y login (US-5), aprobado junto con el documento.
