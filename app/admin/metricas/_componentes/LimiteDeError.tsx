"use client";

import * as Sentry from "@sentry/nextjs";
import { Component, type ReactNode } from "react";
import { ErrorTarjeta } from "./ErrorTarjeta";

// VGRP-99 (T23) — límite de error por tarjeta de /admin/metricas: si la
// consulta de UNA métrica falla (`ErrorMetrica` de lib/metricas/posthog-query.ts),
// sólo esa tarjeta muestra `ErrorTarjeta` y el resto de la página sigue
// cargando igual (design.md § "Errores"). Un `error.tsx` de Next actúa a nivel
// de ruta completa, no de componente individual — para esa granularidad hace
// falta un error boundary de React propio, por eso es la única pieza client
// de este ticket: `componentDidCatch`/`getDerivedStateFromError` no existen
// como hook en Server/Client Components funcionales.
interface Props {
  children: ReactNode;
}

interface State {
  conError: boolean;
}

export class LimiteDeError extends Component<Props, State> {
  state: State = { conError: false };

  static getDerivedStateFromError(): State {
    return { conError: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[admin/metricas] fallo al cargar una tarjeta:", error);
    try {
      Sentry.captureException(error, { tags: { origen: "admin-metricas" } });
    } catch {
      // Sentry falló: no hay a dónde reportarlo, la tarjeta de error igual se muestra.
    }
  }

  render() {
    if (this.state.conError) {
      return <ErrorTarjeta />;
    }
    return this.props.children;
  }
}
