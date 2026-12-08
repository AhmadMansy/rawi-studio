// Secrets are not in wrangler.jsonc, so `wrangler types` does not see them; declare them here.
declare namespace Cloudflare {
  interface Env {
    PUBLISH_TOKEN: string;
    BETTER_AUTH_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    TURNSTILE_SECRET?: string;
  }
}
