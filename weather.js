/* AgriScore live weather via OpenWeatherMap (free plan: current weather + 5-day/3-hour forecast).
   Shown on the Weather Risk page. Does NOT change the demo score.
   Needs: store.js (esc, jget, jset) and app.js (t, tf, metric). */
const WEATHER_CONFIG={
  /* Option A (safest): deploy worker/weather-proxy.js and put its URL here. No key in the page. */
  proxyUrl:"",
  /* Option B: key in the page. Anyone can read it and OpenWeatherMap keys cannot be locked to a domain. */
  apiKey:"e69c0b7fcc5404ddb39173d0c64b3966",
  baseUrl:"https://api.openweathermap.org",
  cacheMinutes:30, timeoutMs:10000, maxDays:5
};
const WX_PATHS={weather:"/data/2.5/weather",forecast:"/data/2.5/forecast",geo:"/geo/1.0/direct"};

async function wxCall(endpoint,params){
  if(!WEATHER_CONFIG.proxyUrl&&!WEATHER_CONFIG.apiKey)throw new Error("NO_KEY");
  const url=new URL(WEATHER_CONFIG.proxyUrl||(WEATHER_CONFIG.baseUrl+WX_PATHS[endpoint]));
  if(WEATHER_CONFIG.proxyUrl)url.searchParams.set("endpoint",endpoint);
  else{url.searchParams.set("appid",WEATHER_CONFIG.apiKey);if(endpoint!=="geo")url.searchParams.set("units","metric");}
  Object.entries(params).forEach(([k,v])=>url.searchParams.set(k,v));
  const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),WEATHER_CONFIG.timeoutMs);
  try{
    const res=await fetch(url,{signal:ctrl.signal});
    if(!res.ok)throw new Error("HTTP "+res.status);
    return await res.json();
  }finally{clearTimeout(timer)}
}

/* South African provinces: approximate centre points (capital city). Used when a farmer types only a
   province, or when the town they typed cannot be found. */
const SA_PROVINCES=[
  {name:"Limpopo",lat:-23.9045,lng:29.4689,re:/\blimpopo\b/},
  {name:"Gauteng",lat:-26.2041,lng:28.0473,re:/\bgauteng\b/},
  {name:"Mpumalanga",lat:-25.4753,lng:30.9694,re:/\bmpumalanga\b/},
  {name:"North West",lat:-25.8652,lng:25.6442,re:/\b(north ?west|noordwes|nw)\b/},
  {name:"Free State",lat:-29.0852,lng:26.1596,re:/\b(free ?state|vrystaat|fs)\b/},
  {name:"KwaZulu-Natal",lat:-29.6006,lng:30.3794,re:/\b(kwa ?zulu( natal)?|kzn)\b/},
  {name:"Eastern Cape",lat:-32.847,lng:27.442,re:/\b(eastern cape|oos ?kaap|ec)\b/},
  {name:"Western Cape",lat:-33.9249,lng:18.4241,re:/\b(western cape|wes ?kaap|wc)\b/},
  {name:"Northern Cape",lat:-28.7282,lng:24.7499,re:/\b(northern cape|noord ?kaap|nc)\b/}
];
const wxNorm=s=>String(s||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g," ").trim();
const wxProvince=text=>{const n=wxNorm(text);return SA_PROVINCES.find(p=>p.re.test(n))||null};
/* town candidates from what was typed: "Thohoyandou, Limpopo" -> ["thohoyandou"], "Limpopo" -> [] */
function wxPlaceCandidates(text){
  const seen=new Set(), out=[];
  String(text||"").split(/[,;\/\n]| - /).forEach(part=>{
    let n=wxNorm(part);
    SA_PROVINCES.forEach(p=>{n=wxNorm(n.replace(p.re," "))});
    n=n.replace(/\b(province|municipality|district|local|south africa|za|rsa)\b/g," ").replace(/\s+/g," ").trim();
    if(n.length>=2&&!seen.has(n)){seen.add(n);out.push(n)}
  });
  return out.slice(0,3);
}

/* Coordinates: use lat/lng from data.js. Registered farmers only have what they typed (town and/or
   province), so: try to geocode the town(s) in South Africa; if that finds nothing, or only a province
   was typed, fall back to the province's central point (flagged as approximate). Result is remembered. */
async function getFarmCoords(c){
  if(Number.isFinite(c.lat)&&Number.isFinite(c.lng))return {lat:c.lat,lng:c.lng};
  const key="agriscoreGeo_"+c.id, hit=jget(key,null);
  if(hit&&hit.q===c.location&&Number.isFinite(hit.lat))return hit;
  const prov=wxProvince(c.location);
  let out=null;
  for(const cand of wxPlaceCandidates(c.location)){
    const r=await wxCall("geo",{q:cand+",ZA",limit:1});
    const p=Array.isArray(r)?r.find(x=>!x.country||x.country==="ZA"):null;
    if(p){out={q:c.location,lat:p.lat,lng:p.lon,approx:false,label:p.name||cand};break}
  }
  if(!out&&prov)out={q:c.location,lat:prov.lat,lng:prov.lng,approx:true,label:prov.name};
  if(!out)throw new Error("NO_COORDS");
  jset(key,out);
  return out;
}

