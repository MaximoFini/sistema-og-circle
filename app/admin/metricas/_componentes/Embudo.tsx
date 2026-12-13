import styles from "./metricas.module.css";

// VGRP-99 (T22) — embudo de N pasos: barras horizontales en CSS puro (sin
// librería de gráficos, ver design.md § Trade-offs). Cada paso muestra su
// label, su número/porcentaje y la caída respecto al paso anterior.
//
// Server Component puramente visual, pero con una cuenta no trivial (ancho
// de barra relativo al primer paso + % de caída entre pasos) — por eso tiene
// test de render (Embudo.test.tsx).
export type PasoEmbudo = {
  /** Label del paso: "Entraron a la landing". */
  label: string;
  /** Cantidad de personas en este paso. */
  valor: number;
};

export type EmbudoProps = {
  /** Pasos en orden; el primero es la base (100%) del embudo. */
  pasos: PasoEmbudo[];
};

const formatoNumero = new Intl.NumberFormat("es-AR");
const formatoPorcentaje = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** % del paso sobre la base (primer paso), 0–100. Si la base es 0, no hay
 *  forma de calcular proporciones: todas las barras quedan al mínimo. */
export function porcentajeSobreBase(valor: number, base: number): number {
  if (base <= 0) return 0;
  return Math.max(0, Math.min(100, (valor / base) * 100));
}

/** % de caída de un paso respecto al anterior. `null` en el primer paso (no
 *  hay anterior) o si el paso anterior es 0 (no hay de dónde caer). */
export function porcentajeCaida(valor: number, anterior: number | null): number | null {
  if (anterior === null || anterior <= 0) return null;
  const caida = ((anterior - valor) / anterior) * 100;
  return Math.max(0, Math.min(100, caida));
}

/** Texto de la caída para mostrar: "sin caída" si redondea a 0, para no
 *  mostrar un "−0%" que parece un error. */
export function textoCaida(caida: number): string {
  const redondeada = Math.round(caida);
  return redondeada === 0 ? "sin caída" : `−${formatoPorcentaje.format(redondeada)}% vs. anterior`;
}

export function Embudo({ pasos }: EmbudoProps) {
  const base = pasos[0]?.valor ?? 0;

  const resumen = pasos.map((p) => `${p.label}: ${formatoNumero.format(p.valor)}`).join(". ");

  return (
    <div className={styles.embudo} role="img" aria-label={`Embudo. ${resumen}.`}>
      {pasos.map((paso, i) => {
        const anterior = i > 0 ? pasos[i - 1].valor : null;
        const ancho = porcentajeSobreBase(paso.valor, base);
        const caida = porcentajeCaida(paso.valor, anterior);

        return (
          <div className={styles.embudoPaso} key={paso.label}>
            <div className={styles.embudoFila}>
              <span className={styles.embudoLabel}>{paso.label}</span>
              <span className={styles.embudoValores}>
                <span className={styles.embudoNumero}>{formatoNumero.format(paso.valor)}</span>
                {caida !== null ? (
                  <span className={styles.embudoCaida}>{textoCaida(caida)}</span>
                ) : null}
              </span>
            </div>
            <div className={styles.embudoBarraPista}>
              <div
                className={styles.embudoBarraRelleno}
                style={{ width: `${Math.max(ancho, 2)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
