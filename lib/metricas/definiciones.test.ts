import { describe, expect, it, vi } from "vitest";

/**
 * Tests de `lectura()` y `muestraMinima()` de cada `DefinicionMetrica`, con
 * datos fijos (sin red) — las `consulta()` no se ejercitan acá, eso lo cubre
 * el QA de punta a punta (T26) contra PostHog real. `next/cache` se mockea
 * como passthrough porque `posthog-query.ts` lo importa transitivamente.
 */

vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

import {
  conversionTotal,
  dudasMasFrecuentes,
  embudo,
  embudoPorCanal,
  pagaron,
  personasQueEntraron,
  seRegistraron,
  simulador,
  sqlPrimeraVez,
  tocaronAnotarme,
  whatsapp,
} from "./definiciones";

describe("sqlPrimeraVez", () => {
  it("devuelve NULL si la persona nunca cumplió la condición (no la fecha cero de minIf)", () => {
    expect(sqlPrimeraVez("event = 'pago_confirmado'")).toBe(
      "if(countIf(event = 'pago_confirmado') > 0, minIf(timestamp, event = 'pago_confirmado'), NULL)",
    );
  });
});

describe("KPIs principales", () => {
  const datosConMuestra = { entraron: 100, tocaronAnotarme: 40, seRegistraron: 20, pagaron: 8 };
  const datosPocaMuestra = { entraron: 10, tocaronAnotarme: 4, seRegistraron: 2, pagaron: 1 };

  it("personasQueEntraron: muestra mínima según su propio total", () => {
    expect(personasQueEntraron.muestraMinima(datosConMuestra)).toEqual({
      suficiente: true,
      n: 100,
    });
    expect(personasQueEntraron.muestraMinima(datosPocaMuestra)).toEqual({
      suficiente: false,
      n: 10,
    });
    expect(personasQueEntraron.lectura(datosConMuestra)).toBe(
      "Entraron 100 personas en este período.",
    );
  });

  it("tocaronAnotarme: lectura de conversión sobre 'entraron'", () => {
    expect(tocaronAnotarme.muestraMinima(datosConMuestra)).toEqual({ suficiente: true, n: 100 });
    expect(tocaronAnotarme.lectura(datosConMuestra)).toBe(
      'De cada 10 personas que entraron a la landing, 4 tocaron "Anotarme".',
    );
  });

  it("seRegistraron: lectura de conversión sobre 'entraron'", () => {
    expect(seRegistraron.lectura(datosConMuestra)).toBe(
      "De cada 10 personas que entraron a la landing, 2 se registraron.",
    );
  });

  it("pagaron y conversionTotal: misma lectura (pagaron sobre entraron)", () => {
    expect(pagaron.lectura(datosConMuestra)).toBe(
      "De cada 10 personas que entraron a la landing, 1 terminaron pagando.",
    );
    expect(conversionTotal.lectura(datosConMuestra)).toBe(pagaron.lectura(datosConMuestra));
  });

  it("con pocos datos, muestraMinima.suficiente es false para las 5 tarjetas", () => {
    for (const tarjeta of [
      personasQueEntraron,
      tocaronAnotarme,
      seRegistraron,
      pagaron,
      conversionTotal,
    ]) {
      expect(tarjeta.muestraMinima(datosPocaMuestra).suficiente).toBe(false);
    }
  });
});

describe("embudo", () => {
  const datos = [
    { etiqueta: "Entraron a la landing", n: 100 },
    { etiqueta: "Vieron Precios", n: 70 },
    { etiqueta: 'Tocaron "Anotarme"', n: 40 },
    { etiqueta: "Se registraron", n: 20 },
    { etiqueta: "Fueron a pagar", n: 12 },
    { etiqueta: "Pagaron", n: 8 },
  ];

  it("muestraMinima usa el primer paso (entraron)", () => {
    expect(embudo.muestraMinima(datos)).toEqual({ suficiente: true, n: 100 });
    expect(
      embudo.muestraMinima([{ etiqueta: "Entraron a la landing", n: 5 }, ...datos.slice(1)]),
    ).toEqual({ suficiente: false, n: 5 });
  });

  it("lectura describe la mayor caída entre dos pasos consecutivos", () => {
    // Mayor caída relativa de la lista: de 'Tocaron "Anotarme"' (40) a "Se registraron"
    // (20) → 50%, más que cualquier otro salto.
    const frase = embudo.lectura(datos);
    expect(frase).toContain("Tocaron");
    expect(frase).toContain("Se registraron");
    expect(frase).toContain("solo 5 pasan");
  });
});