/* The free forecast is 3-hourly. Group it into local calendar days. */
function groupForecast(list,tzOffset){
  const days={};
  (list||[]).forEach(e=>{
    const date=new Date((e.dt+(tzOffset||0))*1000).toISOString().slice(0,10);
    const d=days[date]||(days[date]={date,min:Infinity,max:-Infinity,rainMm:0,pop:0,conds:{}});
    const m=e.main||{};
    d.min=Math.min(d.min,Number.isFinite(m.temp_min)?m.temp_min:m.temp);
    d.max=Math.max(d.max,Number.isFinite(m.temp_max)?m.temp_max:m.temp);
    d.rainMm+=(e.rain&&e.rain["3h"])||0;
    d.pop=Math.max(d.pop,Math.round((e.pop||0)*100));
    const w=e.weather&&e.weather[0]&&e.weather[0].description;
    if(w)d.conds[w]=(d.conds[w]||0)+1;
  });
  return Object.values(days).sort((a,b)=>a.date<b.date?-1:1).slice(0,WEATHER_CONFIG.maxDays).map(d=>({
    date:d.date,min:d.min,max:d.max,rainMm:Math.round(d.rainMm*10)/10,pop:d.pop,
    cond:Object.entries(d.conds).sort((a,b)=>b[1]-a[1]).map(x=>x[0])[0]||""
  }));
}

async function getLiveWeather(c){
  const ck="agriscoreOwm_"+c.id, hit=jget(ck,null);
  if(hit&&Date.now()-hit.t<WEATHER_CONFIG.cacheMinutes*60000&&hit.loc===c.location)return hit.data;
  const coords=await getFarmCoords(c), lat=coords.lat, lng=coords.lng;
  const [cur,fc]=await Promise.all([wxCall("weather",{lat,lon:lng}),wxCall("forecast",{lat,lon:lng})]);
  if(!cur||!cur.main||!fc||!Array.isArray(fc.list))throw new Error("BAD_RESPONSE");
  const data={current:cur,days:groupForecast(fc.list,fc.city&&fc.city.timezone),fetchedAt:Date.now(),place:{approx:!!coords.approx,label:coords.label||""}};
  jset(ck,{t:Date.now(),loc:c.location,data});
  return data;
}

/* Transparent 0-100 outlook risk from the forecast. Illustrative only; not used in the score. */
function liveWeatherRisk(days){
  if(!days.length)return null;
  const rainMm=days.reduce((s,d)=>s+(d.rainMm||0),0);
  const heatDays=days.filter(d=>d.max>=35).length;
  const frostDays=days.filter(d=>d.min<=2).length;
  const dry=rainMm<3?30:rainMm<10?15:0;
  const risk=Math.min(100,dry+Math.min(40,heatDays*10)+Math.min(20,frostDays*10));
  return {risk,rainMm:Math.round(rainMm*10)/10,heatDays,frostDays};
}

const wxDeg=n=>Number.isFinite(n)?Math.round(n)+"°C":"—";
const wxDay=s=>s?new Date(s+"T12:00:00").toLocaleDateString("en-ZA",{weekday:"short",day:"numeric",month:"short"}):"—";
const wxCap=s=>s?s.charAt(0).toUpperCase()+s.slice(1):"";

function renderLiveWeather(c,data){
  const cur=data.current||{}, m=cur.main||{}, r=liveWeatherRisk(data.days);
  const cond=wxCap(cur.weather&&cur.weather[0]&&cur.weather[0].description)||"—";
  const rainNow=(cur.rain&&(cur.rain["1h"]||cur.rain["3h"]))||0;
  const windKmh=cur.wind&&Number.isFinite(cur.wind.speed)?Math.round(cur.wind.speed*3.6):null; /* m/s -> km/h */
  const time=new Date(data.fetchedAt).toLocaleTimeString("en-ZA",{hour:"2-digit",minute:"2-digit"});
  const rows=data.days.map(d=>`<div class="factor-row"><div class="factor-row-head"><span>${esc(wxDay(d.date))}${d.cond?" · "+esc(wxCap(d.cond)):""}</span><span>${wxDeg(d.min)} – ${wxDeg(d.max)}</span></div><div class="progress"><span style="width:${d.pop}%"></span></div><p class="small muted">${tf('wx_rain_line',{pct:d.pop,mm:d.rainMm})}</p></div>`).join("");
  const approx=data.place&&data.place.approx?`<div class="note">${tf('wx_approx',{place:esc(data.place.label)})}</div>`:"";
  const risk=r?`<div class="note">${tf('wx_risk_line',{risk:r.risk,profile:c.weatherRisk,mm:r.rainMm,heat:r.heatDays,frost:r.frostDays})}</div>`:"";
  return `<section class="panel" style="margin-bottom:22px"><div class="panel-header"><h2>${t('wx_live_title')} · ${esc(c.location)}</h2><span class="small muted">${tf('wx_updated',{time})} · ${t('wx_source')}</span></div>
<div class="metrics">${metric(t('wx_temp'),wxDeg(m.temp),esc(cond))}${metric(t('wx_humidity'),Number.isFinite(m.humidity)?m.humidity+"%":"—","")}${metric(t('wx_rain_now'),rainNow+" mm","")}${windKmh!==null?metric(t('wx_wind'),windKmh+" km/h",""):""}</div>
${approx}${risk}<h3 style="margin:20px 0 4px">${t('wx_outlook')}</h3>${rows}</section>`;
}

async function initLiveWeather(c){
  const box=document.getElementById("live-weather");
  if(!box)return;
  box.innerHTML=`<section class="panel" style="margin-bottom:22px"><p class="muted">${t('wx_loading')}</p></section>`;
  try{
    const data=await getLiveWeather(c);
    if(document.getElementById("live-weather")!==box)return; /* user navigated away */
    box.innerHTML=renderLiveWeather(c,data);
  }catch(e){
    if(document.getElementById("live-weather")!==box)return;
    const msg=e.message==="NO_KEY"?t('wx_nokey'):e.message==="NO_COORDS"?t('wx_no_coords'):t('wx_error');
    box.innerHTML=`<section class="panel" style="margin-bottom:22px"><div class="note">${msg}</div></section>`;
  }
}
