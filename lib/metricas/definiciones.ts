/**
 * Definición única de cada tarjeta de `/admin/metricas` (Bloque 17, T21).
 *
 * Cada `DefinicionMetrica` junta en un solo lugar la consulta HogQL, el texto
 * en español llano (US-7) y el criterio de "poca muestra" (US-8 "misma
 * definición"): la tabla de design.md § "Métricas del admin" es la fuente, y
 * esto es su traducción a código. La UI (VGRP-99, `app/admin/metricas/`) sólo
 * renderiza lo que cada tarjeta ya calculó; no vuelve a definir nada.
 *
 * Los textos (`titulo`, `explicacion`, `paraQueSirve`, `glosario`, `lectura`)
 * los tiene que revisar alguien no técnico antes de cerrar el ticket (nota
 * explícita de tasks.md T21): están escritos sin jerga de producto/analytics
 * a propósito.
 *
 * Las queries de este archivo son la primera versión: se validan contra datos
 * reales de PostHog en el QA de punta a punta (T26), que es quien tiene
 * cuenta y datos para probarlas. Lo que SÍ está cubierto por tests acá son
 * `lectura()` y `muestraMinima()` de cada tarjeta, con números fijos (sin
 * red) — ver `definiciones.test.ts`.
 */

import { FILTRO_CALIDAD_HOGQL } from "./filtros";
import {
  deCadaDiez,
  evaluarMuestraMinima,
  formatearDuracion,
  fraseDeConversion,
  fraseDelMasFrecuente,
  fraseDeSeccionDondeSeVan,
  fraseMayorCaidaDeEmbudo,
  type ItemConConteo,
  MUESTRA_MINIMA_PERSONAS,
  type PasoDeEmbudo,
  porcentaje,
  type ResultadoMuestraMinima,
} from "./lectura";
import { consultarHogQL } from "./posthog-query";

/** Rango de fechas del selector del admin (`?rango=`), siempre en días. */
export type Rango = 7 | 30 | 90;

export type { ResultadoMuestraMinima };

/** Interfaz exacta de design.md § "Plataforma · consulta de métricas". */
export interface DefinicionMetrica<T> {
  id: string;
  /** Sin jerga: "Personas que entraron a la landing". */
  titulo: string;
  /** Qué es. */
  explicacion: string;
  /** Qué decisión ayuda a tomar. */
  paraQueSirve: string;
  /** Términos inevitables: "Campaña (UTM)": "...". */
  glosario?: Record<string, string>;
  consulta: (rango: Rango) => Promise<T>;
  muestraMinima: (datos: T) => ResultadoMuestraMinima;
  /** "Solo 3 de cada 10 llegan a Precios." */
  lectura: (datos: T) => string;
}

/** Fragmento HogQL compartido: siempre dentro de la ventana elegida en el
 *  selector del admin. `{dias}` es un parámetro con nombre de HogQL —
 *  siempre viaja en `valores`, nunca interpolado como texto, para no armar
 *  SQL a mano con un número. */
const FILTRO_RANGO_HOGQL = "timestamp >= now() - toIntervalDay({dias})";

// ============================================================================
// KPIs principales: una sola consulta para las 5 tarjetas de la fila de
// arriba (entraron, tocaron "Anotarme", se registraron, pagaron, conversión
// total) — comparten exactamente el mismo cohorte y periodo, así que no tiene
// sentido pedirlo 5 veces (design.md § Trade-offs: "la API de PostHog tiene
// límite por hora").
// ============================================================================

export interface KpisPrincipales {
  entraron: number;
  tocaronAnotarme: number;
  seRegistraron: number;
  pagaron: number;
}

interface FilaKpisPrincipales {
  entraron: number;
  tocaron_anotarme: number;
  se_registraron: number;
  pagaron: number;
}

