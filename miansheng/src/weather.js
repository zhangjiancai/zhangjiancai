/* weather.js — 可选：Open-Meteo 室外天气（无需 API key）。
 * 只有用户主动点「获取室外天气」时才会把经纬度发出去；室内温度/湿度/CO₂仍需手动填。
 */

const CACHE_KEY = 'miansheng-weather-v1';
const CACHE_MS = 30 * 60 * 1000;

const WMO = {
  0: ['晴朗', 'sun'], 1: ['大部晴朗', 'sun'], 2: ['局部多云', 'cloud'], 3: ['阴天', 'cloud'],
  45: ['有雾', 'cloud'], 48: ['雾凇', 'cloud'],
  51: ['小毛毛雨', 'droplet'], 53: ['毛毛雨', 'droplet'], 55: ['较强毛毛雨', 'droplet'],
  56: ['冻毛毛雨', 'droplet'], 57: ['强冻毛毛雨', 'droplet'],
  61: ['小雨', 'droplet'], 63: ['中雨', 'droplet'], 65: ['大雨', 'droplet'],
  66: ['冻雨', 'droplet'], 67: ['强冻雨', 'droplet'],
  71: ['小雪', 'cloud'], 73: ['中雪', 'cloud'], 75: ['大雪', 'cloud'], 77: ['米雪', 'cloud'],
  80: ['阵雨', 'droplet'], 81: ['中阵雨', 'droplet'], 82: ['强阵雨', 'droplet'],
  85: ['阵雪', 'cloud'], 86: ['强阵雪', 'cloud'],
  95: ['雷暴', 'cloud'], 96: ['雷暴伴冰雹', 'cloud'], 99: ['强雷暴伴冰雹', 'cloud']
};

export function describeWeather(code) {
  return WMO[code] || ['天气未知', 'cloud'];
}

export async function geolocate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('这个浏览器不支持定位。你可以跳过，手动填写室内环境。'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      (err) => {
        const msg = err.code === 1
          ? '定位权限被拒绝。不是必须的，手动填写室内环境即可。'
          : err.code === 3 ? '定位超时，稍后再试。' : '暂时拿不到位置。';
        reject(new Error(msg));
      },
      { enableHighAccuracy: false, timeout: 9000, maximumAge: 10 * 60 * 1000 }
    );
  });
}

export async function fetchWeather(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.data;
    }
  } catch { /* ignore */ }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('current', 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m');
  url.searchParams.set('daily', 'temperature_2m_min,temperature_2m_max');
  url.searchParams.set('timezone', 'auto');
  url.searchParams.set('forecast_days', '1');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`天气服务暂时不可用（HTTP ${res.status}）`);
  const json = await res.json();
  const [label, icon] = describeWeather(json.current?.weather_code);
  const data = {
    label,
    icon,
    code: json.current?.weather_code ?? null,
    temp: Math.round(json.current?.temperature_2m ?? 0),
    feels: Math.round(json.current?.apparent_temperature ?? 0),
    humidity: Math.round(json.current?.relative_humidity_2m ?? 0),
    wind: Math.round(json.current?.wind_speed_10m ?? 0),
    tempMin: Math.round(json.daily?.temperature_2m_min?.[0] ?? 0),
    tempMax: Math.round(json.daily?.temperature_2m_max?.[0] ?? 0),
    fetchedAt: Date.now()
  };
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ key, at: Date.now(), data })); } catch { /* ignore */ }
  return data;
}

export function weatherLine(w) {
  if (!w) return '还没有室外天气';
  return `${w.label} · 室外 ${w.tempMin}–${w.tempMax}°C · 湿度 ${w.humidity}%`;
}
