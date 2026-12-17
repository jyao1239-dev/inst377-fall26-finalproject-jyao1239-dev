"use strict";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const missing = value => Number.isFinite(value) ? value : null;
const validTimestamp = value => Number.isInteger(value) && value > 0 && value <= 4_102_444_800;

function classify({ temperature, rain, aqi }) {
  if (![temperature, rain, aqi].every(Number.isFinite)) {
    return { label: "Unavailable", reason: "Temperature, precipitation probability, or US AQI missing." };
  }
  const avoid = [];
  if (aqi > 100) avoid.push("US AQI is above 100");
  if (rain > 60) avoid.push("precipitation probability is above 60%");
  if (temperature < 5 || temperature > 35) avoid.push("temperature is outside 5–35 °C");
  if (avoid.length) return { label: "Avoid", reason: avoid.join("; ") + "." };
  if (aqi <= 50 && rain <= 30 && temperature >= 10 && temperature <= 30) {
    return { label: "Good", reason: "US AQI, precipitation probability, and temperature meet planner’s Good thresholds." };
  }
  return { label: "Caution", reason: "At least one value is outside  planner’s Good range." };
}

function validateCoordinates(lat, lon, zone) {
  const parse = (value, limit) => {
    if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?\d+(\.\d+)?$/.test(value.trim()))) return NaN;
    const number = Number(value);
    return Number.isFinite(number) && Math.abs(number) <= limit ? Math.round(number * 1e5) / 1e5 : NaN;
  };
  const latitude = parse(lat, 90), longitude = parse(lon, 180);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new HttpError(400, "Enter valid latitude and longitude values.");
  const timezone = zone === undefined ? "auto" : zone;
  if (typeof timezone !== "string" || timezone.length > 64 || !/^[a-zA-Z0-9_+/-]+$/.test(timezone)) {
    throw new HttpError(400, "Select a valid time zone.");
  }
  if (timezone !== "auto") {
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
    catch { throw new HttpError(400, "Not a valid time zone."); }
  }
  return { latitude, longitude, timezone };
}

function dateInZone(seconds, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(seconds * 1000)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function normalizeForecast(weather, air) {
  const timezone = weather?.timezone;
  const weatherTimes = weather?.hourly?.time;
  if (typeof timezone !== "string" || !Array.isArray(weatherTimes) || !weatherTimes.some(validTimestamp)) {
    throw new HttpError(502, "API did not sent a valid forecast. Try again.");
  }
  // Join by Unix seconds, not array position or the provider's grid coordinates.
  const hourlyAir = new Map((Array.isArray(air?.hourly?.time) ? air.hourly.time : []).map((time, index) => [time, index]));
  const hours = weatherTimes.flatMap((time, index) => {
    if (!validTimestamp(time)) return [];
    const airIndex = hourlyAir.get(time);
    const values = {
      time, date: dateInZone(time, timezone),
      temperature: missing(weather.hourly.temperature_2m?.[index]),
      rain: missing(weather.hourly.precipitation_probability?.[index]),
      wind: missing(weather.hourly.wind_speed_10m?.[index]),
      code: missing(weather.hourly.weather_code?.[index]),
      aqi: missing(air?.hourly?.us_aqi?.[airIndex]),
      pm25: missing(air?.hourly?.pm2_5?.[airIndex]),
      pm10: missing(air?.hourly?.pm10?.[airIndex])
    };
    return [{ ...values, rating: classify(values) }];
  });
  const daily = (Array.isArray(weather.daily?.time) ? weather.daily.time : []).flatMap((time, index) =>
    validTimestamp(time) ? [{
      date: dateInZone(time, timezone),
      high: missing(weather.daily.temperature_2m_max?.[index]),
      low: missing(weather.daily.temperature_2m_min?.[index]),
      rain: missing(weather.daily.precipitation_probability_max?.[index])
    }] : []
  );
  const current = {
    weatherTime: validTimestamp(weather.current?.time) ? weather.current.time : null,
    airTime: validTimestamp(air?.current?.time) ? air.current.time : null,
    temperature: missing(weather.current?.temperature_2m),
    wind: missing(weather.current?.wind_speed_10m),
    code: missing(weather.current?.weather_code),
    aqi: missing(air?.current?.us_aqi),
    pm25: missing(air?.current?.pm2_5),
    pm10: missing(air?.current?.pm10)
  };
  return { timezone, current, hourly: hours, daily, airQualityAvailable: current.aqi !== null || hours.some(hour => hour.aqi !== null) };
}

function createForecastService(fetchImpl = globalThis.fetch) {
  const cache = new Map();

  async function request(base, params) {
    const url = new URL(base);
    url.search = new URLSearchParams(params).toString();
    try {
      const result = await fetchImpl(url, { signal: AbortSignal.timeout(6500), redirect: "error" });
      if (!result.ok) throw new Error("Upstream response not OK");
      return await result.json();
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new HttpError(504, "The forecast provider took too long. Try again soon.");
      }
      throw new HttpError(502, "A data provider is temporarily unavailable. Try again soon.");
    }
  }

  async function locations(query) {
    if (typeof query !== "string" || query.trim().length < 2 || query.trim().length > 80) {
      throw new HttpError(400, "Enter a city name between 2 and 80 characters.");
    }
    const data = await request("https://geocoding-api.open-meteo.com/v1/search", {
      name: query.trim(), count: "8", language: "en", format: "json"
    });
    if (data.results === undefined) return [];
    if (!Array.isArray(data.results)) throw new HttpError(502, "The location provider sent an unexpected response.");
    return data.results.filter(item => typeof item?.name === "string" && Number.isFinite(item.latitude) && Number.isFinite(item.longitude)).map(item => ({
      id: item.id, name: item.name, region: item.admin1 ?? "", district: item.admin2 ?? "", country: item.country ?? "",
      latitude: item.latitude, longitude: item.longitude, timezone: item.timezone ?? "auto"
    }));
  }

  async function loadConditions({ latitude, longitude, timezone }) {
    const common = { latitude, longitude, timezone, forecast_days: "5", timeformat: "unixtime" };
    const [weather, air] = await Promise.all([
      request("https://api.open-meteo.com/v1/forecast", {
        ...common, current: "temperature_2m,weather_code,wind_speed_10m",
        hourly: "temperature_2m,precipitation_probability,wind_speed_10m,weather_code",
        daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        temperature_unit: "celsius", wind_speed_unit: "kmh"
      }),
      request("https://air-quality-api.open-meteo.com/v1/air-quality", {
        ...common, current: "us_aqi,pm2_5,pm10", hourly: "us_aqi,pm2_5,pm10"
      }).catch(() => null)
    ]);
    return normalizeForecast(weather, air);
  }

  async function conditions(coords) {
    // A small, per-process cache avoids duplicate upstream calls during a save.
    const key = JSON.stringify(coords);
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.promise;
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    const entry = { expires: Date.now() + 120_000, promise: loadConditions(coords) };
    cache.set(key, entry);
    try {
      const result = await entry.promise;
      if (!result.airQualityAvailable) entry.expires = Date.now() + 10_000;
      return result;
    } catch (error) {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }
  }
  return { locations, conditions };
}

module.exports = { HttpError, classify, validTimestamp, validateCoordinates, normalizeForecast, createForecastService };
