// =============================================================================
// report-image — صور تقارير متجر بحجابها في تيليجرام
// قاعدة البيانات تسجّل التقرير في private.report_image_runs وتنادي هذه الدالة برقمه.
// الدالة ترسم التقرير صورة (SVG ← PNG بخط Cairo)، وتبعتها بـ sendPhoto للمحادثات المعلّمة للتقرير.
// لو فشلت، قاعدة البيانات تبعت النص بدالها بعد 4 دقايق (private.report_image_fallback).
// التوكن وأرقام المحادثات تتقرا من قاعدة البيانات نفسها (SUPABASE_DB_URL)، وما فيش أي سر في الكود.
// =============================================================================
// @ts-nocheck
import postgres from "npm:postgres@3.4.5";
import { initWasm, Resvg } from "npm:@resvg/resvg-wasm@2.6.2";
import { PDFDocument } from "npm:pdf-lib@1.17.1";

const WASM_URLS = (Deno.env.get("RESVG_WASM_URL") || "https://unpkg.com/@resvg/resvg-wasm@2.6.2/index_bg.wasm,https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@2.6.2/index_bg.wasm").split(",");
const FONT_URL = Deno.env.get("REPORT_FONT_URL") || "https://bhjabha-store.github.io/fonts/Cairo.ttf";
const LOGO_URL = Deno.env.get("REPORT_LOGO_URL") || "https://bhjabha-store.github.io/invoice-logo.png";
const TELEGRAM_API = Deno.env.get("TELEGRAM_API") || "https://api.telegram.org";

// ------------------------------------------------------------------ الرسم
const C = { dark:"#83385D", main:"#B55E89", light:"#E3BDD0", soft:"#F6E9F0", line:"#E7D3DE", text:"#3A2230", muted:"#8A6B7B", green:"#2E7D5B", red:"#B23A48", white:"#FFFFFF", bg:"#FBF6F9" };
const esc = s => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const DAYS = ["الأحد","الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];
const MONTHS = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];
const num = (n, d=2) => { const v = Math.round((Number(n)||0)*10**d)/10**d; return v.toLocaleString("en-US",{maximumFractionDigits:d}); };

function dailySvg(r){
  const W = 1080, P = 48, inner = W - 2*P;
  let y = 0; const out = [];
  const t = (x, yy, s, o={}) => out.push(`<text x="${x}" y="${yy}" font-size="${o.size||30}" font-weight="${o.w||500}" fill="${o.fill||C.text}" text-anchor="${o.anchor||"end"}" direction="${o.dir||"rtl"}">${esc(s)}</text>`);
  // الرأس
  out.push(`<defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.dark}"/><stop offset="1" stop-color="${C.main}"/></linearGradient></defs>`);
  const dt = new Date(r.date + "T12:00:00Z");
  const dateLine = `${DAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
  out.push(`<rect x="0" y="0" width="${W}" height="190" fill="url(#hg)"/>`);
  t(W-P, 78, "تقرير اليوم", {size:50, w:800, fill:C.white});
  t(W-P, 132, dateLine, {size:32, w:500, fill:"#F3DCE8"});
  if(r.logo){
    out.push(`<circle cx="${P+62}" cy="95" r="66" fill="${C.white}"/>`);
    out.push(`<image href="${r.logo}" x="${P}" y="33" width="124" height="124"/>`);
  }
  const lx = r.logo ? P+148 : P;
  t(lx, 84, "متجر بحجابها", {size:34, w:700, fill:C.white, anchor:"start"});
  t(lx, 132, r.time || "23:59", {size:28, w:500, fill:"#F3DCE8", anchor:"start", dir:"ltr"});
  y = 190 + 36;

  // بطاقة الصافي
  const netPos = (Number(r.net)||0) >= 0;
  out.push(`<rect x="${P}" y="${y}" width="${inner}" height="150" rx="26" fill="${C.white}" stroke="${C.line}" stroke-width="2"/>`);
  t(W-P-36, y+62, "الصافي", {size:34, w:700, fill:C.muted});
  t(W-P-36, y+112, "ربح + توصيل − مصروفات", {size:24, fill:C.muted});
  t(P+36, y+100, num(r.net), {size:72, w:800, fill: netPos?C.green:C.red, anchor:"start", dir:"ltr"});
  t(P+36+ (num(r.net).length*40) + 18, y+100, "د.ل", {size:32, w:700, fill:C.muted, anchor:"start"});
  y += 150 + 34;

  const table = (title, rows) => {
    const rh = 66, hh = 70, h = hh + rows.length*rh;
    const cid = "c"+y;
    out.push(`<clipPath id="${cid}"><rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22"/></clipPath>`);
    out.push(`<rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22" fill="${C.white}"/><g clip-path="url(#${cid})">`);
    out.push(`<rect x="${P}" y="${y}" width="${inner}" height="${hh}" fill="${C.main}"/>`);
    t(W-P-30, y+46, title, {size:32, w:700, fill:C.white});
    rows.forEach((row, i) => {
      const ry = y + hh + i*rh;
      if(i%2===1) out.push(`<rect x="${P+2}" y="${ry}" width="${inner-4}" height="${rh}" fill="${C.soft}"/>`);
      if(i===rows.length-1) {} else out.push(`<line x1="${P+20}" x2="${W-P-20}" y1="${ry+rh}" y2="${ry+rh}" stroke="${C.line}" stroke-width="1"/>`);
      t(W-P-30, ry+44, row[0], {size:30, w:row[3]?700:500});
      if(row[2]) t(P+30, ry+44, row[2], {size:24, fill:C.muted, anchor:"start"});
      const vx = P + 30 + (row[2] ? 150 : 0);
      t(row[2] ? P+330 : P+30, ry+45, row[1], {size:32, w:700, fill: row[4]||C.dark, anchor: row[2] ? "end":"start", dir:"ltr"});
    });
    out.push(`</g><rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22" fill="none" stroke="${C.line}" stroke-width="2"/>`);
    y += h + 30;
  };

  table("أرقام اليوم (د.ل)", [
    ["مبيعات اليوم المسوّاة", num(r.sold), `عدد القطع ${num(r.soldQty)}`],
    ["الطلبيات المسوّاة اليوم", num(r.soldOrders)],
    ["أرباح المبيعات", num(r.profit)],
    ["التوصيل", num(r.delivery)],
    ["المصروفات (مع عمولة البطاقة)", num(r.expenses), null, false, C.red],
    ["الصافي", num(r.net), null, true, netPos?C.green:C.red],
  ]);
  table("الطلبيات", [
    ["فواتير مبدئية جديدة اليوم", num(r.newToday)],
    ["طلبات المتجر اليوم", num(r.storeToday), `بانتظار التأكيد ${num(r.storeOpen)}`],
    ["مبدئية", num(r.pending)],
    ["قيد التسليم", num(r.inDelivery)],
    ["مسلّمة بانتظار التسوية", num(r.delivered)],
    ["مرتجعات اليوم", num(r.returnsToday), `قيمتها ${num(r.returnsValue)} د.ل`],
    ["ملغاة اليوم", num(r.cancelledToday)],
    ["نواقص (0 أو 1)", num(r.shortages), null, false, C.red],
  ]);
  const monthIdx = Number(String(r.date).slice(5,7)) - 1, monthDays = Math.max(1, Number(r.monthDays)||1);
  const monthProfit = Number(r.monthProfit)||0, dayAvg = monthProfit / monthDays;
  table("أرباح المبيعات للشهر (د.ل)", [
    [`${MONTHS[monthIdx]} لتوا`, num(monthProfit), null, true],
    [`${MONTHS[(monthIdx+11)%12]} كامل`, num(r.lastMonthProfit)],
    ["معدل الربح اليومي في الشهر", num(dayAvg)],
    (() => { const diff = (+r.profit||0) - dayAvg; const up = diff >= 0;
             return ["ربح اليوم مقارنة بالمعدل", num(Math.abs(diff)), up ? "فوق المعدل" : "تحت المعدل", true, up?C.green:C.red]; })(),
  ]);
  if(Array.isArray(r.couriers)){
    const cs = r.couriers.slice(0, 8);
    const tot = cs.reduce((a,c)=>a+(+c.amount||0),0), cnt = cs.reduce((a,c)=>a+(+c.count||0),0);
    table("كاش عند المندوبين ما تسوّاش (د.ل)", cs.length ? [
      ...cs.map(c=>[String(c.name||"-").slice(0,28), num(c.amount), `عدد الطلبيات ${num(c.count)}`]),
      ["المجموع", num(tot), `عدد الطلبيات ${num(cnt)}`, true],
    ] : [["ما فيش طلبيات مسلّمة بانتظار التسوية", "0"]]);
  }
  table("الأرصدة بالدينار (د.ل)", [
    ["كاش", num(r.cash)], ["بطاقة", num(r.card)], ["حوالات", num(r.transfers)],
    ["المجموع", num((+r.cash||0)+(+r.card||0)+(+r.transfers||0)), null, true],
  ]);
  if(r.usd && typeof r.usd === "object"){
    const u = r.usd;
    table("خزينة الدولار ($)", [
      ["كاش دولار", num(u.cash)], ["بطاقة دولار", num(u.card)], ["حساب ميتا الإعلاني", num(u.meta)],
      ["المجموع", num((+u.cash||0)+(+u.card||0)+(+u.meta||0)), null, true],
      ["متوسط سعر الشراء", u.avgRate ? num(u.avgRate, 3) : "—", u.avgRate ? "د.ل للدولار" : "ما فيش شراء بعد"],
    ]);
  }
  if(r.note){ t(W-P, y+14, r.note, {size:24, fill:C.muted}); y += 40; }
  const H = y + 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Cairo"><rect width="${W}" height="${H}" fill="${C.bg}"/>${out.join("")}</svg>`;
}