async function consultarKpisPrincipales(rango: Rango): Promise<KpisPrincipales> {
  const sql = `
    SELECT
      uniqExactIf(person_id, event = '$pageview') AS entraron,
      uniqExactIf(person_id, event = 'cta_registro_click') AS tocaron_anotarme,
      uniqExactIf(person_id, event = 'registro_completado') AS se_registraron,
      uniqExactIf(person_id, event = 'pago_confirmado') AS pagaron
    FROM events
    WHERE ${FILTRO_CALIDAD_HOGQL}
      AND ${FILTRO_RANGO_HOGQL}
  `;
  const [fila] = await consultarHogQL<FilaKpisPrincipales>(sql, { dias: rango });
  return {
    entraron: fila?.entraron ?? 0,
    tocaronAnotarme: fila?.tocaron_anotarme ?? 0,
    seRegistraron: fila?.se_registraron ?? 0,
    pagaron: fila?.pagaron ?? 0,
  };
}

export const personasQueEntraron: DefinicionMetrica<KpisPrincipales> = {
  id: "personas-que-entraron",
  titulo: "Personas que entraron a la landing",
  explicacion:
    "Cuántas personas distintas visitaron la landing en este período. Si alguien entra 3 veces, cuenta una.",
  paraQueSirve:
    "Para saber si hay tráfico suficiente como para que el resto de los números tengan sentido.",
  consulta: consultarKpisPrincipales,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.entraron),
  lectura: (datos) => `Entraron ${datos.entraron} personas en este período.`,
};

export const tocaronAnotarme: DefinicionMetrica<KpisPrincipales> = {
  id: "tocaron-anotarme",
  titulo: 'Tocaron "Anotarme"',
  explicacion:
    "De las personas que entraron a la landing, cuántas mostraron interés real tocando un botón para registrarse.",
  paraQueSirve: "Para saber si el mensaje de la landing convence a la gente de dar el primer paso.",
  glosario: {
    CTA: 'El botón o link que invita a hacer algo — en este caso, el botón para registrarse ("Anotarme").',
  },
  consulta: consultarKpisPrincipales,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.entraron),
  lectura: (datos) =>
    fraseDeConversion(
      datos.tocaronAnotarme,
      datos.entraron,
      "entraron a la landing",
      'tocaron "Anotarme"',
    ),
};

export const seRegistraron: DefinicionMetrica<KpisPrincipales> = {
  id: "se-registraron",
  titulo: "Se registraron",
  explicacion: "Cuántas personas crearon una cuenta en la plataforma.",
  paraQueSirve: "Para saber cuánta gente pasa del interés a tener una cuenta.",
  consulta: consultarKpisPrincipales,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.entraron),
  lectura: (datos) =>
    fraseDeConversion(
      datos.seRegistraron,
      datos.entraron,
      "entraron a la landing",
      "se registraron",
    ),
};

export const pagaron: DefinicionMetrica<KpisPrincipales> = {
  id: "pagaron",
  titulo: "Pagaron",
  explicacion: "Cuántas personas confirmaron un pago por primera vez.",
  paraQueSirve: "Para saber cuánta gente llega hasta el final y se convierte en cliente.",
  consulta: consultarKpisPrincipales,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.entraron),
  lectura: (datos) =>
    fraseDeConversion(datos.pagaron, datos.entraron, "entraron a la landing", "terminaron pagando"),
};

export const conversionTotal: DefinicionMetrica<KpisPrincipales> = {
  id: "conversion-total",
  titulo: "Conversión total",
  explicacion:
    "De cada 100 personas que entraron a la landing, cuántas terminaron pagando. Es el número que dice si la landing vende.",
  paraQueSirve: "Para ver de un vistazo si la landing, en conjunto, está funcionando.",
  consulta: consultarKpisPrincipales,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.entraron),
  lectura: (datos) =>
    fraseDeConversion(datos.pagaron, datos.entraron, "entraron a la landing", "terminaron pagando"),
};

// ============================================================================
// Embudo (6 pasos, ventana de 30 días desde que la persona entró) y sus
// cortes por canal, campaña, perfil del triage y botón de origen.
// ============================================================================

