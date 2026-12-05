import styles from "./metricas.module.css";

// VGRP-99 (T22) — frase de lectura automática de una métrica
// (`DefinicionMetrica.lectura`, US-7: "Solo 3 de cada 10 llegan a Precios.").
// Estilo propio tipo "insight": vidrio `inset` (ya está dentro de una
// tarjeta `surface`, así que no vuelve a traer blur propio) + un ícono fijo
// que marca que es una lectura, no un dato crudo.
export type LecturaAutomaticaProps = {
  texto: string;
};

export function LecturaAutomatica({ texto }: LecturaAutomaticaProps) {
  return (
    <p className={styles.lectura}>
      <span className={styles.lecturaIcono} aria-hidden="true">
        ✶
      </span>
      <span className={styles.lecturaTexto}>{texto}</span>
    </p>
  );
}
