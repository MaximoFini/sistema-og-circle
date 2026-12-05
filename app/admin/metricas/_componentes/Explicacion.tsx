import styles from "./metricas.module.css";

// VGRP-99 (T22) — desplegable "Qué es" / "Para qué sirve" / glosario (US-7).
// `<details>`/`<summary>` nativo: se abre con teclado (Enter/Espacio sobre el
// `<summary>`) y el lector de pantalla anuncia abierto/cerrado solo, sin JS
// propio ni client component — mismo recurso que `components/cotizador/
// Conceptos.tsx` en este repo.
export type ExplicacionProps = {
  /** Qué es la métrica, en lenguaje llano. */
  explicacion: string;
  /** Para qué decisión sirve este dato. */
  paraQueSirve: string;
  /** Término → definición, para la jerga inevitable (por ejemplo
   *  "Campaña (UTM)"). Opcional. */
  glosario?: Record<string, string>;
};

export function Explicacion({ explicacion, paraQueSirve, glosario }: ExplicacionProps) {
  const terminos = glosario ? Object.entries(glosario) : [];

  return (
    <details className={styles.explicacion}>
      <summary className={styles.explicacionResumen}>Qué es esto</summary>
      <div className={styles.explicacionCuerpo}>
        <div className={styles.explicacionBloque}>
          <span className={styles.explicacionEtiqueta}>Qué es</span>
          <p className={styles.explicacionCopy}>{explicacion}</p>
        </div>
        <div className={styles.explicacionBloque}>
          <span className={styles.explicacionEtiqueta}>Para qué sirve</span>
          <p className={styles.explicacionCopy}>{paraQueSirve}</p>
        </div>
        {terminos.length > 0 ? (
          <div className={styles.explicacionBloque}>
            <span className={styles.explicacionEtiqueta}>Glosario</span>
            <dl className={styles.explicacionGlosario}>
              {terminos.map(([termino, definicion]) => (
                <div key={termino}>
                  <dt>{termino}</dt>
                  <dd>{definicion}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
      </div>
    </details>
  );
}
