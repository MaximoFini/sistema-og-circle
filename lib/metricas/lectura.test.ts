import { describe, expect, it } from "vitest";
import {
  deCadaDiez,
  evaluarMuestraMinima,
  formatearDuracion,
  fraseDeConversion,
  fraseDelMasFrecuente,
  fraseDeSeccionDondeSeVan,
  fraseMayorCaidaDeEmbudo,
  MUESTRA_MINIMA_PERSONAS,
  porcentaje,
} from "./lectura";

describe("evaluarMuestraMinima", () => {
  it("es insuficiente por debajo de 30", () => {
    expect(evaluarMuestraMinima(0)).toEqual({ suficiente: false, n: 0 });
    expect(evaluarMuestraMinima(29)).toEqual({ suficiente: false, n: 29 });
  });

  it("es suficiente a partir de 30", () => {
    expect(evaluarMuestraMinima(30)).toEqual({ suficiente: true, n: 30 });
    expect(evaluarMuestraMinima(1000)).toEqual({ suficiente: true, n: 1000 });
  });

  it("MUESTRA_MINIMA_PERSONAS es 30 (design.md)", () => {
    expect(MUESTRA_MINIMA_PERSONAS).toBe(30);
  });
});

describe("porcentaje", () => {
  it("calcula el porcentaje normal", () => {
    expect(porcentaje(30, 100)).toBe(30);
    expect(porcentaje(1, 3)).toBeCloseTo(33.33, 1);
  });

  it("da 0 con denominador 0 o negativo, nunca NaN/Infinity", () => {
    expect(porcentaje(10, 0)).toBe(0);
    expect(porcentaje(10, -5)).toBe(0);
  });
});

describe("deCadaDiez", () => {
  it("redondea a la escala de 10", () => {
    expect(deCadaDiez(3, 10)).toBe(3);
    expect(deCadaDiez(27, 100)).toBe(3);
    expect(deCadaDiez(0, 100)).toBe(0);
    expect(deCadaDiez(100, 100)).toBe(10);
  });
});

describe("fraseDeConversion", () => {
  it("arma la frase 'de cada 10' con los verbos dados", () => {
    expect(fraseDeConversion(3, 10, "entraron a la landing", "pagaron")).toBe(
      "De cada 10 personas que entraron a la landing, 3 pagaron.",
    );
  });

  it("sin datos (denominador 0) da una frase neutra, no '0 de cada 10'", () => {
    expect(fraseDeConversion(0, 0, "entraron", "pagaron")).toBe(
      "Todavía no hay datos para este período.",
    );
  });
});

describe("fraseMayorCaidaDeEmbudo", () => {
  it("encuentra el paso con la mayor caída relativa", () => {
    const pasos = [
      { etiqueta: "Entraron", n: 100 },
      { etiqueta: "Vieron Precios", n: 80 },
      { etiqueta: "Tocaron Anotarme", n: 20 },
      { etiqueta: "Se registraron", n: 15 },
    ];
    const frase = fraseMayorCaidaDeEmbudo(pasos);
    expect(frase).toContain("Vieron Precios");
    expect(frase).toContain("Tocaron Anotarme");
    expect(frase).toContain("solo 3 pasan");
  });

  it("sin datos en el primer paso, frase neutra", () => {
    const pasos = [
      { etiqueta: "Entraron", n: 0 },
      { etiqueta: "Pagaron", n: 0 },
    ];
    expect(fraseMayorCaidaDeEmbudo(pasos)).toBe("Todavía no hay datos para este período.");
  });

  it("con un solo paso, pide más pasos", () => {
    expect(fraseMayorCaidaDeEmbudo([{ etiqueta: "Entraron", n: 10 }])).toBe(
      "Todavía no hay suficientes pasos para mostrar un embudo.",
    );
  });
});

describe("fraseDelMasFrecuente", () => {
  it("nombra el ítem con más conteo", () => {
    const items = [
      { etiqueta: "flotante", n: 5 },
      { etiqueta: "footer", n: 20 },
      { etiqueta: "faq_pregunta", n: 12 },
    ];
    expect(fraseDelMasFrecuente(items, "la ubicación")).toBe(
      '"footer" es la ubicación que más aparece, con 20.',
    );
  });

  it("sin items, frase neutra", () => {
    expect(fraseDelMasFrecuente([], "la pregunta")).toBe("Todavía no hay datos para este período.");
  });
});

describe("fraseDeSeccionDondeSeVan", () => {
  it("encuentra la sección donde más gente deja de seguir", () => {
    const secciones = [
      { etiqueta: "Portada", n: 100 },
      { etiqueta: "Triage", n: 90 },
      { etiqueta: "Precios", n: 30 },
      { etiqueta: "FAQ", n: 25 },
    ];
    const frase = fraseDeSeccionDondeSeVan(secciones);
    expect(frase).toContain("Triage");
    expect(frase).toContain("3 de cada 10");
  });

  it("sin datos en la primera sección, frase neutra", () => {
    expect(
      fraseDeSeccionDondeSeVan([
        { etiqueta: "Portada", n: 0 },
        { etiqueta: "Triage", n: 0 },
      ]),
    ).toBe("Todavía no hay datos para este período.");
  });
});

describe("formatearDuracion", () => {
  it("formatea segundos cortos", () => {
    expect(formatearDuracion(45)).toBe("45 s");
    expect(formatearDuracion(0)).toBe("0 s");
  });

  it("formatea minutos y segundos", () => {
    expect(formatearDuracion(135)).toBe("2 min 15 s");
  });

  it("nunca da negativo", () => {
    expect(formatearDuracion(-10)).toBe("0 s");
  });
});
