# Breathe & Go

**INST377 Final Project** · [Live site](https://finalproject-jyao1239.vercel.app/) · [Activity Planner](https://finalproject-jyao1239.vercel.app//planner.html)

Breathe & Go helps students and commuter users to plan activities out in the open air. Users can look up a city, compare five-day forecast and U.S. AQI for the forecast, and rate the hour they have chosen. They may save an activity such as walking, jogging, cycling, and even delete the saved activity from the same browser.

The site comprises three web pages that are Home, About, and the Activity Planner page. The website ratings are for planning purposes only and not medical advise.

## Target browsers

- **Desktop:** Current Chrome, Edge, Firefox, and Safari.
- **Mobile:** Safari on iOS and Chrome on Android.

The layout was tested in Chromium for both desktop and mobile viewport sizes. Testing performed in this manner cannot serve as evidence of testing this layout with target browsers on physical mobile devices.

[Developer Manual (separate copy)](docs/DEVELOPER_MANUAL.md)

## Developer Manual

### System overview

Pages, CSS, and JavaScript code on browser-side reside in the `public/` directory. Chart.js renders forecast graph, Flatpickr deals with date selection. Express is launched with `index.js` file. `lib/forecast.js` module retrieves weather and forecast data from Open-Meteo, performs a search of the cities. Plans are stored in the Supabase using `lib/plans.js` module; they are separated by browser using signed cookies.

### Install and run locally

1. Install Node.js 24 with npm. In the project root, run `npm ci` to install dependencies.
2. In your Supabase project’s **SQL Editor**, run [db/schema.sql](db/schema.sql) to create `public.saved_plans` and set its permissions.
3. Fill in the values below to `.env`.
4. Run `npm start` and open <http://127.0.0.1:3000>. Use `npm run dev` to restart automatically when server files change.

| Variable | What to enter |
| --- | --- |
| `SUPABASE_URL` | The Supabase project URL. |
| `SUPABASE_SECRET_KEY` | A server-only `sb_secret_…` key from the same project, not its publishable key. |
| `SESSION_SECRET` | A random value of at least 32 characters. Keep it the same across deployments. |
| `PORT` | Optional local port; defaults to `3000`. |

Generate a session secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Never commit `.env` or put secret keys in frontend code. City search and forecasts work without Supabase, but saving plans requires it.

### Deploy to Vercel

Please clone the [GitHub repo](https://github.com/jyao1239-dev/inst377-fall26-finalproject-jyao1239-dev) and deploy it using Node.js version 24 to run as an Express app. The deployment should take place from the repo’s root folder, not `public/`. `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `SESSION_SECRET` must be configured for the **Production** stage of execution.

### Manual testing

- Search for **College Park, Maryland**, select a future hour, save a plan, and reload in the same browser. Confirm it is still there, then delete the test plan.

### Server API

| Method and route | What it does | Success |
| --- | --- | --- |
| `GET /api/locations?q=...` | Finds matching cities. | `200` |
| `GET /api/conditions?lat=...&lon=...&timezone=...` | Returns the five-day weather and air-quality outlook for the selected location. | `200` |
| `GET /api/plans` | Lists saved plans for the current browser session. | `200` |
| `POST /api/plans` | Saves an activity, location, future hour, and server-generated forecast snapshot. | `201` |
| `DELETE /api/plans/:id` | Deletes a plan owned by the current browser session. | `204` |

JSON data will be sent which consists of `activity`, `locationName`, `latitude`, `longitude`, `timezone`, and `startsAt` (in Unix seconds). The write APIs need a `X-Breathe-Go: planner` API header. Neither of these have a `PUT`/`PATCH` route.

### Known issues and limitations

- Open-Meteo might give back a missing AQI value. Where there’s an absent value, the app leaves blanks in the chart. And if it can’t compute a rating, it gives the message **Unavailable**.
- There is no synchronization of saved plans on other devices or even other browsers. Deleting a cookie from the browser will result in losing the saved plans for that browser. The saved forecast snapshots remain unaffected.
- When all API endpoints are returning `404` errors at Vercel, make sure Express is deployed. Where only saved plans are returning `503` errors, check the schema of the database. Ensure Supabase url & key and `SESSION_SECRET`.

### Roadmap

1. Test app on actual physical iOS and Android devices, as well as other target browsers.
2. Implement reminders for saved activities.
3. Create optional account functionality in case of synchronization needs.
