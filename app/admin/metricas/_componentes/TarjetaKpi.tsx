import type { ReactNode } from "react";
import { LecturaAutomatica } from "./LecturaAutomatica";
import styles from "./metricas.module.css";

// VGRP-99 (T22) — número grande + título + "lectura automática" (US-7).
// Server Component: sólo renderiza lo que le pasan, sin estado.
//
// Accesible: el valor es texto real (no sólo un gráfico/color), así que un
// lector de pantalla lo anuncia igual que a cualquier otro. `tono` cambia el
// color del número, pero el significado ("bueno"/"malo") siempre debería
// quedar dicho también en `titulo` o en `lectura` — el color es un refuerzo,
// nunca la única señal.
export type TarjetaKpiProps = {
  /** Título corto, sin jerga: "Personas que entraron". */
  titulo: string;
  /** Valor ya formateado para mostrar: "1.284", "32%". */
  valor: string;
  /** Frase de lectura automática de `DefinicionMetrica.lectura`. Opcional:
   *  algunas tarjetas (pasos sueltos de un embudo) no la necesitan. */
  lectura?: string;
  /** Color del número. `neutro` (por defecto) no implica nada bueno/malo. */
  tono?: "neutro" | "positivo" | "negativo";
  /** Contenido extra debajo del valor, antes de la lectura — por ejemplo un
   *  `EstadoPocosDatos` cuando la muestra no alcanza, o `Explicacion`. */
  children?: ReactNode;
};

export function TarjetaKpi({ titulo, valor, lectura, tono = "neutro", children }: TarjetaKpiProps) {
  const claseValor =
    tono === "positivo"
      ? `${styles.kpiValor} ${styles.kpiValorPositivo}`
      : tono === "negativo"
        ? `${styles.kpiValor} ${styles.kpiValorNegativo}`
        : styles.kpiValor;

  return (
    <div className={styles.kpi}>
      <span className={styles.kpiTitulo}>{titulo}</span>
      <span className={claseValor}>{valor}</span>
      {children}
      {lectura ? <LecturaAutomatica texto={lectura} /> : null}
    </div>
  );
}