/** Ventana de la secuencia del embudo: un paso sólo cuenta si pasó dentro de
 *  estos 30 días desde que la persona entró (design.md § "Métricas del
 *  admin"). Es independiente del `Rango` del selector, que define el
 *  PERÍODO en el que tiene que haber entrado la persona. */
const VENTANA_EMBUDO_DIAS = 30;

const ETIQUETAS_EMBUDO = [
  "Entraron a la landing",
  "Vieron Precios",
  'Tocaron "Anotarme"',
  "Se registraron",
  "Fueron a pagar",
  "Pagaron",
] as const;

export type Embudo = PasoDeEmbudo[];

interface FilaEmbudo {
  paso_1: number;
  paso_2: number;
  paso_3: number;
  paso_4: number;
  paso_5: number;
  paso_6: number;
}

/** Momento más temprano en que la persona cumplió `condicion`, o NULL si
 *  nunca la cumplió. NO alcanza con `minIf`: en ClickHouse, sin filas que
 *  coincidan devuelve la fecha cero (1970-01-01), no NULL, y una persona sin
 *  ningún paso "pasaba" todos los `t_n IS NOT NULL AND t_n >= t1` del embudo
 *  (en producción, alguien con un solo `$pageleave` figuraba como que pagó).
 *  HogQL no soporta `minIfOrNull`, de ahí el `if(countIf(...))`. */
export function sqlPrimeraVez(condicion: string): string {
  return `if(countIf(${condicion}) > 0, minIf(timestamp, ${condicion}), NULL)`;
}

/** CTE compartida por el embudo general y sus cortes: un `t_n` por persona
 *  con el momento MÁS TEMPRANO en que hizo cada paso (NULL si no lo hizo),
 *  dentro del `Rango` elegido. `corteExpr` es opcional: sólo lo usan los
 *  cortes (un `any(...)` sobre una propiedad de persona, agregado junto con
 *  los `t_n`). */
function sqlPasosEmbudo(corteExpr?: string): string {
  return `
    SELECT
      person_id,
      ${corteExpr ? `any(${corteExpr}) AS corte,` : ""}
      ${sqlPrimeraVez("event = '$pageview'")} AS t1,
      ${sqlPrimeraVez("event = 'seccion_vista' AND properties.seccion = 'precios'")} AS t2,
      ${sqlPrimeraVez("event = 'cta_registro_click'")} AS t3,
      ${sqlPrimeraVez("event = 'registro_completado'")} AS t4,
      ${sqlPrimeraVez("event = 'checkout_iniciado'")} AS t5,
      ${sqlPrimeraVez("event = 'pago_confirmado'")} AS t6
    FROM events
    WHERE ${FILTRO_CALIDAD_HOGQL}
      AND ${FILTRO_RANGO_HOGQL}
    GROUP BY person_id
  `;
}

/** De los `t_n` de `sqlPasosEmbudo`, cuenta cuántas personas llegaron a cada
 *  paso DENTRO de la ventana de 30 días desde `t1` (secuencial: cada paso
 *  exige que el anterior también se haya cumplido). */
const SQL_CONTEOS_EMBUDO = `
  countIf(t1 IS NOT NULL) AS paso_1,
  countIf(t1 IS NOT NULL AND t2 IS NOT NULL AND t2 >= t1 AND t2 <= t1 + toIntervalDay({ventana})) AS paso_2,
  countIf(t1 IS NOT NULL AND t3 IS NOT NULL AND t3 >= t1 AND t3 <= t1 + toIntervalDay({ventana})) AS paso_3,
  countIf(t1 IS NOT NULL AND t4 IS NOT NULL AND t4 >= t1 AND t4 <= t1 + toIntervalDay({ventana})) AS paso_4,
  countIf(t1 IS NOT NULL AND t5 IS NOT NULL AND t5 >= t1 AND t5 <= t1 + toIntervalDay({ventana})) AS paso_5,
  countIf(t1 IS NOT NULL AND t6 IS NOT NULL AND t6 >= t1 AND t6 <= t1 + toIntervalDay({ventana})) AS paso_6
`;

