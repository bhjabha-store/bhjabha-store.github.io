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
      // الاسم الكامل للصنف طويل: لو ما يدخلش نقسموه في سطرين بدل ما يدخل على الشريط
      const nm = catLabel(c.name), fw = (s: string, z: number) => s.length*z*0.52;
      if(fw(nm, 26) <= labelW || nm.indexOf(" ") < 0){ t(W-P-32, ry+36, nm, {size:26, w:600}); }
      else {
        const ws = nm.split(" "); let bi = 1, bd = Infinity;
        for(let k=1;k<ws.length;k++){ const d = Math.abs(ws.slice(0,k).join(" ").length - ws.slice(k).join(" ").length); if(d < bd){ bd = d; bi = k; } }
        const l1 = ws.slice(0,bi).join(" "), l2 = ws.slice(bi).join(" ");
        let z = 22; while(z > 14 && Math.max(fw(l1,z), fw(l2,z)) > labelW) z -= 1;
        t(W-P-32, ry+32-z*0.55, l1, {size:z, w:600}); t(W-P-32, ry+32+z*0.55, l2, {size:z, w:600});
      }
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

// تقرير السنة يترسم في المنظومة نفسها (year-report-draw.js) لأن رسمه ثقيل على الدالة، وهنا نبعتوه بس.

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

// ------------------------------------------------------------------ تقرير السنة (PDF جاهز من المنظومة)
// المنظومة ترسم الـ PDF وتبعته هنا مع الرقم السري (nonce) اللي حفظته في طلب التقرير.
// نقبلوه بس لو فيه تقرير سنة معلّق بنفس الرقم وعمره أقل من 15 دقيقة، ونبعتوه مرة وحدة.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization", "Access-Control-Allow-Methods": "POST, OPTIONS" };
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function handleYearPdf(nonce: unknown, pdfB64: unknown): Promise<Response> {
  const H = { headers: CORS };
  if (typeof nonce !== "string" || !/^[a-f0-9]{32,64}$/.test(nonce) || typeof pdfB64 !== "string" || pdfB64.length > 20_000_000)
    return new Response("bad request", { status: 400, ...H });
  let pdf: Uint8Array;
  try { pdf = b64ToBytes(pdfB64); } catch (_) { return new Response("bad pdf", { status: 400, ...H }); }
  if (pdf.length < 1000 || String.fromCharCode(...pdf.subarray(0, 5)) !== "%PDF-") return new Response("bad pdf", { status: 400, ...H });
  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 5 });
  try {
    const rows = await sql`
      update private.report_image_runs set status = 'sending'
       where id = (select id from private.report_image_runs
                    where kind = 'year' and status = 'pending' and data ->> 'nonce' = ${nonce}
                      and created_at > now() - interval '15 minutes'
                    order by id desc limit 1)
      returning id, data`;
    if (!rows.length) return new Response("nothing to do", { status: 200, ...H });
    const { id, data } = rows[0];
    try {
      const bot = await sql`select bot_token from private.telegram_bot where id = 1`;
      const chats = await sql`select chat_id from private.telegram_chats where daily_report`;
      if (!bot.length || !bot[0].bot_token) throw new Error("no bot token");
      if (!chats.length) throw new Error("no report chats");
      const errors: string[] = [];
      for (const c of chats) {
        try { await sendDocument(bot[0].bot_token, String(c.chat_id), pdf, `تقرير-سنة-${data.year || ""}.pdf`, caption("year", data)); }
        catch (e) { errors.push(String(e?.message || e)); }
      }
      if (errors.length) throw new Error(errors.join(" | "));
    } catch (e) {
      const msg = String(e?.message || e).replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot***").slice(0, 500);
      await sql`update private.report_image_runs set status = 'failed', error = ${msg} where id = ${id}`;
      return new Response("failed", { status: 500, ...H });
    }
    // الـ PDF وصل: لو تسجيل الحالة فشل، ما نعلّموهش «فشل» (يتبعت عليه ملخص غلط)
    try {
      await sql`update private.report_image_runs set status = 'sent', error = null, finished_at = now() where id = ${id}`;
      // طلبات أقدم لنفس السنة ما وصلتش (مثلاً الصفحة تسكّرت): خلاص الـ PDF وصل، ما نبعتوش عليها ملخص نص
      await sql`update private.report_image_runs set status = 'superseded', finished_at = now()
                 where kind = 'year' and label = ${String(data.year ?? "")} and id <> ${id} and status in ('pending', 'sending', 'failed')`;
    } catch (_) { /* */ }
    return new Response("sent", { status: 200, ...H });
  } finally {
    await sql.end({ timeout: 2 });
  }
}

// ------------------------------------------------------------------ الطلب
async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return new Response("method", { status: 405 });
  let body: any = null;
  try { body = await req.json(); } catch (_) { /* */ }
  if (body && body.year_pdf !== undefined) return handleYearPdf(body.nonce, body.year_pdf);
  const runId = body?.run_id;
  if (!Number.isInteger(runId)) return new Response("bad request", { status: 400 });

  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 5 });
  try {
    // ناخذوا التقرير بس لو معلّق وجديد: ما حد يقدر يبعت حاجة من عنده، ولا يعاود تقرير قديم
    const rows = await sql`
      update private.report_image_runs set status = 'sending'
       where id = ${runId as number} and status = 'pending' and kind <> 'year' and created_at > now() - interval '3 minutes'
      returning kind, data`;
    if (!rows.length) return new Response("nothing to do", { status: 200 });
    const { kind, data } = rows[0];
    try {
      const file = await oneAtATime(() => renderPng(kind, data));
      const bot = await sql`select bot_token from private.telegram_bot where id = 1`;
      const chats = await sql`select chat_id from private.telegram_chats where daily_report`;
      if (!bot.length || !bot[0].bot_token) throw new Error("no bot token");
      if (!chats.length) throw new Error("no report chats");
      const errors: string[] = [];
      for (const c of chats) {
        try { await sendPhoto(bot[0].bot_token, String(c.chat_id), file, caption(kind, data)); }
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