describe("embudoPorCanal", () => {
  it("muestraMinima suma el primer paso de todos los cortes", () => {
    const datos = [
      { corte: "google", pasos: [{ etiqueta: "Entraron a la landing", n: 20 }] },
      { corte: "directo", pasos: [{ etiqueta: "Entraron a la landing", n: 15 }] },
    ];
    expect(embudoPorCanal.muestraMinima(datos)).toEqual({ suficiente: true, n: 35 });
  });

  it("lectura nombra el corte con mejor conversión punta a punta, entre los que tienen muestra suficiente", () => {
    const paso = (etiqueta: string, n: number) => ({ etiqueta, n });
    const datos = [
      {
        corte: "google",
        pasos: [paso("Entraron a la landing", 100), paso("Vieron Precios", 90), paso("Pagaron", 3)],
      },
      {
        corte: "instagram",
        pasos: [paso("Entraron a la landing", 40), paso("Vieron Precios", 30), paso("Pagaron", 4)],
      },
      {
        corte: "newsletter",
        // Convierte mejor, pero no llega a la muestra mínima (< 30 en el primer paso).
        pasos: [paso("Entraron a la landing", 10), paso("Vieron Precios", 10), paso("Pagaron", 9)],
      },
    ];
    expect(embudoPorCanal.lectura(datos)).toContain("instagram");
  });

  it("lectura con ningún corte con muestra suficiente da un mensaje neutro", () => {
    const datos = [{ corte: "google", pasos: [{ etiqueta: "Entraron a la landing", n: 5 }] }];
    expect(embudoPorCanal.lectura(datos)).toBe(
      "Todavía hay pocos datos por corte para comparar cuál convierte mejor.",
    );
  });
});

describe("dudasMasFrecuentes y whatsapp", () => {
  const datos = [
    { etiqueta: "cuanto_cuesta", n: 30 },
    { etiqueta: "como_funciona", n: 55 },
    { etiqueta: "hay_contrato", n: 10 },
  ];

  it("muestraMinima suma todos los ítems", () => {
    expect(dudasMasFrecuentes.muestraMinima(datos)).toEqual({ suficiente: true, n: 95 });
  });

  it("lectura nombra el ítem más frecuente", () => {
    expect(dudasMasFrecuentes.lectura(datos)).toBe(
      '"como_funciona" es la pregunta que más aparece, con 55.',
    );
    expect(whatsapp.lectura(datos)).toBe(
      '"como_funciona" es la ubicación que más aparece, con 55.',
    );
  });

  it("sin datos, muestraMinima es insuficiente", () => {
    expect(dudasMasFrecuentes.muestraMinima([]).suficiente).toBe(false);
  });
});

describe("simulador", () => {
  it("muestraMinima usa las aperturas", () => {
    expect(
      simulador.muestraMinima({ aperturas: 50, tiempoPromedioSegundos: 40, ctaClicks: 15 }),
    ).toEqual({
      suficiente: true,
      n: 50,
    });
    expect(
      simulador.muestraMinima({ aperturas: 5, tiempoPromedioSegundos: 40, ctaClicks: 1 }),
    ).toEqual({
      suficiente: false,
      n: 5,
    });
  });

  it("lectura describe aperturas, duración promedio y % de CTA", () => {
    const frase = simulador.lectura({ aperturas: 50, tiempoPromedioSegundos: 135, ctaClicks: 15 });
    expect(frase).toContain("50 veces");
    expect(frase).toContain("2 min 15 s");
    expect(frase).toContain("3 de cada 10");
  });

  it("sin aperturas, frase neutra", () => {
    expect(simulador.lectura({ aperturas: 0, tiempoPromedioSegundos: 0, ctaClicks: 0 })).toBe(
      "Todavía no hay datos para este período.",
    );
  });
});
