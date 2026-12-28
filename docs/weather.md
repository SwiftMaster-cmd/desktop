# Local weather

There's no key and no Desktop module yet: agents call the public APIs directly. The home point is private and not kept in git: read `lat`, `lon`, `tz` and `nwsZone` from `~/.config/desktop/home.json` (local only). Use °F, mph and inches.

| Need | Call |
| --- | --- |
| Now / today | `https://api.open-meteo.com/v1/forecast?latitude=$LAT&longitude=$LON&timezone=America%2FChicago&wind_speed_unit=mph&temperature_unit=fahrenheit&precipitation_unit=inch&current=temperature_2m,apparent_temperature,wind_gusts_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max,sunrise,sunset` |
| Hourly (commute, 1-10pm shift) | the same URL with `hourly=temperature_2m,precipitation_probability,snowfall,wind_gusts_10m,visibility` and `forecast_days=2` |
| Official warnings | `https://api.weather.gov/alerts/active?point=$LAT,$LON`. Always narrow it to the point and send a `User-Agent` header (a generic name, no personal info). |
| Air quality | `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=$LAT&longitude=$LON&current=us_aqi,pm2_5,ozone&timezone=America%2FChicago` |

Ask only for the fields a question needs. `weather_code` is the WMO code (0 clear, 1-3 cloud, 45/48 fog, 51-67 drizzle/rain, 71-77 snow, 80-86 showers, 95-99 thunder).

## Building on it

If a feature needs weather more than once per turn (an island glance, check-ins), add `local-host/weather.mjs`, following `nintendo.mjs`:

- `createWeather({ dataDir, fetchImpl, now })` and `GET /local/weather/now`, `/local/weather/alerts`, owner `accessCheck`.
- A 10-minute cache in `dataDir/weather/` and `stale` in the response.
- A mock-fetch test, plus a row in `docs/agent-services.md` pointing to it.

Surface it around drives and shifts (snow, ice, gusts, alerts), not as a standing widget nobody asked for.