function filaAEmbudo(fila: FilaEmbudo | undefined): Embudo {
  const n = (clave: keyof FilaEmbudo) => fila?.[clave] ?? 0;
  return ETIQUETAS_EMBUDO.map((etiqueta, i) => ({
    etiqueta,
    n: n(`paso_${i + 1}` as keyof FilaEmbudo),
  }));
}

async function consultarEmbudo(rango: Rango): Promise<Embudo> {
  const sql = `
    WITH pasos AS (${sqlPasosEmbudo()})
    SELECT ${SQL_CONTEOS_EMBUDO}
    FROM pasos
  `;
  const [fila] = await consultarHogQL<FilaEmbudo>(sql, {
    dias: rango,
    ventana: VENTANA_EMBUDO_DIAS,
  });
  return filaAEmbudo(fila);
}

export const embudo: DefinicionMetrica<Embudo> = {
  id: "embudo",
  titulo: "Embudo: de la landing al pago",
  explicacion:
    'Cuánta gente llega de un paso al siguiente: entrar, ver Precios, tocar "Anotarme", registrarse, ir a pagar y pagar — contando sólo lo que pasa dentro de los 30 días desde que la persona entró.',
  paraQueSirve: "Para ver en qué paso se pierde más gente y enfocar ahí el trabajo.",
  consulta: consultarEmbudo,
  muestraMinima: (datos) => evaluarMuestraMinima(datos[0]?.n ?? 0),
  lectura: fraseMayorCaidaDeEmbudo,
};

/** Cortes disponibles del embudo (design.md: "canal, campaña, perfil del
 *  triage, botón de origen"). La lista cerrada de `origen` es la de
 *  `lib/auth/origen.ts` — no se toca. */
export type DimensionDeCorte = "canal" | "campania" | "perfil" | "origen";

const EXPRESION_CORTE: Record<DimensionDeCorte, string> = {
  canal:
    "coalesce(nullIf(person.properties.$initial_utm_source, ''), nullIf(person.properties.$initial_referring_domain, ''), 'directo')",
  campania: "coalesce(nullIf(person.properties.$initial_utm_campaign, ''), 'sin_campaña')",
  perfil: "coalesce(nullIf(person.properties.perfil_triage, ''), 'sin_triage')",
  // `origen_registro` ya es la lista cerrada de `lib/auth/origen.ts`
  // (incluye 'directo' y 'otro' como valores posibles).
  origen: "coalesce(nullIf(person.properties.origen_registro, ''), 'directo')",
};

export interface EmbudoDeUnCorte {
  corte: string;
  pasos: Embudo;
}

export type EmbudoCortado = EmbudoDeUnCorte[];

/** Tope de cortes que se muestran por tarjeta (los más grandes primero): más
 *  de esto no entra cómodo en una `BarrasHorizontales` ni suma información. */
const TOPE_CORTES = 10;

async function consultarEmbudoCortado(
  rango: Rango,
  dimension: DimensionDeCorte,
): Promise<EmbudoCortado> {
  const sql = `
    WITH pasos AS (${sqlPasosEmbudo(EXPRESION_CORTE[dimension])})
    SELECT corte, ${SQL_CONTEOS_EMBUDO}
    FROM pasos
    GROUP BY corte
    ORDER BY paso_1 DESC
    LIMIT {tope}
  `;
  const filas = await consultarHogQL<FilaEmbudo & { corte: string }>(sql, {
    dias: rango,
    ventana: VENTANA_EMBUDO_DIAS,
    tope: TOPE_CORTES,
  });
  return filas.map((fila) => ({ corte: fila.corte, pasos: filaAEmbudo(fila) }));
}

/** Entre los cortes con muestra suficiente (>= 30 personas en el primer
 *  paso), el que mejor convierte de punta a punta del embudo. */
