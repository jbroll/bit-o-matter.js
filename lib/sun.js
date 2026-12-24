// NOAA solar equations, taken from rtl433-web-receiver/dashboard/src/astro.js.
const RAD = Math.PI / 180;
const HORIZON = -0.833; // refraction plus the sun's radius
const sin = (d) => Math.sin(d * RAD);
const cos = (d) => Math.cos(d * RAD);

function solarPosition(ms) {
  const t = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const L0 = 280.46646 + t * (36000.76983 + t * 0.0003032);
  const M = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const C = sin(M) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + sin(2 * M) * (0.019993 - 0.000101 * t) + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps = 23.4392911 - 0.0130042 * t + 0.00256 * cos(omega);
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqOfTime = 4 * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0)
    - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M)) / RAD;
  return { declination: Math.asin(sin(eps) * sin(lambda)) / RAD, eqOfTime };
}

// The sunrise or sunset of `day`'s local calendar date at the location, or
// null when the sun does not cross the horizon that day.
export function sunTime(event, day, { lat, lon }) {
  const midnight = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const direction = event === "sunrise" ? -1 : 1;
  let ms = midnight + (720 - 4 * lon) * 60000;
  // Each pass re-evaluates the sun's position at the previous estimate.
  for (let i = 0; i < 3; i++) {
    const { declination, eqOfTime } = solarPosition(ms);
    const cosHour = (sin(HORIZON) - sin(lat) * sin(declination)) / (cos(lat) * cos(declination));
    if (!(Math.abs(cosHour) <= 1)) return null;
    ms = midnight + (720 - 4 * lon - eqOfTime + (direction * 4 * Math.acos(cosHour)) / RAD) * 60000;
  }
  return new Date(ms);
}
