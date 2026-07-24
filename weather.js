// weather.js
// Weather fetching (Open-Meteo) + drying-time calculation.
// Deliberately contains no DOM references so it can be reused unchanged
// when the UI is rebuilt.

const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
// Open-Meteo has no reverse-geocoding endpoint; BigDataCloud's client-side
// reverse geocode API is free, requires no key, and is CORS-enabled for
// direct browser use.
const REVERSE_GEOCODING_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client";

const HOURLY_PARAMS = [
  "temperature_2m",
  "dew_point_2m",
  "wind_speed_10m",
  "cloud_cover",
  "precipitation_probability",
].join(",");

const RAIN_PROBABILITY_THRESHOLD = 30;
const DRYING_HOURS_MIN = 0.5;
const DRYING_HOURS_MAX = 12;

// Reference conditions used to normalize the evaporative-potential score.
const REFERENCE_CONDITIONS = {
  airTemp: 20,
  dewPoint: 10,
  windSpeed: 3,
  cloudCover: 0,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Saturation vapor pressure (hPa) at temperature T (°C), Magnus formula. */
function saturationVaporPressure(tempC) {
  return 6.1094 * Math.exp((17.625 * tempC) / (tempC + 243.04));
}

/** Evaporative potential score from the given hourly conditions. */
function evaporativePotential({ airTemp, dewPoint, windSpeed, cloudCover }) {
  const vpd = saturationVaporPressure(airTemp) - saturationVaporPressure(dewPoint);
  const windFactor = 1 + 0.6 * Math.sqrt(Math.max(0, windSpeed));
  const solarFactor = 1 + 0.3 * (1 - cloudCover / 100);
  return vpd * windFactor * solarFactor;
}

const EP_REF = evaporativePotential(REFERENCE_CONDITIONS);

/**
 * Verdict thresholds, expressed in resulting drying hours.
 * GOOD <= 3h, MARGINAL <= 6h, BAD otherwise. Rain overrides all of these.
 */
function verdictFromHours(hours) {
  if (hours <= 3) return "GOOD";
  if (hours <= 6) return "MARGINAL";
  return "BAD";
}

/**
 * Core calculation. Input: one hour of conditions.
 * Output: { verdict, dryingHours, rainExpected }
 * dryingHours is null when rainExpected is true.
 */
export function calculateDrying({ airTemp, dewPoint, windSpeed, cloudCover, precipitationProbability }) {
  if (precipitationProbability > RAIN_PROBABILITY_THRESHOLD) {
    return { verdict: "RAIN", dryingHours: null, rainExpected: true };
  }

  const ep = evaporativePotential({ airTemp, dewPoint, windSpeed, cloudCover });
  const rawHours = 1.5 * (EP_REF / ep);
  const dryingHours = clamp(rawHours, DRYING_HOURS_MIN, DRYING_HOURS_MAX);

  return { verdict: verdictFromHours(dryingHours), dryingHours, rainExpected: false };
}

/**
 * Fetches hourly forecast data for a location and returns the current-hour
 * result plus the next 12 hours, along with the best window in that range.
 */
export async function fetchDryingForecast(lat, lon) {
  const url = new URL(FORECAST_URL);
  url.searchParams.set("latitude", lat);
  url.searchParams.set("longitude", lon);
  url.searchParams.set("hourly", HOURLY_PARAMS);
  url.searchParams.set("wind_speed_unit", "ms");
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "2");

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Weather fetch failed (${response.status})`);
  }
  const data = await response.json();
  const hourly = data.hourly;
  if (!hourly || !Array.isArray(hourly.time)) {
    throw new Error("Unexpected forecast response shape");
  }

  const now = Date.now();
  let currentIndex = 0;
  let smallestDiff = Infinity;
  hourly.time.forEach((iso, i) => {
    const diff = Math.abs(new Date(iso).getTime() - now);
    if (diff < smallestDiff) {
      smallestDiff = diff;
      currentIndex = i;
    }
  });

  const windowEnd = Math.min(hourly.time.length, currentIndex + 13);
  const hours = [];
  for (let i = currentIndex; i < windowEnd; i++) {
    const conditions = {
      airTemp: hourly.temperature_2m[i],
      dewPoint: hourly.dew_point_2m[i],
      windSpeed: hourly.wind_speed_10m[i],
      cloudCover: hourly.cloud_cover[i],
      precipitationProbability: hourly.precipitation_probability[i],
    };
    hours.push({
      time: hourly.time[i],
      conditions,
      result: calculateDrying(conditions),
    });
  }

  const current = hours[0];
  const upcoming = hours.slice(1);

  const best = hours.reduce((acc, hour) => {
    if (hour.result.rainExpected) return acc;
    if (!acc) return hour;
    if (acc.result.rainExpected) return hour;
    return hour.result.dryingHours < acc.result.dryingHours ? hour : acc;
  }, null);

  return {
    fetchedAt: new Date(),
    current,
    upcoming,
    hours,
    best,
  };
}

/** Searches the Open-Meteo geocoding API for matching place names. */
export async function searchLocations(query) {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const url = new URL(GEOCODING_URL);
  url.searchParams.set("name", trimmed);
  url.searchParams.set("count", "8");
  url.searchParams.set("language", "en");
  url.searchParams.set("format", "json");

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Location search failed (${response.status})`);
  }
  const data = await response.json();
  if (!Array.isArray(data.results)) return [];

  return data.results.map((r) => ({
    name: r.name,
    admin1: r.admin1 || "",
    country: r.country || "",
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

/**
 * Reverse-geocodes coordinates to a place name, in the same shape as
 * searchLocations() results, so callers can render either consistently.
 */
export async function reverseGeocode(lat, lon) {
  const url = new URL(REVERSE_GEOCODING_URL);
  url.searchParams.set("latitude", lat);
  url.searchParams.set("longitude", lon);
  url.searchParams.set("localityLanguage", "en");

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Reverse geocoding failed (${response.status})`);
  }
  const data = await response.json();

  const name = data.city || data.locality || data.principalSubdivision || "";
  if (!name) {
    throw new Error("No place name found for this location");
  }
  const admin1 = data.principalSubdivision && data.principalSubdivision !== name ? data.principalSubdivision : "";

  // BigDataCloud's countryName is a formal ISO designation (e.g. "United
  // Kingdom of Great Britain and Northern Ireland (the)"); Intl.DisplayNames
  // gives the common short form, matching what the search geocoder returns.
  let country = data.countryName || "";
  if (data.countryCode) {
    try {
      country = new Intl.DisplayNames(["en"], { type: "region" }).of(data.countryCode);
    } catch {
      // Fall back to the raw country name if Intl.DisplayNames is unavailable.
    }
  }

  return {
    name,
    admin1,
    country,
    latitude: lat,
    longitude: lon,
  };
}