const SIZE_WORDS = {"1.10":"متر وعشرة","1.1":"متر وعشرة","1.30":"متر وثلاثين","1.3":"متر وثلاثين","1.50":"متر وخمسين","1.5":"متر وخمسين"};
// «حجم 1.10متر توقيعة» ← «متر وعشرة توقيعة» (المقاسات بالكلام، وبدون أرقام وسط العربي)
const catLabel = n => String(n||"").replace(/حجم\s*/g,"").replace(/(\d+(?:\.\d+)?)\s*متر/g,(m,x)=>SIZE_WORDS[x]||m).replace(/\s+/g," ").trim();
const niceMax = v => { if(v<=0) return 1; const p = 10**Math.floor(Math.log10(v)); const f = v/p; return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p; };

function monthSvg(r){
  const W = 1080, P = 48, inner = W - 2*P; let y = 0; const out = [];
  const t = (x, yy, s, o={}) => out.push(`<text x="${x}" y="${yy}" font-size="${o.size||30}" font-weight="${o.w||500}" fill="${o.fill||C.text}" text-anchor="${o.anchor||"end"}" direction="${o.dir||"rtl"}">${esc(s)}</text>`);
  const [yy0, mm0] = r.month.split("-").map(Number);
  const mName = `${MONTHS[mm0-1]} ${yy0}`;
  out.push(`<defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.dark}"/><stop offset="1" stop-color="${C.main}"/></linearGradient></defs>`);
  out.push(`<rect x="0" y="0" width="${W}" height="190" fill="url(#hg)"/>`);
  t(W-P, 82, "تقرير الشهر", {size:50, w:800, fill:C.white});
  t(W-P, 136, mName + " (متثبّت)", {size:32, fill:"#F3DCE8"});
  if(r.logo){ out.push(`<circle cx="${P+62}" cy="95" r="66" fill="${C.white}"/><image href="${r.logo}" x="${P}" y="33" width="124" height="124"/>`); }
  const lx = r.logo ? P+148 : P;
  t(lx, 108, "متجر بحجابها", {size:34, w:700, fill:C.white, anchor:"start"});
  y = 190 + 34;

  const card = (h, title) => {
    out.push(`<rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="24" fill="${C.white}" stroke="${C.line}" stroke-width="2"/>`);
    if(title) t(W-P-32, y+54, title, {size:32, w:800, fill:C.dark});
  };

  // بطاقات الأرقام
  const net = r.net !== undefined && r.net !== null ? +r.net : (+r.profit||0) + (+r.delivery||0) - (+r.expenses||0);
  const tiles = [
    ["ربح المبيعات", num(r.profit), C.dark], ["المبيعات", num(r.sales), C.text],
    ["التوصيل", num(r.delivery), C.text], ["المصروفات", num(r.expenses), C.red],
    ["الصافي", num(net), net>=0?C.green:C.red], ["القطع المباعة", num(r.qty), C.text],
  ];
  const tw = (inner - 20)/2, th = 128;
  tiles.forEach((tl, i) => {
    const col = i%2, row = Math.floor(i/2);
    const x = W - P - (col+1)*tw - col*20, yy = y + row*(th+18);
    out.push(`<rect x="${x}" y="${yy}" width="${tw}" height="${th}" rx="22" fill="${i===0?C.soft:C.white}" stroke="${C.line}" stroke-width="2"/>`);
    t(x+tw-26, yy+46, tl[0], {size:26, w:600, fill:C.muted});
    t(x+tw-26, yy+102, tl[1], {size:44, w:800, fill:tl[2], dir:"ltr"});
  });
  y += 3*(th+18) + 4;
  t(W-P, y+20, r.orders !== undefined ? `بالدينار. الطلبيات المسوّاة ${num(r.orders)}` : "بالدينار", {size:24, fill:C.muted});
  y += 50;

  // 1) ربح المبيعات كل يوم
  if(Array.isArray(r.days) && r.days.length){
    const h = 460; card(h, "ربح المبيعات كل يوم");
    const days = r.days; const n = Number(r.daysInMonth) || new Date(Date.UTC(yy0, mm0, 0)).getUTCDate();
    const mx = niceMax(Math.max(1, ...days.map(d=>d.profit)));
    const cx0 = P+90, cx1 = W-P-30, cy0 = y+100, cy1 = y+h-100;
    for(let g=0; g<=4; g++){ const gy = cy1 - (cy1-cy0)*g/4; out.push(`<line x1="${cx0}" x2="${cx1}" y1="${gy}" y2="${gy}" stroke="${C.line}" stroke-width="1"/>`); t(cx0-12, gy+8, num(mx*g/4,0), {size:20, fill:C.muted, dir:"ltr"}); }
    const bw = (cx1-cx0)/n;
    let best = days.reduce((a,b)=> (b.profit>(a?.profit||0)?b:a), null);
    for(let d=1; d<=n; d++){
      const v = (days.find(x=>x.day===d)||{}).profit||0;
      const bh = (cy1-cy0)*v/mx, bx = cx0 + (d-1)*bw + bw*0.15;
      if(v>0) out.push(`<rect x="${bx}" y="${cy1-bh}" width="${bw*0.7}" height="${bh}" rx="4" fill="${best&&best.day===d?C.dark:C.main}"/>`);
      if(d===1 || d%5===0) t(cx0+(d-0.5)*bw, cy1+32, String(d), {size:20, fill:C.muted, anchor:"middle", dir:"ltr"});
    }
    if(best && best.profit>0){ const bx = cx0+(best.day-0.5)*bw; t(bx, cy1-(cy1-cy0)*best.profit/mx-12, num(best.profit,0), {size:22, w:700, fill:C.dark, anchor:"middle", dir:"ltr"}); }
    t(W-P-32, y+h-18, best && best.profit>0 ? `أحسن يوم: ${best.day} ${MONTHS[mm0-1]}` : "", {size:22, fill:C.muted});
    y += h + 30;
  }

  // 2) ربح المبيعات حسب الصنف
  if(Array.isArray(r.byCategory) && r.byCategory.some(c=>c.profit>0)){
    let cats = (r.byCategory||[]).filter(c=>c.profit>0).sort((a,b)=>b.profit-a.profit);
    if(cats.length > 7){ const rest = cats.slice(6); cats = cats.slice(0,6).concat([{name:"باقي الأصناف", profit: rest.reduce((a,c)=>a+c.profit,0), qty: rest.reduce((a,c)=>a+c.qty,0)}]); }
    const rh = 62, h = 100 + cats.length*rh + 20; card(h, "ربح المبيعات حسب الصنف");
    const mx = Math.max(1, ...cats.map(c=>c.profit));
    const labelW = 330, bx1 = W-P-32-labelW-16, bx0 = P+130;
    cats.forEach((c, i) => {
      const ry = y + 100 + i*rh;
      t(W-P-32, ry+36, catLabel(c.name), {size:26, w:600});
      const bl = (bx1-bx0)*c.profit/mx;
      out.push(`<rect x="${bx1-bl}" y="${ry+10}" width="${bl}" height="36" rx="8" fill="${i===0?C.dark:C.main}" opacity="${1 - i*0.08}"/>`);
      t(bx1-bl-12, ry+38, num(c.profit,0), {size:24, w:700, fill:C.dark, dir:"ltr"});
    });
    y += h + 30;
  }

  // 3) مقارنة بالشهر اللي فات
  if(r.prev && typeof r.prev === "object"){
    const prevName = MONTHS[(mm0+10)%12];
    const h = 470; card(h, `مقارنة بشهر ${prevName}`);
    const groups = [["ربح المبيعات","profit"],["المبيعات","sales"],["التوصيل","delivery"],["المصروفات","expenses"]];
    // الترتيب من اليمين لليسار
    const gw = (inner-60)/groups.length, cy1 = y+h-110, cy0 = y+120;
    const mx = niceMax(Math.max(1, ...groups.flatMap(g=>[+r[g[1]]||0, +r.prev[g[1]]||0])));
    out.push(`<line x1="${P+30}" x2="${W-P-30}" y1="${cy1}" y2="${cy1}" stroke="${C.line}" stroke-width="2"/>`);
    groups.forEach((g, i) => {
      const gx1 = W-P-30 - i*gw, mid = gx1 - gw/2;
      const cur = +r[g[1]]||0, pv = +r.prev[g[1]]||0;
      const bw = 54;
      [[cur, g[1]==="expenses"?C.red:C.dark, mid+6], [pv, C.light, mid-6-bw]].forEach(([v, col, x]) => {
        const bh = (cy1-cy0)*v/mx;
        out.push(`<rect x="${x}" y="${cy1-bh}" width="${bw}" height="${Math.max(bh,2)}" rx="6" fill="${col}"/>`);
        t(x+bw/2, cy1-bh-10, num(v,0), {size:20, w:700, fill:C.text, anchor:"middle", dir:"ltr"});
      });
      t(mid, cy1+36, g[0], {size:24, w:600, anchor:"middle"});
      const ch = pv ? (cur-pv)/pv*100 : null;
      const good = g[1]==="expenses" ? (ch!==null && ch<=0) : (ch!==null && ch>=0);
      if(ch!==null) t(mid, cy1+70, (ch>=0?"+":"−")+num(Math.abs(ch),0)+"%", {size:24, w:800, fill: good?C.green:C.red, anchor:"middle", dir:"ltr"});
    });
    // مفتاح الألوان
    out.push(`<rect x="${P+300}" y="${y+34}" width="26" height="26" rx="6" fill="${C.dark}"/>`); t(P+290, y+56, MONTHS[mm0-1], {size:24});
    out.push(`<rect x="${P+150}" y="${y+34}" width="26" height="26" rx="6" fill="${C.light}"/>`); t(P+140, y+56, prevName, {size:24});
    y += h + 30;
  }

  // 4) ربح المبيعات آخر الشهور
  if(Array.isArray(r.history) && r.history.length > 1){
    const hs = r.history.slice(-6);
    const h = 430; card(h, "ربح المبيعات آخر الشهور");
    const mx = niceMax(Math.max(1, ...hs.map(x=>x.profit)));
    const cy0 = y+110, cy1 = y+h-70, cw = (inner-60)/hs.length;
    out.push(`<line x1="${P+30}" x2="${W-P-30}" y1="${cy1}" y2="${cy1}" stroke="${C.line}" stroke-width="2"/>`);
    hs.forEach((m, i) => {
      const mid = P+30 + (i+0.5)*cw; // من اليسار (الأقدم) لليمين (الأحدث)
      const bh = (cy1-cy0)*m.profit/mx, bw = Math.min(90, cw*0.55);
      const isCur = m.month === r.month;
      out.push(`<rect x="${mid-bw/2}" y="${cy1-bh}" width="${bw}" height="${bh}" rx="8" fill="${isCur?C.dark:C.light}"/>`);
      t(mid, cy1-bh-12, num(m.profit,0), {size:22, w:700, fill:isCur?C.dark:C.muted, anchor:"middle", dir:"ltr"});
      t(mid, cy1+34, MONTHS[Number(m.month.slice(5,7))-1], {size:24, w:isCur?800:500, fill:isCur?C.dark:C.text, anchor:"middle"});
    });
    y += h + 30;
  }
  // خزينة الدولار للشهر
  if(r.usd && typeof r.usd === "object"){
    const u = r.usd, fx = +u.fx||0;
    const rows = [
      ["اشتريت دولار", num(u.boughtUsd), `بـ ${num(u.boughtLyd)} د.ل`],
      ["صرفت دولار", num(u.spentUsd), `تكلفتها ${num(u.spentLyd)} د.ل`],
      ["بعت دولار", num(u.soldUsd), `بـ ${num(u.soldLyd)} د.ل`],
      ["رصيد الدولار آخر الشهر", num(u.endBalance), null, true],
      ["متوسط سعر الشراء", u.avgRate ? num(u.avgRate,3) : "—", u.avgRate ? "د.ل للدولار" : "ما فيش شراء"],
      ["فرق العملة", num(Math.abs(fx)), fx>=0 ? "ربح د.ل" : "خسارة د.ل", true, fx>=0?C.green:C.red],
    ];
    const rh = 66, hh = 70, h = hh + rows.length*rh, cid = "cu"+y;
    out.push(`<clipPath id="${cid}"><rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22"/></clipPath><rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22" fill="${C.white}"/><g clip-path="url(#${cid})">`);
    out.push(`<rect x="${P}" y="${y}" width="${inner}" height="${hh}" fill="${C.main}"/>`);
    t(W-P-30, y+46, "خزينة الدولار في الشهر ($)", {size:32, w:700, fill:C.white});
    rows.forEach((row, i) => {
      const ry = y + hh + i*rh;
      if(i%2===1) out.push(`<rect x="${P}" y="${ry}" width="${inner}" height="${rh}" fill="${C.soft}"/>`);
      t(W-P-30, ry+44, row[0], {size:30, w:row[3]?700:500});
      if(row[2]) t(P+30, ry+44, row[2], {size:24, fill:C.muted, anchor:"start"});
      t(row[2] ? P+390 : P+30, ry+45, row[1], {size:32, w:700, fill: row[4]||C.dark, anchor: row[2] ? "end":"start", dir:"ltr"});
    });
    out.push(`</g><rect x="${P}" y="${y}" width="${inner}" height="${h}" rx="22" fill="none" stroke="${C.line}" stroke-width="2"/>`);
    y += h + 30;
  }
  if(r.note){ t(W-P, y+10, r.note, {size:24, fill:C.muted}); y += 36; }
  const H = y + 24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Cairo"><rect width="${W}" height="${H}" fill="${C.bg}"/>${out.join("")}</svg>`;
}