function fraseDelCorteQueMasConvierte(cortes: EmbudoCortado): string {
  const conMuestra = cortes.filter((corte) => corte.pasos[0].n >= MUESTRA_MINIMA_PERSONAS);
  if (conMuestra.length === 0) {
    return "Todavía hay pocos datos por corte para comparar cuál convierte mejor.";
  }
  const ratio = (corte: EmbudoDeUnCorte) =>
    porcentaje(corte.pasos[corte.pasos.length - 1].n, corte.pasos[0].n);
  const mejor = [...conMuestra].sort((a, b) => ratio(b) - ratio(a))[0];
  const n = deCadaDiez(mejor.pasos[mejor.pasos.length - 1].n, mejor.pasos[0].n);
  return `El que mejor convierte es "${mejor.corte}": de cada 10 personas que entraron por ahí, ${n} terminaron pagando.`;
}

function muestraMinimaEmbudoCortado(cortes: EmbudoCortado): ResultadoMuestraMinima {
  const total = cortes.reduce((acumulado, corte) => acumulado + corte.pasos[0].n, 0);
  return evaluarMuestraMinima(total);
}

export const embudoPorCanal: DefinicionMetrica<EmbudoCortado> = {
  id: "embudo-por-canal",
  titulo: "Embudo por canal",
  explicacion:
    'El mismo embudo de arriba, separado por de dónde vino la persona la primera vez (un anuncio, un buscador, una red social, o "directo" si no se puede saber).',
  paraQueSirve: "Para saber qué canal trae gente que realmente paga, no sólo visitas.",
  glosario: {
    Canal:
      "Por dónde llegó la persona la primera vez: un anuncio, un buscador, una red social, etc.",
  },
  consulta: (rango) => consultarEmbudoCortado(rango, "canal"),
  muestraMinima: muestraMinimaEmbudoCortado,
  lectura: fraseDelCorteQueMasConvierte,
};

export const embudoPorCampania: DefinicionMetrica<EmbudoCortado> = {
  id: "embudo-por-campania",
  titulo: "Embudo por campaña",
  explicacion: "El mismo embudo, separado por la campaña de anuncios (UTM) que trajo a la persona.",
  paraQueSirve: "Para saber qué campaña trae gente que realmente paga, no sólo visitas.",
  glosario: {
    "Campaña (UTM)":
      "La etiqueta que le ponemos a cada anuncio para saber de cuál vino la persona.",
  },
  consulta: (rango) => consultarEmbudoCortado(rango, "campania"),
  muestraMinima: muestraMinimaEmbudoCortado,
  lectura: fraseDelCorteQueMasConvierte,
};

export const embudoPorPerfil: DefinicionMetrica<EmbudoCortado> = {
  id: "embudo-por-perfil",
  titulo: "Embudo por perfil",
  explicacion:
    'El mismo embudo, separado por la respuesta que dio la persona en el triage de la landing ("nunca importé", "me fue mal", "quiero escalar").',
  paraQueSirve: "Para saber qué perfil convierte mejor y a quién conviene hablarle más.",
  consulta: (rango) => consultarEmbudoCortado(rango, "perfil"),
  muestraMinima: muestraMinimaEmbudoCortado,
  lectura: fraseDelCorteQueMasConvierte,
};

export const embudoPorOrigen: DefinicionMetrica<EmbudoCortado> = {
  id: "embudo-por-origen",
  titulo: "Embudo por botón de origen",
  explicacion:
    "El mismo embudo, separado por qué botón de la landing usó la persona para registrarse.",
  paraQueSirve: "Para saber qué botón (y qué lugar de la página) trae gente que realmente paga.",
  consulta: (rango) => consultarEmbudoCortado(rango, "origen"),
  muestraMinima: muestraMinimaEmbudoCortado,
  lectura: fraseDelCorteQueMasConvierte,
};

// ============================================================================
// Hasta dónde leen: % por sección, en el orden en que aparecen en la página.
// ============================================================================

/** Mismo orden que `page.tsx` de la landing (design.md § Catálogo, columna
 *  `seccion` de `seccion_vista`). Si se reordena la página, esta lista se
 *  actualiza junto con `data-seccion` — es la misma fuente de la verdad. */
