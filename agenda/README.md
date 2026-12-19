# أجندة الخليل — El-Khalil Agenda

A tiny daily agenda for El-Khalil Elevators. It replaces the paper agenda: attendance, maintenance
collections (ص), estimate collections (م) and expenses, with a monthly report and two push notifications.

- Works offline. Everything is saved on the phone first and sent to the server when there is network.
- No login. Anyone with the link can use it, so keep the link private.
- Plain HTML/CSS/JS. There is no build step: what is in this folder is what is served.

```
index.html            the app (day page + report page)
app.css / app.js      look and logic (the staff names are at the top of app.js)
sw.js                 offline cache + notifications
manifest.webmanifest  install info (name, colours, icons)
icons/  fonts/        app icons, Tajawal font (OFL licence)
api/entries.js        read / save lines
api/subscribe.js      save a phone for notifications
api/notify-daily.js   12:00 summary
api/notify-monthly.js report on the 1st of the month
schema.sql            the two database tables
```

---

## Setup, step by step

### 1. Put the project on Vercel
1. In Vercel: **Add New… → Project**, pick this GitHub repository.
2. **Root Directory: `agenda`** (important: the repository also holds another project).
3. Framework preset: **Other**. No build command, no output directory.
4. Click **Deploy**. The first deploy works, but saving needs the steps below.

### 2. Create the database (Neon, free)
1. In the Vercel project: **Storage → Create Database → Neon (Serverless Postgres)** → free plan → connect it to this project.
   Vercel adds `DATABASE_URL` to the project for you.
2. Open the database (**Open in Neon** button) → **SQL Editor**.
3. Paste everything from `schema.sql` and click **Run**.

### 3. Make the notification keys (VAPID)
On any computer with Node installed:
```
npx web-push generate-vapid-keys
```
It prints a **Public Key** and a **Private Key**. Keep them; you need them next.

### 4. Set the environment variables
Vercel project → **Settings → Environment Variables** (for Production):

| Name | Value |
|---|---|
| `DATABASE_URL` | already added by the Neon step |
| `VAPID_PUBLIC_KEY` | the Public Key from step 3 |
| `VAPID_PRIVATE_KEY` | the Private Key from step 3 |
| `VAPID_SUBJECT` | `mailto:` + an email of the company, e.g. `mailto:info@example.com` |
| `CRON_SECRET` | a long random password you make up, e.g. 30 letters and numbers |

Then **Deployments → … → Redeploy** so the new values are used.

### 5. Set up the two notification timers (cron-job.org, free)
Vercel's free plan can only run timers once a day, it is only accurate to within the hour and
it works in UTC, while Egypt moves between UTC+2 and UTC+3. So we use **cron-job.org**, which
supports the Cairo time zone:

1. Make a free account on https://cron-job.org.
2. **Create cronjob** #1, the daily summary:
   - URL: `https://YOUR-SITE.vercel.app/api/notify-daily?key=YOUR_CRON_SECRET`
   - Schedule: custom. Every day except **Friday**, at **12:00**.
   - Time zone: **Africa/Cairo**.
3. **Create cronjob** #2, the monthly report:
   - URL: `https://YOUR-SITE.vercel.app/api/notify-monthly?key=YOUR_CRON_SECRET`
   - Schedule: day of month **1**, at **09:00**.
   - Time zone: **Africa/Cairo**.

Both endpoints refuse to run without the secret. They also check the Cairo day and hour
themselves, so a timer that fires at the wrong time sends nothing.

**Test it by hand** at any time (it still needs the secret). `force=1` skips the time check:
```
https://YOUR-SITE.vercel.app/api/notify-daily?key=YOUR_CRON_SECRET&force=1
https://YOUR-SITE.vercel.app/api/notify-monthly?key=YOUR_CRON_SECRET&force=1
```
The answer shows the text that was sent and how many phones got it. Phones that no longer exist
(the push service answers 404/410) are removed automatically.

**Later, on Vercel Pro:** you can drop cron-job.org. Add this to `vercel.json`. Vercel then sends the
secret by itself, and of the two UTC hours, only the one that is 12:00 / 09:00 in Cairo sends anything:
```json
  "crons": [
    { "path": "/api/notify-daily",   "schedule": "0 9,10 * * 0-4,6" },
    { "path": "/api/notify-monthly", "schedule": "0 6,7 1 * *" }
  ]
```

### 6. Install on the phones
- **Android (Chrome):** open the site → menu ⋮ → **Install app** (or "Add to Home screen").
  Open it, then tap **فعّل الإشعارات** at the bottom and allow.
- **iPhone (Safari, iOS 16.4 or newer):** open the site → **Share** → **Add to Home Screen**.
  Then open it **from the Home Screen icon** and tap **فعّل الإشعارات**. On iPhone, notifications
  only work from the Home Screen app, not inside Safari. The app shows a small hint about this once.

Do this on all three phones.

---

## Everyday notes

- **Change staff names:** edit `PEOPLE` at the top of `app.js`, and the same short names in
  `api/_db.js`. Old lines keep the name they were saved with.
- **After changing any file:** change `VERSION` in `sw.js` (e.g. `v1` → `v2`) so the phones load
  the new version. They pick it up the next time the app is opened, and show it on the open after that.
- **Use the real logo for the icons:** put `logo.jpg` in this folder, deploy, open
  `/icons/make-icons.html` on the site, download the 4 pictures into `icons/`, bump `VERSION`, deploy again.
- **Sync rules:** every change gets a time. If two phones change the same line, the later change wins.
  Deleted lines are kept as "deleted" so the delete reaches every phone. Attendance has a fixed id
  per person per day, so a person can never be marked present twice on the same day.
- The status chip at the bottom shows **محفوظ ✓** (all sent), **بيحفظ…** (sending) or
  **مش متصل — محفوظ على الموبايل** (saved on the phone, waiting for network).
- Weather comes from Open-Meteo (free, no key), is kept for 3 hours, shows only on today's page,
  and is hidden when there is no network and nothing saved.

## API (for reference)

| Call | What it does |
|---|---|
| `GET /api/entries?month=2026-12` | all lines of the month, deleted ones too |
| `GET /api/entries?summary=year&year=2026` | money totals per month, summed in SQL |
| `POST /api/entries` `{changes:[…]}` | save lines; a line is replaced only if the incoming `updated_at` is newer |
| `GET /api/subscribe` | the public VAPID key |
| `POST /api/subscribe` `{sub}` | save a phone for notifications |
| `GET /api/notify-daily?key=…` | daily summary (12:00 Cairo, Sat–Thu) |
| `GET /api/notify-monthly?key=…` | monthly report (09:00 Cairo, day 1) |