// ---------------------------------------------------------- تقرير السنة (4 صفحات، تتبعت PDF)
// 1) الخلاصة: ربحان ولا خسران، البطاقات، كل شهر بأرقامه، رسم الربح والصافي، ومقارنة بالسنة اللي فاتت
// 2) المبيعات: الأصناف، الطلبيات وحالاتها، المندوبين، طرابلس وبرا، رسم المبيعات والطلبيات
// 3) الفلوس: المصروفات حسب النوع، المسحوبات والمسدد، التوصيل كل شهر، خزينة الدولار، الأرصدة آخر السنة
// 4) البضاعة والزبونات: أكثر الألوان والمقاسات بيعاً، قيمة البضاعة، الألوان الراكدة، متوسط الفاتورة والمرجوع، الزبونات اللي رجعوا
function yearCanvas(r, page, pages, subtitle){
  const W = 1080, P = 48, inner = W - 2*P; const out = []; const S = { y: 0 };
  const t = (x, yy, s, o={}) => out.push(`<text x="${x}" y="${yy}" font-size="${o.size||30}" font-weight="${o.w||500}" fill="${o.fill||C.text}" text-anchor="${o.anchor||"end"}" direction="${o.dir||"rtl"}"${o.op?` opacity="${o.op}"`:""}>${esc(s)}</text>`);
  out.push(`<defs><linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.dark}"/><stop offset="1" stop-color="${C.main}"/></linearGradient></defs>`);
  out.push(`<rect x="0" y="0" width="${W}" height="190" fill="url(#hg)"/>`);
  t(W-P, 82, `تقرير سنة ${r.year}`, {size:50, w:800, fill:C.white});
  t(W-P, 136, subtitle, {size:32, fill:"#F3DCE8"});
  if(r.logo){ out.push(`<circle cx="${P+62}" cy="95" r="66" fill="${C.white}"/><image href="${r.logo}" x="${P}" y="33" width="124" height="124"/>`); }
  const lx = r.logo ? P+148 : P;
  t(lx, 92, "متجر بحجابها", {size:34, w:700, fill:C.white, anchor:"start"});
  t(lx, 136, `صفحة ${page} من ${pages}`, {size:26, fill:"#F3DCE8", anchor:"start"});
  S.y = 190 + 34;
  const card = (h, title, sub) => {
    out.push(`<rect x="${P}" y="${S.y}" width="${inner}" height="${h}" rx="24" fill="${C.white}" stroke="${C.line}" stroke-width="2"/>`);
    if(title) t(W-P-32, S.y+54, title, {size:32, w:800, fill:C.dark});
    if(sub) t(P+32, S.y+52, sub, {size:22, fill:C.muted, anchor:"start"});
  };
  // جدول: cols = [{h, x, anchor, fmt(row), fill(row)}], آخر صف ممكن يكون مجموع
  const grid = (title, cols, rows, o={}) => {
    const rh = o.rh || 58, hh = title ? 70 : 0, ch = 50, h = hh + ch + rows.length*rh, cid = "g"+S.y;
    out.push(`<clipPath id="${cid}"><rect x="${P}" y="${S.y}" width="${inner}" height="${h}" rx="22"/></clipPath><rect x="${P}" y="${S.y}" width="${inner}" height="${h}" rx="22" fill="${C.white}"/><g clip-path="url(#${cid})">`);
    if(title){ out.push(`<rect x="${P}" y="${S.y}" width="${inner}" height="${hh}" fill="${C.main}"/>`); t(W-P-30, S.y+46, title, {size:32, w:700, fill:C.white}); }
    out.push(`<rect x="${P}" y="${S.y+hh}" width="${inner}" height="${ch}" fill="${C.soft}"/>`);
    cols.forEach(c => t(c.x, S.y+hh+34, c.h, {size:22, w:700, fill:C.muted, anchor:c.anchor||"middle"}));
    rows.forEach((row, i) => {
      const ry = S.y + hh + ch + i*rh, total = row._total;
      if(total) out.push(`<rect x="${P}" y="${ry}" width="${inner}" height="${rh}" fill="${C.light}"/>`);
      else if(i%2===1) out.push(`<rect x="${P}" y="${ry}" width="${inner}" height="${rh}" fill="${C.bg}"/>`);
      cols.forEach((c, j) => t(c.x, ry+rh/2+10, c.fmt(row), {size: o.size||26, w: total ? 800 : (j===0 ? 600 : 700), fill: c.fill ? c.fill(row) : (j===0 ? C.text : C.dark), anchor: c.anchor||"middle", dir: j===0 ? "rtl" : "ltr"}));
    });
    out.push(`</g><rect x="${P}" y="${S.y}" width="${inner}" height="${h}" rx="22" fill="none" stroke="${C.line}" stroke-width="2"/>`);
    S.y += h + 30;
  };
  // أعمدة لكل شهر: series = [{key, color, label}], يناير على اليسار
  const monthBars = (title, months, series, o={}) => {
    const h = o.h || 480; card(h, title);
    const mi = m => Number(String(m.month).slice(5,7)) - 1;
    const vals = series.map(s => Array.from({length:12}, (_, i) => { const m = months.find(x=>mi(x)===i); return m ? (+m[s.key]||0) : 0; }));
    const all = vals.flat();
    const hi = Math.max(0, ...all), lo = Math.min(0, ...all);
    const mx = niceMax(Math.max(1, hi, -lo));
    const negRoom = lo < 0 ? 0.28 : 0;
    const cx0 = P+30, cx1 = W-P-30, top = S.y+(series.length>1?130:110), bot = S.y+h-(o.note?100:80);
    const zero = bot - (bot-top)*negRoom, scale = (zero-top)/mx;
    out.push(`<line x1="${cx0}" x2="${cx1}" y1="${zero}" y2="${zero}" stroke="${C.line}" stroke-width="2"/>`);
    const cw = (cx1-cx0)/12, gap = cw*0.18, bw = (cw - gap*2)/series.length;
    for(let i=0;i<12;i++){
      const any = series.some((s, k) => vals[k][i] !== 0);
      series.forEach((s, k) => {
        const v = vals[k][i]; if(!v) return;
        const x = cx0 + i*cw + gap + k*bw, bh = Math.abs(v)*scale;
        const col = typeof s.color === "function" ? s.color(v) : s.color;
        out.push(`<rect x="${x+1}" y="${v>=0?zero-bh:zero}" width="${bw-2}" height="${Math.max(bh,2)}" rx="4" fill="${col}"/>`);
        if(series.length === 1 || o.labels) t(x+bw/2, v>=0 ? zero-bh-8 : zero+bh+22, num(v,0), {size: series.length>1?15:18, w:700, fill:C.muted, anchor:"middle", dir:"ltr"});
      });
      t(cx0+(i+0.5)*cw, bot+34, MONTHS[i], {size:17, fill: any?C.text:C.light, anchor:"middle"});
    }
    if(series.length > 1){
      let kx = P+32;
      series.slice().reverse().forEach(s => {
        const col = typeof s.color === "function" ? s.color(1) : s.color;
        out.push(`<rect x="${kx}" y="${S.y+80}" width="24" height="24" rx="6" fill="${col}"/>`);
        t(kx+32, S.y+100, s.label, {size:22, anchor:"start"}); kx += 40 + s.label.length*14;
      });
    }
    if(o.note) t(W-P-32, S.y+h-18, o.note, {size:20, fill:C.muted});
    S.y += h + 30;
  };
  // أشرطة أفقية: items = [{label, value, sub}]
  const hbars = (title, items, o={}) => {
    const rh = 60, h = 100 + items.length*rh + 16; card(h, title, o.sub);
    const mx = Math.max(1, ...items.map(c=>Math.abs(c.value)));
    const labelW = o.labelW || 320, bx1 = W-P-32-labelW-16, bx0 = P + (o.subW || 200);
    items.forEach((c, i) => {
      const ry = S.y + 100 + i*rh;
      t(W-P-32, ry+36, c.label, {size:25, w:600});
      const bl = Math.max(4, (bx1-bx0)*Math.abs(c.value)/mx);
      out.push(`<rect x="${bx1-bl}" y="${ry+10}" width="${bl}" height="34" rx="8" fill="${o.color||(i===0?C.dark:C.main)}" opacity="${Math.max(0.45, 1 - i*0.07)}"/>`);
      t(bx1-bl-12, ry+37, num(c.value,0), {size:23, w:700, fill:o.vfill||C.dark, dir:"ltr"});
      if(c.sub) t(P+24, ry+37, c.sub, {size:21, fill:C.muted, anchor:"start"});
    });
    S.y += h + 30;
  };
  const tiles = (list, cols=2) => {
    const tw = (inner - 20*(cols-1))/cols, th = 124;
    list.forEach((tl, i) => {
      const col = i%cols, row = Math.floor(i/cols);
      const x = W - P - (col+1)*tw - col*20, yy = S.y + row*(th+18);
      out.push(`<rect x="${x}" y="${yy}" width="${tw}" height="${th}" rx="22" fill="${tl[3]?C.soft:C.white}" stroke="${C.line}" stroke-width="2"/>`);
      t(x+tw-24, yy+44, tl[0], {size:25, w:600, fill:C.muted});
      t(x+tw-24, yy+100, tl[1], {size: cols>2?36:44, w:800, fill:tl[2]||C.text, dir:"ltr"});
    });
    S.y += Math.ceil(list.length/cols)*(th+18) + 12;
  };
  const note = (s) => { t(W-P, S.y+4, s, {size:22, fill:C.muted}); S.y += 40; };
  const finish = () => { const H = S.y + 20; return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Cairo"><rect width="${W}" height="${H}" fill="${C.bg}"/>${out.join("")}</svg>`; };
  return { W, P, inner, S, t, out, card, grid, monthBars, hbars, tiles, note, finish };
}

function yearSvgs(r){
  const Y = Number(r.year) || new Date().getUTCFullYear(); r = Object.assign({}, r, {year: Y});
  const months = (Array.isArray(r.months) ? r.months : []).map(m => Object.assign({}, m, {
    net: m.net !== undefined && m.net !== null ? +m.net : (+m.profit||0)+(+m.delivery||0)-(+m.expenses||0)+(+m.fx||0) }));
  const mi = m => Number(String(m.month).slice(5,7)) - 1;
  const active = months.filter(m => (+m.sales||0) || (+m.profit||0) || (+m.expenses||0) || (+m.delivery||0) || (+m.withdrawn||0));
  const sum = k => months.reduce((a,m)=>a+(+m[k]||0), 0);
  const T = Object.assign({sales:sum("sales"), profit:sum("profit"), qty:sum("qty"), delivery:sum("delivery"), expenses:sum("expenses"),
    cardFees:sum("cardFees"), fx:sum("fx"), net:sum("net"), withdrawn:sum("withdrawn"), repaid:sum("repaid"), orders:sum("orders")}, r.totals || {});
  const span = !active.length ? "" : active.length === 12 ? "السنة كاملة" : `من ${MONTHS[mi(active[0])]} لين ${MONTHS[mi(active[active.length-1])]}`;
  const PAGES = 4, imgs = [];
  const netC = v => (+v||0) >= 0 ? C.green : C.red;

  // ============ 1) الخلاصة
  {
    const K = yearCanvas(r, 1, PAGES, `الخلاصة · ${span}`);
    const { W, P, inner, S, t, out } = K;
    const win = (+T.net||0) >= 0;
    // بطاقة الحكم
    const h = 230;
    out.push(`<rect x="${P}" y="${S.y}" width="${inner}" height="${h}" rx="28" fill="${win?"#E6F4EC":"#F8E3E6"}" stroke="${win?C.green:C.red}" stroke-width="3"/>`);
    t(W-P-36, S.y+70, win ? `سنة ${Y} ربحانة` : `سنة ${Y} خسرانة`, {size:44, w:800, fill: win?C.green:C.red});
    t(W-P-36, S.y+120, "الصافي بعد كل شي (ربح + توصيل − مصروفات)", {size:24, fill:C.muted});
    const netTxt = num(Math.abs(T.net));
    t(W-P-36, S.y+190, netTxt, {size:64, w:800, fill: win?C.green:C.red, dir:"ltr"});
    t(W-P-36 - netTxt.length*35 - 16, S.y+190, "د.ل", {size:34, w:700, fill:C.muted});
    const avgNet = active.length ? (+T.net||0)/active.length : 0;
    const losing = active.filter(m=>m.net<0).length;
    t(P+36, S.y+92, `معدل الصافي في الشهر`, {size:22, fill:C.muted, anchor:"start"});
    t(P+36, S.y+136, num(avgNet,0), {size:38, w:800, fill:netC(avgNet), anchor:"start", dir:"ltr"});
    t(P+36, S.y+188, losing ? `${losing} شهور الصافي فيها بالسالب` : "ولا شهر خسران", {size:22, w:600, fill: losing?C.red:C.green, anchor:"start"});
    S.y += h + 30;

    K.tiles([
      ["ربح المبيعات", num(T.profit), C.dark, true], ["المبيعات", num(T.sales), C.text],
      ["التوصيل", num(T.delivery), C.text], ["المصروفات", num(T.expenses), C.red],
      ["الصافي", num(T.net), netC(T.net), true], ["القطع المباعة", num(T.qty), C.text],
      ["المسحوبات", num(T.withdrawn), C.red], ["المسدد", num(T.repaid), C.text],
    ]);
    K.note(`بالدينار${(+T.cardFees||0) ? `، والمصروفات فيها عمولة البطاقة ${num(T.cardFees)}` : ""}${(+T.fx||0) ? `، والصافي فيه فرق العملة ${num(T.fx)}` : ""}، والمسحوبات والمسدد برا الصافي`);

    if(active.length){
      const best = active.reduce((a,b)=> (+b.profit > +a.profit ? b : a));
      const worst = active.reduce((a,b)=> (+b.net < +a.net ? b : a));
      K.tiles([
        ["أحسن شهر ربح", `${MONTHS[mi(best)]}`, C.dark], ["معدل ربح الشهر", num((+T.profit||0)/active.length,0), C.text],
        ["أضعف شهر صافي", `${MONTHS[mi(worst)]}`, netC(worst.net)],
      ], 3);
    }
    K.monthBars("ربح المبيعات والصافي كل شهر", months, [
      {key:"profit", color:C.main, label:"ربح المبيعات"}, {key:"net", color: v => v>=0 ? C.green : C.red, label:"الصافي"}], {note:"الأرقام بالتفصيل في الجدول تحت"});

    const cx = [W-P-28, P+760, P+615, P+470, P+320, P+150];
    K.grid("كل شهر بأرقامه (د.ل)", [
      {h:"الشهر", x:cx[0], anchor:"end", fmt:m=>m._total?"المجموع":MONTHS[mi(m)]},
      {h:"المبيعات", x:cx[1], fmt:m=>num(m.sales,0), fill:()=>C.text},
      {h:"الربح", x:cx[2], fmt:m=>num(m.profit,0)},
      {h:"التوصيل", x:cx[3], fmt:m=>num(m.delivery,0), fill:()=>C.text},
      {h:"المصروفات", x:cx[4], fmt:m=>num(m.expenses,0), fill:()=>C.red},
      {h:"الصافي", x:cx[5], fmt:m=>num(m.net,0), fill:m=>netC(m.net)},
    ], [...active, Object.assign({_total:true}, T)], {size:25});

    const pv = r.prev && typeof r.prev === "object" && ((+r.prev.sales||0) || (+r.prev.profit||0)) ? r.prev : null;
    if(pv){
      const pnet = pv.net !== undefined ? +pv.net : (+pv.profit||0)+(+pv.delivery||0)-(+pv.expenses||0);
      const row = (name, a, b, lowGood) => { const ch = b ? (a-b)/Math.abs(b)*100 : null; return {name, a, b, ch, good: ch===null ? null : (lowGood ? ch<=0 : ch>=0)}; };
      K.grid(`مقارنة بسنة ${Y-1}`, [
        {h:"", x:W-P-28, anchor:"end", fmt:x=>x.name},
        {h:String(Y), x:P+560, fmt:x=>num(x.a,0)},
        {h:String(Y-1), x:P+360, fmt:x=>num(x.b,0), fill:()=>C.muted},
        {h:"الفرق", x:P+150, fmt:x=>x.ch===null?"—":(x.ch>=0?"+":"−")+num(Math.abs(x.ch),0)+"%", fill:x=>x.good===null?C.muted:x.good?C.green:C.red},
      ], [row("ربح المبيعات", +T.profit, +pv.profit), row("المبيعات", +T.sales, +pv.sales), row("التوصيل", +T.delivery, +pv.delivery),
          row("المصروفات", +T.expenses, +pv.expenses, true), row("الصافي", +T.net, pnet)]);
    } else K.note(active.length && mi(active[0]) > 0
        ? `المنظومة بدت تسجّل من ${MONTHS[mi(active[0])]} ${Y}، وما فيش أرقام ${Y-1} باش نقارنوا بيها`
        : `ما فيش أرقام سنة ${Y-1} في المنظومة باش نقارنوا بيها`);
    if(r.note) K.note(r.note);
    imgs.push(K.finish());
  }

  // ============ 2) المبيعات والطلبيات
  {
    const K = yearCanvas(r, 2, PAGES, "المبيعات والأصناف والطلبيات");
    const { W, P, S, t } = K;
    const cats = (Array.isArray(r.byCategory) ? r.byCategory : []).filter(c => (+c.qty||0) || (+c.profit||0)).sort((a,b)=>b.profit-a.profit);
    if(cats.length){
      let list = cats; if(list.length > 11){ const rest = list.slice(10); list = list.slice(0,10).concat([{name:"باقي الأصناف", qty:rest.reduce((a,c)=>a+(+c.qty||0),0), sales:rest.reduce((a,c)=>a+(+c.sales||0),0), profit:rest.reduce((a,c)=>a+(+c.profit||0),0)}]); }
      K.hbars("ربح المبيعات حسب الصنف", list.map(c => ({label: catLabel(c.name), value:+c.profit})), {sub:"د.ل"});
      K.grid("الأصناف بالتفصيل", [
        {h:"الصنف", x:W-P-28, anchor:"end", fmt:c=>c._total?"المجموع":catLabel(c.name)},
        {h:"القطع", x:P+610, fmt:c=>num(c.qty,0), fill:()=>C.text},
        {h:"المبيعات", x:P+480, fmt:c=>num(c.sales,0), fill:()=>C.text},
        {h:"الربح", x:P+345, fmt:c=>num(c.profit,0)},
        {h:"نسبة الربح", x:P+205, fmt:c=>(+c.sales)?num((+c.profit)/(+c.sales)*100,0)+"%":"—", fill:c=>(+c.profit)>=0?C.green:C.red},
        {h:"ربح القطعة", x:P+70, fmt:c=>(+c.qty)?num((+c.profit)/(+c.qty),0):"—", fill:()=>C.muted},
      ], [...list, {_total:true, qty:cats.reduce((a,c)=>a+(+c.qty||0),0), sales:cats.reduce((a,c)=>a+(+c.sales||0),0), profit:cats.reduce((a,c)=>a+(+c.profit||0),0)}], {size:23, rh:54});
      const mg = cats.filter(c=>(+c.sales)>0 && (+c.qty)>=3).map(c=>({label:catLabel(c.name), value:Math.round((+c.profit)/(+c.sales)*100), sub:`${num(c.qty,0)} ق`})).sort((a,b)=>b.value-a.value).slice(0,10);
      if(mg.length > 1){
        K.hbars("نسبة الربح في كل صنف", mg.map(x=>({label:x.label, value:x.value})), {sub:"الربح من كل 100 د.ل مبيعات", subW:60, color:C.green, vfill:C.green});
      }
    }
    K.monthBars("المبيعات كل شهر (د.ل)", months, [{key:"sales", color:C.main, label:"المبيعات"}]);
    if(months.some(m=>+m.orders)) K.monthBars("الطلبيات المسوّاة كل شهر", months, [{key:"orders", color:C.dark, label:"الطلبيات"}], {h:420});

    const st = r.statuses || {};
    const sRows = [["مسوّاة كاملة","done",C.green],["مسوّاة جزئياً","partial",C.main],["مرجوعة","returned","#C77B2E"],["ملغاة","cancelled",C.red]]
      .map(([n,k,c]) => ({name:n, n:+(st[k]?.n)||0, v:+(st[k]?.v)||0, c})).filter(x=>x.n);
    if(sRows.length){
      const tn = sRows.reduce((a,x)=>a+x.n,0);
      K.grid("الفواتير حسب حالتها", [
        {h:"الحالة", x:W-P-28, anchor:"end", fmt:x=>x._total?"المجموع":x.name, fill:x=>x._total?C.text:x.c},
        {h:"العدد", x:P+520, fmt:x=>num(x.n,0)},
        {h:"النسبة", x:P+340, fmt:x=>num(tn?x.n/tn*100:0,0)+"%", fill:()=>C.muted},
        {h:"قيمتها د.ل", x:P+150, fmt:x=>num(x.v,0), fill:()=>C.text},
      ], [...sRows, {_total:true, n:tn, v:sRows.reduce((a,x)=>a+x.v,0)}]);
    }
    const tiles = [];
    if(+T.orders) tiles.push(["متوسط القطع في الطلبية", num((+T.qty)/(+T.orders),1), C.dark, true]);
    if(+T.orders) tiles.push(["معدل الطلبيات في الشهر", num((+T.orders)/Math.max(1, active.length),0), C.text]);
    if(r.cities){ tiles.push(["طلبيات طرابلس", num(r.cities.tripoli,0), C.text]); tiles.push(["طلبيات برا طرابلس", num(r.cities.other,0), C.text]); }
    if(tiles.length) K.tiles(tiles);
    if(Array.isArray(r.couriers) && r.couriers.length){
      const cs = r.couriers.slice().sort((a,b)=>b.count-a.count).slice(0,8);
      K.grid("التوصيل حسب المندوب", [
        {h:"المندوب", x:W-P-28, anchor:"end", fmt:c=>c._total?"المجموع":String(c.name||"-").slice(0,26)},
        {h:"الطلبيات", x:P+480, fmt:c=>num(c.count,0)},
        {h:"قيمة التوصيل د.ل", x:P+190, fmt:c=>num(c.delivery,0), fill:()=>C.text},
      ], [...cs, {_total:true, count:cs.reduce((a,c)=>a+(+c.count||0),0), delivery:cs.reduce((a,c)=>a+(+c.delivery||0),0)}]);
    }
    imgs.push(K.finish());
  }

  // ============ 3) الفلوس
  {
    const K = yearCanvas(r, 3, PAGES, "المصروفات والمسحوبات والتوصيل والخزينة");
    const { W, P, S, t } = K;
    if(Array.isArray(r.expenseTypes) && r.expenseTypes.length){
      let ex = r.expenseTypes.slice().sort((a,b)=>b.amount-a.amount);
      if(ex.length > 10){ const rest = ex.slice(9); ex = ex.slice(0,9).concat([{name:"باقي المصروفات", amount:rest.reduce((a,c)=>a+c.amount,0), count:rest.reduce((a,c)=>a+(c.count||1),0)}]); }
      K.hbars("المصروفات حسب النوع (د.ل)", ex.map(e => ({label:String(e.name||"بدون اسم").slice(0,24), value:+e.amount})), {color:C.red, vfill:C.red, labelW:380, subW:60, sub:`المجموع ${num(T.expenses)}`});
    }
    K.monthBars("المصروفات كل شهر (د.ل)", months, [{key:"expenses", color:C.red, label:"المصروفات"}], {h:420});
    K.monthBars("المسحوبات والمسدد كل شهر (د.ل)", months, [
      {key:"withdrawn", color:C.red, label:"المسحوبات"}, {key:"repaid", color:"#2E8C8C", label:"المسدد"}], {labels:true});
    K.tiles([
      ["المسحوب في السنة", num(T.withdrawn), C.red], ["المسدد في السنة", num(T.repaid), "#2E8C8C"],
      ["الفرق (ما تسددش من سحب السنة)", num((+T.withdrawn||0)-(+T.repaid||0)), C.red, true],
      ...(r.withdrawnRemaining !== undefined && r.withdrawnRemaining !== null ? [["المتبقي الكلي غير المسدد", num(r.withdrawnRemaining), C.text]] : []),
    ]);
    K.monthBars("التوصيل كل شهر (د.ل)", months, [{key:"delivery", color:C.main, label:"التوصيل"}], {h:420});
    // إعلانات ميتا: من خزينة الدولار (كل إعلان يتسجّل مصروف بتكلفته بالدينار)
    const ads = r.ads && typeof r.ads === "object" && ((+r.ads.usd||0) || (+r.ads.lyd||0)) ? r.ads : null;
    if(ads){
      const lyd = +ads.lyd||0, sales = +T.sales||0;
      K.tiles([
        ["صرفت على إعلانات ميتا ($)", num(ads.usd), C.red, true], ["تكلفتها بالدينار", num(lyd,0), C.red],
        ["الإعلانات من المبيعات", sales ? num(lyd/sales*100,1)+"%" : "—", C.text], ["مبيعات قدام كل 1 د.ل إعلانات", lyd ? num(sales/lyd,1) : "—", C.green],
      ]);
      if(months.some(m=>+m.ads)) K.monthBars("إعلانات ميتا كل شهر (د.ل)", months, [{key:"ads", color:C.red, label:"الإعلانات"}], {h:420});
      K.note("المبيعات هنا مبيعات السنة كلها، مش بس اللي جابتها الإعلانات");
    } else {
      K.note(Y < 2027 ? "إعلانات ميتا تبدا تنحسب في التقرير من سنة 2027 (من خزينة الدولار)" : "ما فيش إعلانات ميتا متسجّلة في خزينة الدولار السنة هذي");
    }
    if(r.usd && typeof r.usd === "object"){
      const u = r.usd, fx = +u.fx||0;
      K.grid("خزينة الدولار في السنة ($)", [
        {h:"", x:W-P-28, anchor:"end", fmt:x=>x[0]}, {h:"دولار", x:P+420, fmt:x=>x[1]}, {h:"", x:P+150, fmt:x=>x[2]||"", fill:x=>x[3]||C.muted},
      ], [["اشتريت", num(u.boughtUsd), `بـ ${num(u.boughtLyd)} د.ل`], ["صرفت", num(u.spentUsd), `تكلفتها ${num(u.spentLyd)} د.ل`],
          ["بعت", num(u.soldUsd), `بـ ${num(u.soldLyd)} د.ل`], ["الرصيد آخر السنة", num(u.endBalance), u.avgRate ? `متوسط السعر ${num(u.avgRate,3)}` : ""],
          ["فرق العملة", num(Math.abs(fx)), fx>=0?"ربح د.ل":"خسارة د.ل", fx>=0?C.green:C.red]]);
    }
    if(r.balances && typeof r.balances === "object"){
      const b = r.balances;
      K.tiles([["كاش", num(b.cash), C.text], ["بطاقة", num(b.card), C.text], ["حوالات", num(b.transfers), C.text],
               ["مجموع الأرصدة بالدينار", num((+b.cash||0)+(+b.card||0)+(+b.transfers||0)), C.dark, true]]);
      K.note(`الأرصدة ساعة تثبيت شهر ديسمبر`);
    }
    imgs.push(K.finish());
  }
  // ============ 4) البضاعة والزبونات
  {
    const K = yearCanvas(r, 4, PAGES, "الألوان والمقاسات والبضاعة والزبونات");
    const { W, P, S } = K;
    if(Array.isArray(r.colors) && r.colors.length){
      const cl = r.colors.slice().sort((a,b)=>b.qty-a.qty).slice(0,10);
      K.hbars("أكثر الألوان بيعاً (بالقطع)", cl.map(c => ({label:String(c.name||"-").replace(/\s+/g," ").slice(0,22), value:+c.qty})), {sub:"كل الأصناف", subW:80});
    }
    if(Array.isArray(r.sizes) && r.sizes.length){
      const sz = r.sizes.slice().sort((a,b)=>b.qty-a.qty);
      const tq = sz.reduce((a,x)=>a+(+x.qty||0),0);
      K.grid("المقاسات", [
        {h:"المقاس", x:W-P-28, anchor:"end", fmt:x=>x._total?"المجموع":x.name},
        {h:"القطع", x:P+560, fmt:x=>num(x.qty,0)},
        {h:"النسبة", x:P+380, fmt:x=>num(tq?(+x.qty)/tq*100:0,0)+"%", fill:()=>C.muted},
        {h:"المبيعات د.ل", x:P+170, fmt:x=>num(x.sales,0), fill:()=>C.text},
      ], [...sz, {_total:true, qty:tq, sales:sz.reduce((a,x)=>a+(+x.sales||0),0)}]);
    }
    const st = r.stock;
    if(st && typeof st === "object"){
      const stale = st.stale || null;
      K.tiles([
        ["قيمة البضاعة آخر السنة", num(st.value,0), C.dark, true], ["القطع في المخزن", num(st.qty,0), C.text],
        ...(stale ? [[`ألوان ما تباعتش من ${stale.days||60} يوم`, `${num(stale.count,0)}`, C.red], ["قيمتها (بسعر الشراء)", num(stale.value,0), C.red]] : []),
      ]);
      if(Array.isArray(st.byCategory) && st.byCategory.length){
        let bc = st.byCategory.filter(c=>+c.qty).sort((a,b)=>b.value-a.value);
        if(bc.length > 9){ const rest = bc.slice(8); bc = bc.slice(0,8).concat([{name:"باقي الأصناف", qty:rest.reduce((a,c)=>a+(+c.qty||0),0), value:rest.reduce((a,c)=>a+(+c.value||0),0)}]); }
        K.grid("البضاعة اللي عندك آخر السنة", [
          {h:"الصنف", x:W-P-28, anchor:"end", fmt:c=>c._total?"المجموع":catLabel(c.name)},
          {h:"القطع", x:P+480, fmt:c=>num(c.qty,0), fill:()=>C.text},
          {h:"القيمة د.ل", x:P+190, fmt:c=>num(c.value,0)},
        ], [...bc, {_total:true, qty:st.qty, value:st.value}], {rh:54, size:24});
      }
      if(stale && Array.isArray(stale.top) && stale.top.length){
        K.grid(`الراكد: ما تباعش من ${stale.days||60} يوم أو أكثر`, [
          {h:"الصنف", x:W-P-28, anchor:"end", fmt:c=>c._total?`المجموع (${num(stale.count,0)} لون)`:catLabel(c.name)},
          {h:"اللون", x:P+500, fmt:c=>c._total?"":String(c.color||"").replace(/\s+/g," ").slice(0,16), fill:()=>C.text},
          {h:"القطع", x:P+300, fmt:c=>num(c.qty,0), fill:()=>C.text},
          {h:"القيمة د.ل", x:P+130, fmt:c=>num(c.value,0), fill:()=>C.red},
        ], [...stale.top.slice(0,10), {_total:true, qty:stale.qty, value:stale.value}], {rh:54, size:24});
        K.note("الألوان اللي عندك منها في المخزن وما تباعتش في المدة هذي (القيمة بمتوسط سعر الشراء)");
      }
    }
    const cu = r.customers, rt = r.returns;
    const ct = [];
    if(+T.orders) ct.push(["متوسط قيمة الفاتورة", num((+T.sales)/(+T.orders),0), C.dark, true]);
    if(rt && +rt.piecesTotal) ct.push(["نسبة القطع المرجوعة", num((+rt.pieces)/(+rt.piecesTotal)*100,0)+"%", C.red]);
    const stx = r.statuses || {}, allN = ["done","partial","returned","cancelled"].reduce((a,k)=>a+(+(stx[k]?.n)||0),0);
    if(allN) ct.push(["فواتير مرجوعة أو ملغاة", num(((+(stx.returned?.n)||0)+(+(stx.cancelled?.n)||0))/allN*100,0)+"%", C.red]);
    if(cu){ ct.push(["عدد الزبونات", num(cu.count,0), C.text]); ct.push(["زبونات طلبوا أكثر من مرة", num(cu.repeat,0), C.green, true]);
            ct.push(["نسبتهم من الزبونات", num((+cu.count)?(+cu.repeat)/(+cu.count)*100:0,0)+"%", C.green]); }
    if(ct.length){
      S.y += 4; K.t(W-P, S.y+24, "الزبونات والمرجوع", {size:34, w:800, fill:C.dark}); S.y += 50;
      K.tiles(ct);
      const bits = [];
      if(rt && +rt.piecesTotal) bits.push(`رجعت ${num(rt.pieces,0)} قطعة من ${num(rt.piecesTotal,0)}`);
      if(cu && +cu.repeat) bits.push(`اللي رجعوا طلبوا ${num(cu.repeatOrders,0)} طلبية، وأكثر زبونة طلبت ${num(cu.max,0)} مرات`);
      if(bits.length) K.note(bits.join("، "));
    }
    if(r.note) K.note(r.note);
    imgs.push(K.finish());
  }
  return imgs;
}

// ------------------------------------------------------------------ الصورة
let wasmReady: Promise<void> | null = null;
let fontBuf: Uint8Array | null = null;
let logoUri: string | null = null;

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
async function ensureAssets() {
  if (!wasmReady) {
    wasmReady = (async () => {
      let last;
      for (const u of WASM_URLS) {
        try { await initWasm(await fetchBytes(u.trim())); return; } catch (e) { last = e; }
      }
      throw last;
    })();
    wasmReady.catch(() => { wasmReady = null; });
  }
  await wasmReady;
  if (!fontBuf) fontBuf = await fetchBytes(FONT_URL);
  if (logoUri === null) {
    try {
      const b = await fetchBytes(LOGO_URL);
      let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
      logoUri = "data:image/png;base64," + btoa(bin);
    } catch (_) { logoUri = ""; } // بدون شعار أحسن من بدون صورة
  }
}
// الرسم ياخذ ذاكرة هلبة: تقرير واحد في المرة (مثلاً تثبيت ديسمبر يطلب تقرير الشهر وتقرير السنة مع بعض)
let renderChain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const p = renderChain.then(fn, fn);
  renderChain = p.catch(() => {});
  return p;
}
function svgToPng(svg: string, width?: number): Uint8Array {
  const opts: any = { font: { fontBuffers: [fontBuf!], loadSystemFonts: false, defaultFontFamily: "Cairo" } };
  if (width) opts.fitTo = { mode: "width", value: width };
  const resvg = new Resvg(svg, opts);
  const img = resvg.render();
  const png = img.asPng();
  try { img.free(); } catch (_) { /* */ }
  try { resvg.free(); } catch (_) { /* */ }
  return png;
}
async function renderPng(kind: string, data: any): Promise<Uint8Array> {
  await ensureAssets();
  const r = Object.assign({}, data, { logo: logoUri || null });
  return svgToPng(kind === "month" ? monthSvg(r) : dailySvg(r));
}