const SECCIONES_EN_ORDEN: ReadonlyArray<{ id: string; etiqueta: string }> = [
  { id: "hero", etiqueta: "Portada" },
  { id: "triage", etiqueta: "Triage" },
  { id: "problema", etiqueta: "El problema" },
  { id: "pilares", etiqueta: "Pilares" },
  { id: "calculadora", etiqueta: "Calculadora" },
  { id: "partners", etiqueta: "Partners" },
  { id: "nosotros", etiqueta: "Nosotros" },
  { id: "no_es_para_vos", etiqueta: '"No es para vos"' },
  { id: "precios", etiqueta: "Precios" },
  { id: "faq", etiqueta: "Preguntas frecuentes" },
  { id: "footer", etiqueta: "Footer" },
];

interface FilaSeccionVista {
  seccion: string;
  n: number;
}

async function consultarHastaDondeLeen(rango: Rango): Promise<PasoDeEmbudo[]> {
  const sql = `
    SELECT properties.seccion AS seccion, uniqExact(person_id) AS n
    FROM events
    WHERE event = 'seccion_vista'
      AND ${FILTRO_CALIDAD_HOGQL}
      AND ${FILTRO_RANGO_HOGQL}
    GROUP BY seccion
  `;
  const filas = await consultarHogQL<FilaSeccionVista>(sql, { dias: rango });
  const porSeccion = new Map(filas.map((fila) => [fila.seccion, fila.n]));
  return SECCIONES_EN_ORDEN.map(({ id, etiqueta }) => ({ etiqueta, n: porSeccion.get(id) ?? 0 }));
}

export const hastaDondeLeen: DefinicionMetrica<PasoDeEmbudo[]> = {
  id: "hasta-donde-leen",
  titulo: "Hasta dónde leen",
  explicacion:
    "Cuánta gente llegó a ver cada sección de la página, en el orden en que aparecen de arriba hacia abajo.",
  paraQueSirve:
    "Para saber dónde deja de leer la gente y decidir qué parte de la página mejorar primero.",
  consulta: consultarHastaDondeLeen,
  muestraMinima: (datos) => evaluarMuestraMinima(datos[0]?.n ?? 0),
  lectura: fraseDeSeccionDondeSeVan,
};

// ============================================================================
// Dudas más frecuentes (faq_abierta) y WhatsApp por ubicación (whatsapp_click).
// ============================================================================

interface FilaConUbicacionOPregunta {
  etiqueta: string;
  n: number;
}

async function consultarRankingDePropiedad(
  rango: Rango,
  evento: string,
  propiedad: string,
): Promise<ItemConConteo[]> {
  const sql = `
    SELECT properties.${propiedad} AS etiqueta, uniqExact(person_id) AS n
    FROM events
    WHERE event = '${evento}'
      AND ${FILTRO_CALIDAD_HOGQL}
      AND ${FILTRO_RANGO_HOGQL}
    GROUP BY etiqueta
    ORDER BY n DESC
    LIMIT {tope}
  `;
  return consultarHogQL<FilaConUbicacionOPregunta>(sql, { dias: rango, tope: TOPE_CORTES });
}

export const dudasMasFrecuentes: DefinicionMetrica<ItemConConteo[]> = {
  id: "dudas-mas-frecuentes",
  titulo: "Dudas más frecuentes",
  explicacion: "Qué preguntas del FAQ abre más la gente.",
  paraQueSirve:
    "Para saber qué preguntas no resuelve el resto de la página — son las dudas que más le importan a la gente.",
  consulta: (rango) => consultarRankingDePropiedad(rango, "faq_abierta", "pregunta_id"),
  muestraMinima: (datos) => evaluarMuestraMinima(datos.reduce((total, item) => total + item.n, 0)),
  lectura: (datos) => fraseDelMasFrecuente(datos, "la pregunta"),
};

