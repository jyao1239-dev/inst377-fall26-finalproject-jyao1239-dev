"use strict";

const $ = id => document.getElementById(id);
const write = (id, value) => { $(id).textContent = value; };
const setStatus = (id, value) => { write(id, value); $(id).hidden = !value; };
const valueWith = (value, unit = "") => Number.isFinite(value) ? `${value}${unit}` : "—";
let selectedPlace;
let outlook;
let datePicker;
let chart;
let forecastVersion = 0;
let plansReady = false;
let changingPlans = false;
let loadingPlans = false;

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error("Could not reach the app. Check your connection and try again.");
  }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || "The request failed. Try again soon.");
  if (!body) throw new Error("The app returned an unexpected response.");
  return body;
}

function labelForPlace(place) {
  return [...new Set([place.name, place.region, place.country].filter(Boolean))].join(", ");
}

function localTime(time, zone, date = false) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    ...(date ? { month: "short", day: "numeric" } : {}),
    hour: "numeric", minute: "2-digit", timeZoneName: "short"
  }).format(new Date(time * 1000));
}

function dayLabel(date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC"
  }).format(new Date(`${date}T12:00:00Z`));
}

function element(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}

async function searchCity(query) {
  if ($("city-submit").disabled) return;
  $("city-submit").disabled = $("try-example").disabled = true;
  $("locations").replaceChildren();
  setStatus("search-status", "Looking for cities…");
  try {
    const { locations } = await api(`/api/locations?${new URLSearchParams({ q: query })}`);
    if (!locations.length) return setStatus("search-status", "No matching cities. Try a different name.");
    for (const place of locations) {
      const label = labelForPlace(place);
      const duplicates = locations.filter(result => labelForPlace(result) === label);
      const detail = place.district && duplicates.filter(result => result.district === place.district).length === 1
        ? place.district : `${place.latitude.toFixed(3)}, ${place.longitude.toFixed(3)}`;
      const button = element("button", duplicates.length > 1 ? `${label} (${detail})` : label);
      button.type = "button";
      button.className = "secondary";
      button.addEventListener("click", () => loadForecast(place));
      const item = element("li");
      item.append(button);
      $("locations").append(item);
    }
    setStatus("search-status", "Choose a matching city.");
  } catch (error) {
    setStatus("search-status", error.message);
  } finally {
    $("city-submit").disabled = $("try-example").disabled = false;
  }
}

async function loadForecast(place) {
  const version = ++forecastVersion;
  outlook = selectedPlace = null;
  $("forecast").hidden = true;
  syncButtons();
  setStatus("forecast-status", `Loading the outlook for ${labelForPlace(place)}…`);
  try {
    const params = new URLSearchParams({ lat: place.latitude, lon: place.longitude, timezone: place.timezone });
    const result = await api(`/api/conditions?${params}`);
    if (version !== forecastVersion) return;
    selectedPlace = place;
    outlook = result;
    renderForecast();
    const hasMissing = result.hourly.some(hour => hour.aqi === null);
    setStatus("forecast-status", !result.airQualityAvailable
      ? "Air-quality data is unavailable. The weather forecast is still shown."
      : hasMissing ? "Some forecast hours have no AQI. These hours are marked Unavailable." : "");
  } catch (error) {
    if (version !== forecastVersion) return;
    outlook = selectedPlace = null;
    $("forecast").hidden = true;
    syncButtons();
    setStatus("forecast-status", error.message);
  }
}

