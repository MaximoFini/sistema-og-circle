import styles from "./metricas.module.css";

// VGRP-99 (T22) — "Todavía hay pocos datos para sacar conclusiones", en vez
// de mostrar números/porcentajes poco confiables (design.md § "Muestra
// mínima": denominador < 30 personas).
export type EstadoPocosDatosProps = {
  /** Cantidad de personas en la muestra actual. */
  n: number;
};

export function EstadoPocosDatos({ n }: EstadoPocosDatosProps) {
  return (
    <div className={styles.estadoVacio}>
      {/* Texto exacto de design.md § "Muestra mínima". */}
      <p className={styles.estadoVacioTexto}>
        Todavía hay pocos datos ({n} personas) para sacar conclusiones.
      </p>
    </div>
  );
}