// تقرير السنة: 4 صفحات، كل صفحة صورة، في ملف PDF واحد
async function renderYearPdf(data: any): Promise<Uint8Array> {
  await ensureAssets();
  const r = Object.assign({}, data, { logo: logoUri || null });
  const doc = await PDFDocument.create();
  doc.setTitle(`تقرير سنة ${data.year || ""}`); doc.setAuthor("متجر بحجابها");
  const svgs = yearSvgs(r);
  for (let i = 0; i < svgs.length; i++) {
    // كل صفحة بعرضها العادي (1080)، ونرموا الـ SVG بعد ما نرسموه باش الذاكرة ما تتجمعش
    const png = svgToPng(svgs[i]);
    svgs[i] = "";
    const img = await doc.embedPng(png);
    const w = 595, h = img.height * w / img.width;
    doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  return await doc.save();
}

async function sendDocument(token: string, chatId: string, file: Uint8Array, name: string, cap: string) {
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("caption", cap);
      form.append("document", new Blob([file], { type: "application/pdf" }), name);
      const res = await fetch(`${TELEGRAM_API}/bot${token}/sendDocument`, { method: "POST", body: form });
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
      if (res.status === 400 || res.status === 403 || res.status === 404) break;
    } catch (e) {
      lastErr = String(e?.message || e).slice(0, 200);
    }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`chat ${chatId}: ${lastErr}`);
}