function renderForecast() {
  const { current, daily, timezone, hourly } = outlook;
  write("forecast-title", labelForPlace(selectedPlace));
  write("local-zone", timezone);
  write("now-temp", valueWith(current.temperature, " °C"));
  write("now-wind", valueWith(current.wind, " km/h"));
  write("now-aqi", valueWith(current.aqi));
  const bothMissing = current.pm25 === null && current.pm10 === null;
  write("now-pm", bothMissing ? "—" : `${valueWith(current.pm25)} / ${valueWith(current.pm10)} µg/m³`);
  const weatherTime = current.weatherTime ? localTime(current.weatherTime, timezone, true) : "unavailable";
  const airTime = current.airTime ? localTime(current.airTime, timezone, true) : "unavailable";
  write("reading-times", `Weather: ${weatherTime} · Air quality: ${airTime}`);
  const dayNodes = daily.map(day => {
    const card = element("li");
    const aqiValues = hourly.filter(hour => hour.date === day.date && Number.isFinite(hour.aqi)).map(hour => hour.aqi);
    card.append(element("strong", dayLabel(day.date)),
      element("p", `High ${valueWith(day.high, " °C")} · Low ${valueWith(day.low, " °C")}`),
      element("p", `Precipitation up to ${valueWith(day.rain, "%")}`),
      element("p", aqiValues.length ? `Forecast AQI peak: ${Math.max(...aqiValues)}` : "Forecast AQI: Unavailable"));
    return card;
  });
  $("forecast-days").replaceChildren(...dayNodes);
  $("forecast").hidden = false;

  datePicker?.destroy();
  datePicker = undefined;
  const input = $("plan-date");
  input.type = "date";
  const dates = [...new Set(hourly.map(hour => hour.date))];
  const firstFuture = hourly.find(hour => hour.time * 1000 >= Date.now());
  const initial = firstFuture?.date || dates[0];
  input.min = dates[0];
  input.max = dates.at(-1);
  input.value = initial;
  if (window.flatpickr) {
    // The picker chooses a calendar date, while option values retain unambiguous Unix times.
    input.type = "text";
    datePicker = window.flatpickr(input, {
      dateFormat: "Y-m-d", minDate: dates[0], maxDate: dates.at(-1),
      defaultDate: initial, enable: dates, disableMobile: true
    });
  }
  renderHours();
}

function renderHours() {
  if (!outlook) return;
  const date = $("plan-date").value;
  const hours = outlook.hourly.filter(hour => hour.date === date);
  const future = hours.filter(hour => hour.time * 1000 >= Date.now());
  $("plan-hour").replaceChildren(...future.map(hour => {
    const option = element("option", localTime(hour.time, outlook.timezone));
    option.value = hour.time;
    return option;
  }));
  $("plan-hour").disabled = !future.length;
  if (!future.length) $("plan-hour").append(element("option", "No future hours"));
  renderChart(hours);
  renderHourRating();
}

function renderChart(hours) {
  chart?.destroy();
  chart = undefined;
  if (!window.Chart || !hours.length) {
    $("chart-wrap").hidden = true;
    write("chart-label", window.Chart ? "No hourly data for this date." : "Chart unavailable. Hourly values are still shown below.");
    return;
  }
  $("chart-wrap").hidden = false;
  write("chart-label", "Hourly temperature (left axis) and U.S. AQI (right axis). Gaps indicate unavailable values.");
  chart = new window.Chart($("conditions-chart"), {
    type: "line",
    data: {
      labels: hours.map(hour => localTime(hour.time, outlook.timezone)),
      datasets: [
        { label: "Temperature (°C)", data: hours.map(hour => hour.temperature), yAxisID: "temperature", borderColor: "#185843", pointRadius: 2 },
        { label: "U.S. AQI", data: hours.map(hour => hour.aqi), yAxisID: "aqi", borderColor: "#a64d20", pointRadius: 2 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false, spanGaps: false,
      animation: false,
      scales: {
        x: { ticks: { maxTicksLimit: 6 } },
        temperature: { position: "left", title: { display: true, text: "°C" } },
        aqi: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: "U.S. AQI" } }
      }
    }
  });
}

function selectedHour() {
  if ($("plan-hour").disabled) return undefined;
  return outlook?.hourly.find(hour => hour.time === Number($("plan-hour").value));
}

