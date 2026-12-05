/**
 * Catálogo de eventos de SERVIDOR de la plataforma (Bloque 17, T12).
 *
 * Es la fuente de verdad (design.md § Catálogo de eventos "Plataforma") de los
 * eventos que `lib/analytics/server.ts` manda a PostHog desde el servidor.
 * **No** es el catálogo de la landing (`landing-og` tiene el suyo, con los
 * eventos de navegador) ni incluye `$pageview`, que ahí es automático.
 *
 * `EventosServidor` hace que `capturarServidor()` sea genérico sobre este tipo:
 * una propiedad que no está acá, o un evento que no está acá, no compila.
 */

export type EventosServidor = {
  /** `registrarse()` y el callback de Google, solo en el primer alta. */
  registro_completado: { metodo: "email" | "google"; origen: string | null };
  /** `comprar/_actions.ts`, junto al `track` de Vercel que ya existe. */
  checkout_iniciado: { nivel: string };
  /** Webhook de Mercado Pago, solo si `esPrimerRegistro`. */
  pago_confirmado: { nivel: string; monto: number; moneda: "ARS" };
};