function caption(kind: string, data: any): string {
  if (kind === "year") return `🗓️ تقرير سنة ${data.year || ""} (PDF)`;
  if (kind === "month") {
    const [y, m] = String(data.month || "").split("-").map(Number);
    return `📅 تقرير شهر ${MONTHS[(m || 1) - 1]} ${y || ""}`;
  }
  return `📊 تقرير يوم ${data.date || ""}`;
}

async function sendPhoto(token: string, chatId: string, png: Uint8Array, cap: string) {
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("caption", cap);
      form.append("photo", new Blob([png], { type: "image/png" }), "report.png");
      const res = await fetch(`${TELEGRAM_API}/bot${token}/sendPhoto`, { method: "POST", body: form });
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
      if (res.status === 400 || res.status === 403 || res.status === 404) break; // رقم محادثة غلط: ما نعاودوش
    } catch (e) {
      lastErr = String(e?.message || e).slice(0, 200);
    }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`chat ${chatId}: ${lastErr}`);
}

// ------------------------------------------------------------------ الطلب
async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  let runId: unknown;
  try { runId = (await req.json())?.run_id; } catch (_) { /* */ }
  if (!Number.isInteger(runId)) return new Response("bad request", { status: 400 });

  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 5 });
  try {
    // ناخذوا التقرير بس لو معلّق وجديد: ما حد يقدر يبعت حاجة من عنده، ولا يعاود تقرير قديم
    const rows = await sql`
      update private.report_image_runs set status = 'sending'
       where id = ${runId as number} and status = 'pending' and created_at > now() - interval '3 minutes'
      returning kind, data`;
    if (!rows.length) return new Response("nothing to do", { status: 200 });
    const { kind, data } = rows[0];
    try {
      const isYear = kind === "year";
      const file = await oneAtATime(() => isYear ? renderYearPdf(data) : renderPng(kind, data));
      const bot = await sql`select bot_token from private.telegram_bot where id = 1`;
      const chats = await sql`select chat_id from private.telegram_chats where daily_report`;
      if (!bot.length || !bot[0].bot_token) throw new Error("no bot token");
      if (!chats.length) throw new Error("no report chats");
      const errors: string[] = [];
      for (const c of chats) {
        try {
          if (isYear) await sendDocument(bot[0].bot_token, String(c.chat_id), file, `تقرير-سنة-${data.year || ""}.pdf`, caption(kind, data));
          else await sendPhoto(bot[0].bot_token, String(c.chat_id), file, caption(kind, data));
        }
        catch (e) { errors.push(String(e?.message || e)); }
      }
      if (errors.length) throw new Error(errors.join(" | "));
      await sql`update private.report_image_runs set status = 'sent', error = null, finished_at = now() where id = ${runId as number}`;
      return new Response("sent", { status: 200 });
    } catch (e) {
      // الصورة فشلت: النص يتبعت من قاعدة البيانات بعد شوية (private.report_image_fallback)
      const msg = String(e?.message || e).replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot***").slice(0, 500);
      await sql`update private.report_image_runs set status = 'failed', error = ${msg} where id = ${runId as number}`;
      return new Response("failed", { status: 500 });
    }
  } finally {
    await sql.end({ timeout: 2 });
  }
}

Deno.serve(handle);
