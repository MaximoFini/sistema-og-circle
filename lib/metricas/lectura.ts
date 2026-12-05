/**
 * Helpers de texto de `/admin/metricas` (Bloque 17, T21).
 *
 * Funciones puras, sin red ni `server-only`: las usa el campo `lectura` de
 * cada `DefinicionMetrica` en `definiciones.ts` para armar la frase de
 * lectura automática (US-7), y se testean con números fijos.
 *
 * "Los textos los revisa alguien no técnico antes de cerrar" (nota del
 * ticket): nada de jerga de producto/analytics acá, sólo números y palabras
 * de todos los días.
 */

/** Debajo de este número de personas en el DENOMINADOR, no se muestran
 *  porcentajes (US-7, design.md § "Muestra mínima"). */
export const MUESTRA_MINIMA_PERSONAS = 30;

export interface ResultadoMuestraMinima {
  suficiente: boolean;
  n: number;
}

/**
 * `muestraMinima` de cada `DefinicionMetrica`: arma el booleano+n a partir del
 * tamaño del denominador. La frase ("Todavía hay pocos datos...") la escribe
 * la UI de VGRP-99, no este módulo — acá sólo el dato.
 */
export function evaluarMuestraMinima(n: number): ResultadoMuestraMinima {
  return { suficiente: n >= MUESTRA_MINIMA_PERSONAS, n };
}

/** Porcentaje (0–100). `denominador` 0 o negativo da 0, no `NaN`/`Infinity`. */
export function porcentaje(numerador: number, denominador: number): number {
  if (denominador <= 0) return 0;
  return (numerador / denominador) * 100;
}

/** Redondea el porcentaje a una escala de "de cada 10", para frases tipo
 *  "3 de cada 10 llegan a Precios". */
export function deCadaDiez(numerador: number, denominador: number): number {
  return Math.round(porcentaje(numerador, denominador) / 10);
}

/**
 * Frase de conversión genérica: "De cada 10 personas que entraron, 3
 * pagaron." Sin datos (denominador 0) devuelve una frase neutra en vez de
 * "0 de cada 10", que sería confuso.
 */
export function fraseDeConversion(
  numerador: number,
  denominador: number,
  verboDenominador: string,
  verboNumerador: string,
): string {
  if (denominador <= 0) {
    return "Todavía no hay datos para este período.";
  }
  const n = deCadaDiez(numerador, denominador);
  return `De cada 10 personas que ${verboDenominador}, ${n} ${verboNumerador}.`;
}

export interface PasoDeEmbudo {
  etiqueta: string;
  n: number;
}

/**
 * Encuentra el paso del embudo donde se pierde más gente (mayor caída
 * relativa respecto del paso anterior) y lo describe en una frase. Se usa
 * tanto para el embudo general como para sus cortes.
 */
export function fraseMayorCaidaDeEmbudo(pasos: PasoDeEmbudo[]): string {
  if (pasos.length < 2) {
    return "Todavía no hay suficientes pasos para mostrar un embudo.";
  }
  if (pasos[0].n <= 0) {
    return "Todavía no hay datos para este período.";
  }
  let peorIndice = 1;
  let peorCaidaRelativa = -1;
  for (let i = 1; i < pasos.length; i++) {
    const anterior = pasos[i - 1].n;
    const actual = pasos[i].n;
    if (anterior <= 0) continue;
    const caidaRelativa = (anterior - actual) / anterior;
    if (caidaRelativa > peorCaidaRelativa) {
      peorCaidaRelativa = caidaRelativa;
      peorIndice = i;
    }
  }
  const pasoAnterior = pasos[peorIndice - 1];
  const pasoActual = pasos[peorIndice];
  const n = deCadaDiez(pasoActual.n, pasoAnterior.n);
  return (
    `La mayoría se pierde entre "${pasoAnterior.etiqueta}" y "${pasoActual.etiqueta}": ` +
    `de cada 10 que llegan a "${pasoAnterior.etiqueta}", solo ${n} pasan a "${pasoActual.etiqueta}".`
  );
}

export interface ItemConConteo {
  etiqueta: string;
  n: number;
}

/**
 * Frase para rankings (preguntas más abiertas, WhatsApp por ubicación,
 * secciones leídas): nombra el que más aparece.
 */
export function fraseDelMasFrecuente(items: ItemConConteo[], sustantivoSingular: string): string {
  const [primero] = [...items].sort((a, b) => b.n - a.n);
  if (!primero || primero.n <= 0) {
    return "Todavía no hay datos para este período.";
  }
  return `"${primero.etiqueta}" es ${sustantivoSingular} que más aparece, con ${primero.n}.`;
}

/**
 * Frase para "Hasta dónde leen": busca la sección (en el orden de la página)
 * donde más gente deja de seguir, comparada con la sección anterior.
 */
export function fraseDeSeccionDondeSeVan(secciones: ItemConConteo[]): string {
  if (secciones.length < 2) {
    return "Todavía no hay suficientes secciones para mostrar esta lectura.";
  }
  if (secciones[0].n <= 0) {
    return "Todavía no hay datos para este período.";
  }
  let peorIndice = 1;
  let peorCaida = -1;
  for (let i = 1; i < secciones.length; i++) {
    const caida = secciones[i - 1].n - secciones[i].n;
    if (caida > peorCaida) {
      peorCaida = caida;
      peorIndice = i;
    }
  }
  const anterior = secciones[peorIndice - 1];
  const n = deCadaDiez(secciones[peorIndice].n, anterior.n);
  return `La mayoría de la gente se va después de "${anterior.etiqueta}": solo ${n} de cada 10 siguen leyendo.`;
}

/** Segundos a un texto tipo "2 min 15 s" (o "45 s" si es menos de un minuto). */
export function formatearDuracion(segundos: number): string {
  const total = Math.max(0, Math.round(segundos));
  const minutos = Math.floor(total / 60);
  const resto = total % 60;
  if (minutos <= 0) {
    return `${resto} s`;
  }
  return `${minutos} min ${resto} s`;
}
