# Limited Edition Interiors

A simple photo catalog for showing your photos, and a private dashboard for uploading them.

- **Gallery** (`/`): your photos in a clean catalog layout, each one numbered and titled. Click a photo to see it full screen. You can use the arrow keys, or swipe on a phone.
- **Dashboard** (`/admin`): sign in with one username and password. From there you can upload photos (several at once, each with a title), rename them, reorder them and delete them.
- **Public or password protected**: you switch this in the dashboard. When the gallery is protected, visitors must enter a viewer password before they can see the photos. The photo files themselves are protected too.

There is no database and nothing to install. Photos are saved as files in `data/uploads/`, and their titles and order are kept in `data/photos.json`.

## Run it

You need Node.js 18 or newer.

```bash
cd limited-edition-interiors
cp .env.example .env        # then open .env and set ADMIN_USER and ADMIN_PASSWORD
npm start
```

Then open:

- http://localhost:3000/ to see the gallery
- http://localhost:3000/admin to open the dashboard

## Settings (`.env`)

| Setting | What it does |
| --- | --- |
| `ADMIN_USER` / `ADMIN_PASSWORD` | The login for the dashboard. **Required.** |
| `PORT` | The port the site runs on (default `3000`) |
| `DATA_DIR` | Where photos and settings are saved (default `./data`) |
| `MAX_UPLOAD_MB` | The largest photo you can upload (default `25`) |
| `COOKIE_SECURE` | Set to `true` when the site runs on https and your host doesn't send `X-Forwarded-Proto` |

To change the dashboard password, edit `.env` and restart the site.

You set the gallery name, the subtitle, public or password protected, and the viewer password in the dashboard.

## Putting it online

Any host that runs Node and keeps files on disk will work: a small VPS, Render or Railway with a persistent disk, Fly.io with a volume, and so on. Point `DATA_DIR` at the persistent disk so your photos survive restarts. Serverless hosts such as Vercel or Netlify won't work, because they don't keep uploaded files.

Serve the site over **https** so that passwords aren't sent in plain text.

## Backups

Copy the `data/` folder. It holds everything: your photos, their titles, and your settings.
