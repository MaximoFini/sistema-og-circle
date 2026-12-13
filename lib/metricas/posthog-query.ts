import "server-only";

import { unstable_cache } from "next/cache";

/**
 * Cliente HogQL de `/admin/metricas` (Bloque 17, T20).
 *
 * ============================================================================
 * A diferencia de `lib/analytics/server.ts` (fail-open, nunca lanza), ACÁ SÍ
 * hace falta que el error se propague: lo captura el error boundary de cada
 * tarjeta (VGRP-99), que muestra "No pudimos traer este dato ahora. Probá en
 * unos minutos." sin romper el resto de la página. Por eso cada falla (env
 * var faltante, timeout, HTTP != 2xx) termina en `ErrorMetrica`, nunca en un
 * valor vacío silencioso.
 * ============================================================================
 *
 * `POSTHOG_PROJECT_ID` y `POSTHOG_PERSONAL_API_KEY` NO llevan el prefijo
 * `NEXT_PUBLIC_`: no pueden llegar al cliente. De ahí el `import "server-only"`
 * de arriba — un import accidental desde un componente de cliente rompe el
 * build en vez de colar la Personal API key al bundle.
 */

const POSTHOG_HOST = "https://us.posthog.com";

/** Timeout de la consulta a PostHog. 10 s: la API de HogQL puede tardar en
 *  rangos agregados largos, pero una tarjeta colgada más que esto arruina la
 *  carga de todo `/admin/metricas` (cada carga dispara ~10 consultas). */
const TIMEOUT_MS = 10_000;

/** Cada consulta vale 15 min (design.md § Trade-offs: la API de PostHog tiene
 *  límite por hora y el admin dispara ~10 consultas por carga). */
const BLOQUE_MS = 15 * 60 * 1000;

/** Vida de una entrada en caché: el doble del bloque, para que una entrada
 *  NUNCA quede "vencida" mientras su bloque sigue vigente (ver
 *  `ejecutarConsultaHogQLCacheada`). */
const REVALIDATE_SEGUNDOS = (2 * BLOQUE_MS) / 1000;

/**
 * Error propio de la capa de métricas. El `message` es siempre legible y
 * nunca incluye la Personal API key (ni aunque la causa original la tuviera
 * en algún header/URL interno de `fetch`).
 */
export class ErrorMetrica extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ErrorMetrica";
  }
}

/**
 * Forma de la respuesta de `POST /query/` para un `HogQLQuery`: cada fila de
 * `results` es un ARRAY de valores (no un objeto), en el orden de `columns`.
 * Ej.: `{ columns: ["entraron", "pagaron"], results: [[7, 0]] }`.
 */
interface RespuestaQueryHogQL {
  columns?: string[];
  results?: unknown[];
}

/**
 * Convierte las filas de PostHog (arrays posicionales) en objetos con los
 * alias del `SELECT`, que es como las leen todas las `DefinicionMetrica`
 * (`fila.entraron`, `fila.seccion`…). Sin esto, cada lectura por nombre daba
 * `undefined` → `?? 0` y TODAS las tarjetas mostraban 0. Si una fila ya viene
 * como objeto, se deja como está.
 */
function filasAObjetos<T>(data: RespuestaQueryHogQL): T[] {
  const columnas = data.columns ?? [];
  return (data.results ?? []).map((fila) => {
    if (!Array.isArray(fila)) return fila as T;
    const objeto: Record<string, unknown> = {};
    columnas.forEach((columna, i) => {
      objeto[columna] = fila[i];
    });
    return objeto as T;
  });
}

/**
 * Serializa `valores` de forma estable (claves ordenadas, recursivo) para que
 * el mismo query con el mismo argumento pegue el mismo cache hit — sin esto,
 * `{a:1,b:2}` y `{b:2,a:1}` (semánticamente el mismo filtro) generarían
 * entradas de caché distintas.
 */
function serializarValoresEstable(valor: unknown): string {
  return JSON.stringify(ordenarClavesRecursivo(valor));
}

function ordenarClavesRecursivo(valor: unknown): unknown {
  if (Array.isArray(valor)) {
    return valor.map(ordenarClavesRecursivo);
  }
  if (valor !== null && typeof valor === "object") {
    const objeto = valor as Record<string, unknown>;
    return Object.keys(objeto)
      .sort()
      .reduce<Record<string, unknown>>((acumulado, clave) => {
        acumulado[clave] = ordenarClavesRecursivo(objeto[clave]);
        return acumulado;
      }, {});
  }
  return valor;
}

/** Largo máximo del motivo que se copia al mensaje del error. */
const MOTIVO_MAX = 200;

/**
 * Saca de la respuesta de error de PostHog el texto que explica el rechazo
 * (`detail` en su formato `{type, code, detail, attr}`), para que el log de
 * Vercel diga POR QUÉ (scope faltante, proyecto equivocado…) y no solo el
 * status. Nunca lanza, se corta a `MOTIVO_MAX` y borra la key si apareciera.
 */
