import styles from "./metricas.module.css";

// VGRP-99 (T22) — barras horizontales genéricas (label + valor + barra
// proporcional al máximo de la lista). Usado para "Hasta dónde leen", "Dudas
// más frecuentes" y "WhatsApp por ubicación" (design.md § Métricas del
// admin) — todas son listas de {label, valor}, no necesitan un componente
// por pantalla.
export type FilaBarra = {
  label: string;
  valor: number;
  /** Texto ya formateado para mostrar en vez de `valor` crudo (por ejemplo
   *  "320 (42%)"). Si falta, se muestra `valor` tal cual. */
  valorTexto?: string;
};

export type BarrasHorizontalesProps = {
  filas: FilaBarra[];
};

const formatoNumero = new Intl.NumberFormat("es-AR");

/** Ancho de la barra como % del máximo de la lista, 0–100. Con máximo 0,
 *  todas las barras quedan al mínimo (nada para proporcionar). */
export function porcentajeSobreMaximo(valor: number, maximo: number): number {
  if (maximo <= 0) return 0;
  return Math.max(0, Math.min(100, (valor / maximo) * 100));
}

export function BarrasHorizontales({ filas }: BarrasHorizontalesProps) {
  const maximo = filas.reduce((max, f) => Math.max(max, f.valor), 0);

  return (
    <ul className={styles.barras}>
      {filas.map((fila) => {
        const ancho = porcentajeSobreMaximo(fila.valor, maximo);

        return (
          <li className={styles.barraFila} key={fila.label}>
            <div className={styles.barraEncabezado}>
              <span className={styles.barraLabel}>{fila.label}</span>
              <span className={styles.barraValor}>
                {fila.valorTexto ?? formatoNumero.format(fila.valor)}
              </span>
            </div>
            <div className={styles.barraPista}>
              <div className={styles.barraRelleno} style={{ width: `${Math.max(ancho, 2)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
