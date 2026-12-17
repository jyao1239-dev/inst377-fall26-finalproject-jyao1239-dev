"use strict";

const path = require("node:path");
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const dotenv = require("dotenv");
const { HttpError, validTimestamp, validateCoordinates, createForecastService } = require("./lib/forecast.js");
const { getOwner, createPlanStore, UUID } = require("./lib/plans.js");
const { headers: publicHeaders } = require("./vercel.json");

dotenv.config({ path: path.join(__dirname, ".env"), quiet: true });
const activities = new Set(["Walk", "Run", "Bike", "Outdoor time"]);

function configurePlanStore(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return null;
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(6500) }) }
  });
  return createPlanStore(client);
}

function createApp({
  forecasts = createForecastService(),
  plans = null,
  sessionSecret = "",
  secureCookies = false,
  clock = Date.now
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    for (const { key, value } of publicHeaders[0].headers) res.set(key, value);
    next();
  });
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api", express.json({ limit: "8kb" }));

  app.get("/api/locations", async (req, res) => {
    res.json({ locations: await forecasts.locations(req.query.q) });
  });

  app.get("/api/conditions", async (req, res) => {
    const coords = validateCoordinates(req.query.lat, req.query.lon, req.query.timezone);
    res.json(await forecasts.conditions(coords));
  });

  function session(req, res) {
    if (!plans) throw new HttpError(503, "Saved plans are not configured yet.");
    return getOwner(req, res, sessionSecret, secureCookies);
  }

  function requirePlannerRequest(req) {
    if (req.get("X-Breathe-Go") !== "planner" || req.get("Sec-Fetch-Site") === "cross-site") {
      throw new HttpError(403, "Write requests must come from the planner.");
    }
  }

  app.get("/api/plans", async (req, res) => {
    const owner = session(req, res);
    res.json({ plans: await plans.list(owner) });
  });

  app.post("/api/plans", async (req, res) => {
    requirePlannerRequest(req);
    if (!req.is("application/json")) throw new HttpError(415, "Send a JSON plan.");
    const { activity, locationName, latitude, longitude, timezone, startsAt } = req.body ?? {};
    if (!activities.has(activity) || typeof locationName !== "string" || !locationName.trim() || locationName.trim().length > 120) {
      throw new HttpError(400, "Choose a valid activity and location.");
    }
    const coords = validateCoordinates(latitude, longitude, timezone);
    const now = clock();
    if (!validTimestamp(startsAt) || startsAt * 1000 < now || startsAt * 1000 > now + 5 * 86400000) {
      throw new HttpError(400, "Choose a future hour within the five-day outlook.");
    }
    const owner = session(req, res);
    const forecast = await forecasts.conditions(coords);
    const hour = forecast.hourly.find(item => item.time === startsAt);
    if (!hour) throw new HttpError(400, "That hour is no longer in the outlook. Refresh the forecast.");
    const snapshot = {
      temperature: hour.temperature, rain: hour.rain, aqi: hour.aqi,
      label: hour.rating.label, reason: hour.rating.reason
    };
    const plan = await plans.create(owner, {
      activity, location_name: locationName.trim(),
      latitude: coords.latitude, longitude: coords.longitude, timezone: forecast.timezone,
      starts_at: new Date(startsAt * 1000).toISOString(), weather_snapshot: snapshot
    });
    res.status(201).json({ plan });
  });

  app.delete("/api/plans/:id", async (req, res) => {
    requirePlannerRequest(req);
    if (!UUID.test(req.params.id)) throw new HttpError(400, "Invalid plan ID.");
    const owner = session(req, res);
    if (!await plans.remove(owner, req.params.id)) throw new HttpError(404, "Plan not found.");
    res.status(204).end();
  });

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "API route not found.")));
  app.use(express.static(path.join(__dirname, "public")));
  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "The request body is not valid JSON." });
    if (error.type === "entity.too.large") return res.status(413).json({ error: "The request body is too large." });
    console.error("Unexpected request error:", error.name ?? "Error");
    return res.status(500).json({ error: "An unexpected error occurred. Try again soon." });
  });
  return app;
}

const app = createApp({
  plans: configurePlanStore(process.env),
  sessionSecret: process.env.SESSION_SECRET,
  secureCookies: Boolean(process.env.VERCEL) || process.env.SECURE_COOKIES === "true"
});
module.exports = app;
module.exports.createApp = createApp;

if (require.main === module && !process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  app.listen(port, "127.0.0.1", () => console.log(`Breathe & Go: http://127.0.0.1:${port}`));
}
