import type { MetadataRoute } from "next";

// PWA — Web App Manifest. Next lo sirve en `/manifest.webmanifest` y agrega
// solo el <link rel="manifest"> al <head>.
//
// Los íconos viven en la RAÍZ de `public/` (no en `public/icons/`) a propósito:
// el matcher del middleware sólo excluye imágenes de un único segmento, así
// que un PNG en una subcarpeta exigiría sesión y el navegador no podría
// bajarlo al evaluar la instalación.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "OG Circle",
    short_name: "OG Circle",
    description: "OG Circle — plataforma.",
    lang: "es",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#050505",
    theme_color: "#050505",
    icons: [
      { src: "/pwa-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