async function leerMotivoDeError(respuesta: Response, apiKey: string): Promise<string> {
  try {
    const texto = await respuesta.text();
    let motivo = texto;
    try {
      const json = JSON.parse(texto) as { detail?: unknown };
      if (typeof json.detail === "string") motivo = json.detail;
    } catch {
      // El cuerpo no era JSON: se usa el texto tal cual.
    }
    return motivo.split(apiKey).join("[oculta]").replace(/\s+/g, " ").trim().slice(0, MOTIVO_MAX);
  } catch {
    return "";
  }
}

/** Pista de configuración para los rechazos de credenciales más comunes. */
function pistaPorStatus(status: number): string {
  if (status === 401 || status === 403) {
    return " Revisá que POSTHOG_PERSONAL_API_KEY tenga el scope query:read, que sea de la misma organización que POSTHOG_PROJECT_ID y que el proyecto esté en la región US.";
  }
  if (status === 404) {
    return " Revisá que POSTHOG_PROJECT_ID sea el ID numérico del proyecto en la región US.";
  }
  return "";
}

/**
 * Hace la consulta de verdad, sin caché. Separado de `consultarHogQL` para
 * que el chequeo de env vars y el manejo de errores no dependan de si la
 * llamada venía o no de `unstable_cache` (que no cachea una promesa
 * rechazada: un fallo nunca queda "pegado" en caché).
 */
async function ejecutarConsultaHogQL<T>(
  sql: string,
  valores: Record<string, unknown>,
): Promise<T[]> {
  const projectId = process.env.POSTHOG_PROJECT_ID;
  const apiKey = process.env.POSTHOG_PERSONAL_API_KEY;
  if (!projectId || !apiKey) {
    throw new ErrorMetrica(
      "Falta configurar POSTHOG_PROJECT_ID y POSTHOG_PERSONAL_API_KEY para consultar métricas.",
    );
  }

  let respuesta: Response;
  try {
    respuesta = await fetch(`${POSTHOG_HOST}/api/projects/${projectId}/query/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: { kind: "HogQLQuery", query: sql, values: valores },
      }),
      // AbortSignal.timeout() dispara un TimeoutError (DOMException) si pasan
      // 10 s. Una caída de red cae por el mismo catch.
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new ErrorMetrica("No se pudo consultar PostHog (red o tiempo de espera agotado).", {
      cause: error,
    });
  }

  if (!respuesta.ok) {
    const motivo = await leerMotivoDeError(respuesta, apiKey);
    throw new ErrorMetrica(
      `PostHog respondió con un error (status ${respuesta.status}).${motivo ? ` Motivo: ${motivo}` : ""}${pistaPorStatus(respuesta.status)}`,
    );
  }

  const data = (await respuesta.json()) as RespuestaQueryHogQL;
  return filasAObjetos<T>(data);
}

// `unstable_cache` no puede recibir el `sql`/`valores` como parte fija de
// `keyParts` (varían en cada llamada: una por cada `DefinicionMetrica`), así
// que `keyParts` queda estático y la variación entra como ARGUMENTOS — Next
// ya hashea los argumentos serializables para la clave de caché. Se le pasa
// `claveValores` (la serialización estable) en vez de confiar en la
// serialización default de Next, justamente para no depender del orden de
// las claves de `valores`.
//
// La clave lleva además el BLOQUE de 15 min (`_bloque`). No se puede depender
// del stale-while-revalidate de `unstable_cache`: en Vercel la revalidación en
// segundo plano se congela al terminar la respuesta, el timeout de 10 s vence
// y la entrada vieja se sigue sirviendo para siempre (pasó en producción: el
// admin mostraba 0 con datos de un deploy anterior). Con el bloque en la clave,
// cada 15 min hay una clave nueva → se consulta dentro del request, con espera,
// y nunca se llega a una entrada vencida.
const ejecutarConsultaHogQLCacheada = unstable_cache(
  (sql: string, _claveValores: string, _bloque: number, valores: Record<string, unknown>) =>
    ejecutarConsultaHogQL(sql, valores),
  ["metricas-hogql-v2"],
  { revalidate: REVALIDATE_SEGUNDOS },
);

/**
 * Corre una consulta HogQL contra el proyecto de PostHog configurado,
 * cacheada por bloques de 15 minutos (clave = `sql` + `valores` serializado de
 * forma estable + número de bloque).
 *
 * Nunca falla en silencio: tira `ErrorMetrica` si faltan las env vars, si la
 * consulta tarda más de 10 s o si la respuesta no es 2xx.
 */
export async function consultarHogQL<T>(
  sql: string,
  valores: Record<string, unknown> = {},
): Promise<T[]> {
  const claveValores = serializarValoresEstable(valores);
  const bloque = Math.floor(Date.now() / BLOQUE_MS);
  const resultado = await ejecutarConsultaHogQLCacheada(sql, claveValores, bloque, valores);
  return resultado as T[];
}
