import styles from "./metricas.module.css";

// VGRP-99 (T22) — aviso de "pocos datos" (design.md § "Muestra mínima":
// denominador < 30 personas). Va ARRIBA de los datos, no en su lugar: los
// números se muestran igual, el aviso dice que todavía no son concluyentes.
export type EstadoPocosDatosProps = {
  /** Cantidad de personas en la muestra actual. */
  n: number;
};

export function EstadoPocosDatos({ n }: EstadoPocosDatosProps) {
  return (
    <div className={styles.estadoVacio}>
      <p className={styles.estadoVacioTexto}>
        Todavía hay pocos datos ({n} {n === 1 ? "persona" : "personas"}) para sacar conclusiones.
      </p>
    </div>
  );
}
