// app.js — rendering and orchestration only. All fetching/calculation logic
// lives in weather.js.

import { fetchDryingForecast, searchLocations } from "./weather.js";

const STORAGE_KEY_LOCATION = "linedry.location";
const STORAGE_KEY_INSTALL_DISMISSED = "linedry.installDismissed";
const SEARCH_DEBOUNCE_MS = 400;

// --- DOM references -------------------------------------------------------

const el = {
  lastUpdated: document.getElementById("last-updated"),
  pullIndicator: document.getElementById("pull-indicator"),

  installBanner: document.getElementById("install-banner"),
  installBannerText: document.getElementById("install-banner-text"),
  installActionBtn: document.getElementById("install-action-btn"),
  installDismissBtn: document.getElementById("install-dismiss-btn"),

  locationLabel: document.getElementById("location-label"),
  changeLocationBtn: document.getElementById("change-location-btn"),
  locationSearch: document.getElementById("location-search"),
  locationSearchInput: document.getElementById("location-search-input"),
  locationResults: document.getElementById("location-results"),
  locationSearchStatus: document.getElementById("location-search-status"),
  locationSearchCancelBtn: document.getElementById("location-search-cancel-btn"),
  locationError: document.getElementById("location-error"),
  locationErrorText: document.getElementById("location-error-text"),

  loadingIndicator: document.getElementById("loading-indicator"),
  fetchError: document.getElementById("fetch-error"),
  fetchErrorText: document.getElementById("fetch-error-text"),
  retryBtn: document.getElementById("retry-btn"),
  verdictCard: document.getElementById("verdict-card"),
  verdictLabel: document.getElementById("verdict-label"),
  verdictDetail: document.getElementById("verdict-detail"),
  verdictWindow: document.getElementById("verdict-window"),

  currentConditions: document.getElementById("current-conditions"),
  conditionsList: document.getElementById("conditions-list"),

  hourlyTimeline: document.getElementById("hourly-timeline"),
  hourlyList: document.getElementById("hourly-list"),
};

// --- State ------------------------------------------------------------

let currentLocation = null; // { lat, lon, label }
let lastFetchedAt = null;
let clockTimer = null;

// --- Location persistence ----------------------------------------------

function loadStoredLocation() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LOCATION);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function storeLocation(location) {
  try {
    localStorage.setItem(STORAGE_KEY_LOCATION, JSON.stringify(location));
  } catch {
    // localStorage unavailable; non-fatal, just won't persist.
  }
}

// --- Rendering: last updated --------------------------------------------