export const whatsapp: DefinicionMetrica<ItemConConteo[]> = {
  id: "whatsapp",
  titulo: "WhatsApp",
  explicacion: "Cuántas veces se tocó un link de WhatsApp, según en qué parte de la página estaba.",
  paraQueSirve: "Para saber si la gente prefiere consultar por WhatsApp antes de registrarse.",
  consulta: (rango) => consultarRankingDePropiedad(rango, "whatsapp_click", "ubicacion"),
  muestraMinima: (datos) => evaluarMuestraMinima(datos.reduce((total, item) => total + item.n, 0)),
  lectura: (datos) => fraseDelMasFrecuente(datos, "la ubicación"),
};

// ============================================================================
// Simulador: aperturas, tiempo promedio abierto y % que toca el CTA interno.
// ============================================================================

export interface Simulador {
  aperturas: number;
  tiempoPromedioSegundos: number;
  ctaClicks: number;
}

interface FilaSimulador {
  aperturas: number;
  tiempo_promedio_segundos: number | null;
  cta_clicks: number;
}

async function consultarSimulador(rango: Rango): Promise<Simulador> {
  const sql = `
    SELECT
      countIf(event = 'demo_abierta') AS aperturas,
      avgIf(properties.segundos, event = 'demo_cerrada') AS tiempo_promedio_segundos,
      countIf(event = 'demo_cta_click') AS cta_clicks
    FROM events
    WHERE event IN ('demo_abierta', 'demo_cerrada', 'demo_cta_click')
      AND ${FILTRO_CALIDAD_HOGQL}
      AND ${FILTRO_RANGO_HOGQL}
  `;
  const [fila] = await consultarHogQL<FilaSimulador>(sql, { dias: rango });
  return {
    aperturas: fila?.aperturas ?? 0,
    tiempoPromedioSegundos: fila?.tiempo_promedio_segundos ?? 0,
    ctaClicks: fila?.cta_clicks ?? 0,
  };
}

export const simulador: DefinicionMetrica<Simulador> = {
  id: "simulador",
  titulo: "Simulador",
  explicacion:
    'Cuántas veces se abrió el simulador ("demo"), cuánto tiempo se queda abierto en promedio y cuánta gente toca "Ver qué incluye" mientras lo tiene abierto.',
  paraQueSirve:
    "Para saber si el simulador ayuda a decidir o si la gente lo abre y lo cierra enseguida.",
  consulta: consultarSimulador,
  muestraMinima: (datos) => evaluarMuestraMinima(datos.aperturas),
  lectura: (datos) => {
    if (datos.aperturas <= 0) {
      return "Todavía no hay datos para este período.";
    }
    const n = deCadaDiez(datos.ctaClicks, datos.aperturas);
    return (
      `Se abrió ${datos.aperturas} veces, se quedó abierto en promedio ${formatearDuracion(datos.tiempoPromedioSegundos)}, ` +
      `y ${n} de cada 10 personas que lo abrieron tocaron "Ver qué incluye".`
    );
  },
};

// ============================================================================
// Registro: todas las tarjetas, en el orden de la tabla de design.md. T23
// (VGRP-99) itera esta lista para renderizar la página completa sin tener que
// importar cada constante a mano.
// ============================================================================

// `any` a propósito: cada tarjeta tiene su propio `T` real (ver su propia
// constante, arriba) y `DefinicionMetrica<T>` es invariante en `T` por los
// parámetros de `muestraMinima`/`lectura` — no hay forma de tipar una lista
// heterogénea sin borrar el tipo acá. El consumidor (VGRP-99) sólo necesita
// `titulo`/`explicacion`/`id` para listar tarjetas, o ya conoce el `T` de la
// que eligió por `id`.
// biome-ignore lint/suspicious/noExplicitAny: ver comentario arriba.
export const DEFINICIONES_METRICAS: DefinicionMetrica<any>[] = [
  personasQueEntraron,
  tocaronAnotarme,
  seRegistraron,
  pagaron,
  conversionTotal,
  embudo,
  embudoPorCanal,
  embudoPorCampania,
  embudoPorPerfil,
  embudoPorOrigen,
  hastaDondeLeen,
  dudasMasFrecuentes,
  whatsapp,
  simulador,
];
