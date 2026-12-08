/** The app's base path, e.g. "/contribute/" (Vite base, from CROWD_BASE at build time). Safe on both sides. */
export const BASE = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
