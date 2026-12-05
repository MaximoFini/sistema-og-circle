/**
 * Filtro de calidad único de `/admin/metricas` (Bloque 17, T20).
 *
 * El mismo criterio que ya aplica `lib/analytics/registro.ts`/`server.ts` del
 * lado del EVENTO (marcar `es_interno`), pero acá del lado de la CONSULTA
 * HogQL: todas las tarjetas de `lib/metricas/definiciones.ts` tienen que
 * excluir tráfico interno y quedarse sólo con los hosts/eventos de verdad, o
 * los números de PostHog y los del admin dejan de coincidir (US-8 "misma
 * definición").
 *
 * Es un fragmento, no una consulta completa: cada `consulta` de
 * `definiciones.ts` lo interpola dentro de su propio `WHERE` (normalmente
 * envuelto entre paréntesis, porque trae un `OR` adentro).
 */
export const FILTRO_CALIDAD_HOGQL = `
  (
    properties.$host IN ('ogcircle.com.ar', 'plataforma.ogcircle.com.ar')
    OR event IN ('registro_completado', 'checkout_iniciado', 'pago_confirmado')
  )
  AND coalesce(person.properties.es_interno, false) = false
`;