function renderHourRating() {
  const hour = selectedHour();
  const label = hour?.rating.label || "Unavailable";
  $("rating").dataset.rating = label;
  write("rating", label);
  write("rating-reason", hour?.rating.reason || "Choose an available future hour.");
  write("selected-values", hour
    ? `${localTime(hour.time, outlook.timezone)} · Temperature ${valueWith(hour.temperature, " °C")} · Precipitation ${valueWith(hour.rain, "%")} · Wind ${valueWith(hour.wind, " km/h")} · U.S. AQI ${valueWith(hour.aqi)}`
    : "");
  syncButtons();
}

function syncButtons() {
  $("save-plan").disabled = !plansReady || changingPlans || loadingPlans || !selectedHour();
  $("reload-plans").disabled = changingPlans || loadingPlans;
  for (const button of $("saved-plans").querySelectorAll("button")) button.disabled = changingPlans || loadingPlans;
}

function renderPlans(plans) {
  const items = plans.map(plan => {
    const item = element("li");
    const details = element("div");
    details.append(element("strong", `${plan.activity} · ${plan.location_name}`),
      element("p", localTime(Date.parse(plan.starts_at) / 1000, plan.timezone, true)));
    const snapshot = plan.weather_snapshot;
    const summary = element("p", `Saved forecast: ${snapshot.label} · ${valueWith(snapshot.temperature, " °C")} · ${valueWith(snapshot.rain, "%")} precipitation · U.S. AQI ${valueWith(snapshot.aqi)}`);
    summary.className = "muted";
    details.append(summary);
    const remove = element("button", "Delete");
    remove.type = "button";
    remove.className = "secondary";
    remove.setAttribute("aria-label", `Delete ${plan.activity} in ${plan.location_name}`);
    remove.addEventListener("click", () => removePlan(plan.id));
    item.append(details, remove);
    return item;
  });
  $("saved-plans").replaceChildren(...items);
}

async function refreshPlans(successMessage) {
  if (loadingPlans) return;
  loadingPlans = true;
  syncButtons();
  setStatus("plans-status", "Loading saved plans…");
  try {
    const { plans } = await api("/api/plans");
    renderPlans(plans);
    plansReady = true;
    setStatus("plans-status", successMessage || (plans.length ? "" : "No saved plans in this browser yet."));
  } catch (error) {
    plansReady = false;
    $("saved-plans").replaceChildren();
    setStatus("plans-status", successMessage ? `${successMessage} ${error.message}` : error.message);
  } finally {
    loadingPlans = false;
    syncButtons();
  }
}

async function savePlan(event) {
  event.preventDefault();
  const hour = selectedHour();
  if (!hour || changingPlans || loadingPlans || !plansReady) return;
  const place = selectedPlace;
  changingPlans = true;
  syncButtons();
  setStatus("plans-status", "Saving your activity…");
  try {
    await api("/api/plans", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Breathe-Go": "planner" },
      body: JSON.stringify({
        activity: $("activity").value, locationName: labelForPlace(place),
        latitude: place.latitude, longitude: place.longitude, timezone: outlook.timezone, startsAt: hour.time
      })
    });
    await refreshPlans("Plan saved.");
  } catch (error) {
    setStatus("plans-status", error.message);
  } finally {
    changingPlans = false;
    syncButtons();
  }
}

async function removePlan(id) {
  if (changingPlans || loadingPlans) return;
  changingPlans = true;
  syncButtons();
  try {
    await api(`/api/plans/${encodeURIComponent(id)}`, {
      method: "DELETE", headers: { "X-Breathe-Go": "planner" }
    });
    await refreshPlans("Plan deleted.");
  } catch (error) {
    setStatus("plans-status", error.message);
  } finally {
    changingPlans = false;
    syncButtons();
  }
}

$("city-form").addEventListener("submit", event => {
  event.preventDefault();
  searchCity($("city-query").value.trim());
});
$("try-example").addEventListener("click", () => {
  $("city-query").value = "College Park";
  searchCity("College Park");
});
$("plan-date").addEventListener("change", renderHours);
$("plan-hour").addEventListener("change", renderHourRating);
$("plan-form").addEventListener("submit", savePlan);
$("reload-plans").addEventListener("click", () => refreshPlans());
refreshPlans();
