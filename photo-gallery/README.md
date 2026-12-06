# Limited Edition Interiors

A simple photo catalog for showing your photos, and a private dashboard for uploading them.

- **Gallery** (`/`): your photos in a clean catalog layout, each one numbered and titled. Click a photo to see it full screen. You can use the arrow keys, or swipe on a phone.
- **Dashboard** (`/admin`): sign in with one username and password. From there you can upload photos (several at once, each with a title), rename them, reorder them and delete them.
- **Public or password protected**: you switch this in the dashboard. When the gallery is protected, visitors must enter a viewer password before they can see the photos. The photo files themselves are protected too.

There is no database and nothing to install. Photos are saved as files in `data/uploads/`, and their titles and order are kept in `data/photos.json`.

## Photo protection

The photos are confidential, so the gallery makes copying them as hard as a website can:

- **No image files are sent to visitors.** Photos arrive scrambled and are put back together inside the page, then drawn on a canvas. There's no image to right-click and save, drag out, or open in a new tab. In the browser's developer tools, the data isn't a usable picture.
- **Photo addresses can't be opened or shared.** A photo only loads inside the gallery page, for someone allowed to see it.
- **Only screen-size copies are kept online.** The dashboard shrinks each photo to at most 2000 px on your computer before uploading it. Full-size originals never reach the server, and hidden data such as GPS location and camera details is removed.
- **Watermark.** A faint repeated line of text runs across every photo, so any screenshot that does get taken is marked. You can switch it on or off and change the text in the dashboard.
- **Screenshot deterrents.** Photos are covered the moment the window loses focus, which is what most screenshot tools and the phone app switcher cause. The Print Screen key and screenshot shortcuts are intercepted, and right-click, long-press, text selection, Save (Ctrl/⌘+S) and printing are all blocked.
- **Not indexed.** Search engines are told not to list the site or its images.

**A website cannot fully stop screenshots, and nothing can stop someone photographing the screen with another phone.** Instagram and WhatsApp can block screenshots only inside their own apps on Android (iPhones don't allow even that), using a setting that browsers don't offer to websites. The watermark is what lets you trace a leak if one happens. For the strongest privacy, keep the gallery password protected and share the viewer password only with people you trust.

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
