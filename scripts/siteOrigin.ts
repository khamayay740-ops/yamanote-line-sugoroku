/** Stands for this deployment's origin in index.html; vite.config.ts replaces it. */
export const SITE_ORIGIN_PLACEHOLDER = "__SITE_ORIGIN__";

const LOCAL_ORIGIN = "http://localhost:4173";

/**
 * `SITE_URL` (set it for a custom domain), else the project's production domain
 * on Vercel, so preview builds still name the production page. Local builds
 * have neither.
 */
export function resolveSiteOrigin(env: Readonly<Record<string, string | undefined>>): string {
  const value = env.SITE_URL?.trim() || env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (!value) return LOCAL_ORIGIN;
  return new URL(/^https?:\/\//.test(value) ? value : `https://${value}`).origin;
}