function formatTime(date) {
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function renderLastUpdated() {
  if (!lastFetchedAt) {
    el.lastUpdated.textContent = "Last updated: —";
    return;
  }
  el.lastUpdated.textContent = `Last updated: ${formatTime(lastFetchedAt)}`;
}

function startLiveClock() {
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = setInterval(renderLastUpdated, 30_000);
}

// --- Rendering: location -------------------------------------------------

function renderLocation() {
  if (!currentLocation) {
    el.locationLabel.textContent = "Locating…";
    return;
  }
  el.locationLabel.textContent = currentLocation.label;
}

function showLocationError(message) {
  el.locationError.hidden = false;
  el.locationErrorText.textContent = message;
}

function clearLocationError() {
  el.locationError.hidden = true;
  el.locationErrorText.textContent = "";
}

// --- Rendering: loading / error / verdict --------------------------------

function showLoading() {
  el.loadingIndicator.hidden = false;
  el.fetchError.hidden = true;
  el.verdictCard.hidden = true;
  el.currentConditions.hidden = true;
  el.hourlyTimeline.hidden = true;
}

function showFetchError(message) {
  el.loadingIndicator.hidden = true;
  el.fetchError.hidden = false;
  el.fetchErrorText.textContent = message;
  el.verdictCard.hidden = true;
  el.currentConditions.hidden = true;
  el.hourlyTimeline.hidden = true;
}

function describeVerdict(result) {
  switch (result.verdict) {
    case "RAIN":
      return "Not recommended, rain expected";
    case "GOOD":
      return "Good drying conditions";
    case "MARGINAL":
      return "Marginal drying conditions";
    case "BAD":
      return "Poor drying conditions";
    default:
      return "";
  }
}

function formatHours(hours) {
  if (hours == null) return "";
  const rounded = Math.round(hours * 10) / 10;
  return `${rounded} hour${rounded === 1 ? "" : "s"}`;
}

function renderForecast(forecast) {
  el.loadingIndicator.hidden = true;
  el.fetchError.hidden = true;

  const { current, best, upcoming } = forecast;

  // Verdict card
  el.verdictCard.hidden = false;
  el.verdictLabel.textContent = current.result.verdict === "RAIN" ? "NOT RECOMMENDED" : current.result.verdict;
  el.verdictDetail.textContent =
    current.result.verdict === "RAIN"
      ? describeVerdict(current.result)
      : `${describeVerdict(current.result)} — estimated drying time ${formatHours(current.result.dryingHours)}`;

  if (best && !best.result.rainExpected && best.time !== current.time) {
    const bestDate = new Date(best.time);
    el.verdictWindow.textContent = `Best window today: around ${formatTime(bestDate)} (${formatHours(best.result.dryingHours)})`;
    el.verdictWindow.hidden = false;
  } else {
    el.verdictWindow.textContent = "";
  }

  // Current conditions
  el.currentConditions.hidden = false;
  const c = current.conditions;
  el.conditionsList.innerHTML = "";
  const rows = [
    ["Temperature", `${Math.round(c.airTemp)}°C`],
    ["Dew point", `${Math.round(c.dewPoint)}°C`],
    ["Wind speed", `${c.windSpeed.toFixed(1)} m/s`],
    ["Cloud cover", `${Math.round(c.cloudCover)}%`],
    ["Chance of rain", `${Math.round(c.precipitationProbability)}%`],
  ];
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    el.conditionsList.append(dt, dd);
  }

  // Hourly timeline
  el.hourlyTimeline.hidden = false;
  el.hourlyList.innerHTML = "";
  for (const hour of upcoming) {
    const li = document.createElement("li");
    const time = document.createElement("span");
    time.className = "hourly-time";
    time.textContent = formatTime(new Date(hour.time));
    const verdict = document.createElement("span");
    verdict.className = "hourly-verdict";
    verdict.textContent = hour.result.verdict === "RAIN" ? "RAIN" : hour.result.verdict;
    const detail = document.createElement("span");
    detail.className = "hourly-detail";
    detail.textContent = hour.result.rainExpected ? "" : formatHours(hour.result.dryingHours);
    li.append(time, verdict, detail);
    el.hourlyList.append(li);
  }
}

// --- Fetch orchestration --------------------------------------------------

async function refreshWeather() {
  if (!currentLocation) return;
  showLoading();
  try {
    const forecast = await fetchDryingForecast(currentLocation.lat, currentLocation.lon);
    lastFetchedAt = forecast.fetchedAt;
    renderLastUpdated();
    renderForecast(forecast);
  } catch (err) {
    showFetchError(err.message || "Could not load weather data. Check your connection and try again.");
  }
}

function setLocation(location) {
  currentLocation = location;
  storeLocation(location);
  renderLocation();
  clearLocationError();
  refreshWeather();
}

// --- Geolocation -----------------------------------------------------

function tryGeolocation() {
  if (!("geolocation" in navigator)) {
    openLocationSearch();
    showLocationError("Geolocation is not available on this device. Search for your city instead.");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      setLocation({
        lat: position.coords.latitude,
        lon: position.coords.longitude,
        label: "Current location",
      });
    },
    () => {
      openLocationSearch();
      showLocationError("Location access denied. Search for your city instead.");
    },
    { timeout: 10_000 }
  );
}

// --- Location search UI --------------------------------------------------

let searchDebounceTimer = null;

function openLocationSearch() {
  el.locationSearch.hidden = false;
}

function closeLocationSearch() {
  el.locationSearch.hidden = true;
  el.locationSearchInput.value = "";
  el.locationResults.innerHTML = "";
  el.locationSearchStatus.textContent = "";
}

