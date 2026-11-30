// Web app manifest for one gallery (shared link or the client's own page).
export function galleryManifest({ path, title }: { path: string; title: string }) {
  const name = title.length > 60 ? `${title.slice(0, 57)}…` : title;
  return {
    id: path,
    name: `${name} · Synergy`,
    short_name: name.length > 14 ? `${name.slice(0, 13)}…` : name,
    description: "Photos and films by Synergy Capture Films",
    start_url: path,
    scope: path,
    display: "standalone",
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
    background_color: "#0B0F19",
    theme_color: "#0B0F19",
    icons: [
      { src: "/images/sch-logo-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/images/sch-logo-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/images/sch-logo-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
