import styles from "./metricas.module.css";

// VGRP-99 (T22) — texto de error de design.md § "Errores": cada tarjeta de
// /admin/metricas va envuelta en su propio error boundary (lo arma T23); si
// la consulta de PostHog falla, ese error boundary renderiza esto, y el
// resto de la página carga igual.
export function ErrorTarjeta() {
  return (
    <div className={styles.estadoError}>
      {/* Texto exacto de design.md § "Errores". */}
      <p className={styles.estadoErrorTexto}>
        No pudimos traer este dato ahora. Probá en unos minutos.
      </p>
    </div>
  );
}
