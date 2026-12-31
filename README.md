# Asirbad Creation CMS (phase 1)
## Setup (needs a PC with Node 22+)
1. Copy index.html, products.html, template.png, template-mobile.jpg and logo.jpg into `public/`.
2. `npm install`, then `npx wrangler login`
3. `npx wrangler d1 create asirbad` and paste the id into wrangler.jsonc
4. `npx wrangler r2 bucket create asirbad-media` (keep it private)
4b. `npx wrangler d1 migrations apply asirbad --remote`
5. `node new-secret.mjs`, add it to an authenticator app (time-based, 6 digits), then `npx wrangler secret put TOTP_SECRET`
6. `npx wrangler deploy`. Test on the workers.dev address before moving the domain.
Local run: put `TOTP_SECRET=...` in `.dev.vars`, apply migrations with `--local`, then `npm run dev`.
GitHub: push this folder, then connect the repository to the Worker under Workers Builds.
Domain: Worker > Settings > Domains & Routes > add asirbadcreation.in (its DNS must be on Cloudflare).

## Recovery
Lost phone: repeat step 5 with a new secret. Keep the Cloudflare account secure, as it controls access.
## Backup
`npx wrangler d1 export asirbad --remote --output=backup.sql`
## Not built yet
Media library (reuse, delete), other page/gallery/navigation/settings editing, categories, drafts with preview and version history, recovery codes, TypeScript.