function renderSearchResults(results) {
  el.locationResults.innerHTML = "";
  if (results.length === 0) {
    el.locationSearchStatus.textContent = "No matching cities found.";
    return;
  }
  el.locationSearchStatus.textContent = "";
  for (const result of results) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    const parts = [result.name, result.admin1, result.country].filter(Boolean);
    btn.type = "button";
    btn.textContent = parts.join(", ");
    btn.addEventListener("click", () => {
      setLocation({ lat: result.latitude, lon: result.longitude, label: parts.join(", ") });
      closeLocationSearch();
    });
    li.append(btn);
    el.locationResults.append(li);
  }
}

function handleSearchInput() {
  clearTimeout(searchDebounceTimer);
  const query = el.locationSearchInput.value;
  if (!query.trim()) {
    el.locationResults.innerHTML = "";
    el.locationSearchStatus.textContent = "";
    return;
  }
  el.locationSearchStatus.textContent = "Searching…";
  searchDebounceTimer = setTimeout(async () => {
    try {
      const results = await searchLocations(query);
      renderSearchResults(results);
    } catch {
      el.locationSearchStatus.textContent = "Search failed. Check your connection and try again.";
    }
  }, SEARCH_DEBOUNCE_MS);
}

// --- Install banner --------------------------------------------------

let deferredInstallPrompt = null;

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}

function isIosSafari() {
  const ua = window.navigator.userAgent;
  const isIos = /iphone|ipad|ipod/i.test(ua);
  const isSafari = /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua);
  return isIos && isSafari;
}

function installDismissed() {
  return localStorage.getItem(STORAGE_KEY_INSTALL_DISMISSED) === "1";
}

function dismissInstallBanner() {
  localStorage.setItem(STORAGE_KEY_INSTALL_DISMISSED, "1");
  el.installBanner.hidden = true;
}

function showInstallBanner(text, { withAction } = {}) {
  if (isStandalone() || installDismissed()) return;
  el.installBannerText.textContent = text;
  el.installActionBtn.hidden = !withAction;
  el.installBanner.hidden = false;
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  showInstallBanner("Install this app for quicker access", { withAction: true });
});

el.installActionBtn.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  el.installBanner.hidden = true;
});

el.installDismissBtn.addEventListener("click", dismissInstallBanner);

function initInstallBanner() {
  if (isStandalone() || installDismissed()) return;
  if (isIosSafari()) {
    showInstallBanner('Add to your home screen: tap the share icon, then "Add to Home Screen".');
  }
  // Android/Chrome case is handled by the beforeinstallprompt listener above.
}

// --- Pull-to-refresh --------------------------------------------------

function initPullToRefresh() {
  let startY = null;
  const THRESHOLD = 70;

  window.addEventListener(
    "touchstart",
    (e) => {
      if (window.scrollY === 0) {
        startY = e.touches[0].clientY;
      } else {
        startY = null;
      }
    },
    { passive: true }
  );

  window.addEventListener(
    "touchmove",
    (e) => {
      if (startY === null) return;
      const deltaY = e.touches[0].clientY - startY;
      if (deltaY > THRESHOLD) {
        el.pullIndicator.hidden = false;
        el.pullIndicator.textContent = "Release to refresh…";
      }
    },
    { passive: true }
  );

  window.addEventListener(
    "touchend",
    () => {
      if (!el.pullIndicator.hidden && el.pullIndicator.textContent === "Release to refresh…") {
        el.pullIndicator.textContent = "Refreshing…";
        refreshWeather().finally(() => {
          el.pullIndicator.hidden = true;
        });
      }
      startY = null;
    },
    { passive: true }
  );
}

// --- Event wiring --------------------------------------------------

el.changeLocationBtn.addEventListener("click", () => {
  if (el.locationSearch.hidden) {
    openLocationSearch();
  } else {
    closeLocationSearch();
  }
});
el.locationSearchCancelBtn.addEventListener("click", closeLocationSearch);
el.locationSearchInput.addEventListener("input", handleSearchInput);
el.retryBtn.addEventListener("click", refreshWeather);

// --- Init --------------------------------------------------

function init() {
  renderLastUpdated();
  startLiveClock();
  initInstallBanner();
  initPullToRefresh();

  const stored = loadStoredLocation();
  if (stored) {
    currentLocation = stored;
    renderLocation();
    refreshWeather();
  } else {
    renderLocation();
    tryGeolocation();
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {
      // Offline shell caching is a progressive enhancement; ignore failures.
    });
  }
}

init();
