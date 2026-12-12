# lenzerheide-lifts (Cloudflare Worker)

Live lift status for the app: `GET https://lenzerheide-lifts.<account>.workers.dev/lifts`.
Passes the panorama map API (apps.lenzerheide.swiss) through with a CORS header and a 60 s cache.

Deploy: `npx wrangler@4 deploy` in this folder (after `npx wrangler@4 login`).
