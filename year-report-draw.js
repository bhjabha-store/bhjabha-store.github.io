// =============================================================================
// رسم تقرير السنة — متجر بحجابها
// المنظومة (admin.html) تستعمل هذا الملف ترسم تقرير السنة 4 صفحات وتجمعهم PDF على الجهاز نفسه،
// وبعدين تبعته لدالة report-image اللي تبعته لتيليجرام بس (الرسم ثقيل على دالة Supabase).
// =============================================================================
const C = { dark:"#83385D", main:"#B55E89", light:"#E3BDD0", soft:"#F6E9F0", line:"#E7D3DE", text:"#3A2230", muted:"#8A6B7B", green:"#2E7D5B", red:"#B23A48", white:"#FFFFFF", bg:"#FBF6F9" };
const esc = s => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const MONTHS = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];
const num = (n, d=2) => { const v = Math.round((Number(n)||0)*10**d)/10**d; return v.toLocaleString("en-US",{maximumFractionDigits:d}); };
const SIZE_WORDS = {"1.10":"متر وعشرة","1.1":"متر وعشرة","1.30":"متر وثلاثين","1.3":"متر وثلاثين","1.50":"متر وخمسين","1.5":"متر وخمسين"};
const catLabel = n => String(n||"").replace(/حجم\s*/g,"").replace(/(\d+(?:\.\d+)?)\s*متر/g,(m,x)=>SIZE_WORDS[x]||m).replace(/\s+/g," ").trim();
const niceMax = v => { if(v<=0) return 1; const p = 10**Math.floor(Math.log10(v)); const f = v/p; return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p; };

// ---------------------------------------------------------- تقرير السنة (4 صفحات، تتبعت PDF)
// 1) الخلاصة: ربحان ولا خسران، البطاقات، كل شهر بأرقامه، رسم الربح والصافي، ومقارنة بالسنة اللي فاتت
// 2) المبيعات: الأصناف، الطلبيات وحالاتها، المندوبين، طرابلس وبرا، رسم المبيعات والطلبيات
// 3) الفلوس: المصروفات حسب النوع، المسحوبات والمسدد، التوصيل كل شهر، خزينة الدولار، الأرصدة آخر السنة
// 4) البضاعة والزبونات: أكثر الألوان والمقاسات بيعاً، قيمة البضاعة، الألوان الراكدة، متوسط الفاتورة والمرجوع، الزبونات اللي رجعوا
function yearCanvas(r, page, pages, subtitle){
  const W = 1080, P = 48, inner = W - 2*P; const out = []; const S = { y: 0 };
  const t = (x, yy, s, o={}) => out.push(`<text x="${x}" y="${yy}" font-size="${o.size||30}" font-weight="${o.w||500}" fill="${o.fill||C.text}" text-anchor="${o.anchor||"end"}" direction="${o.dir||"rtl"}"${o.op?` opacity="${o.op}"`:""}>${esc(s)}</text>`);
  // نص طويل (زي الاسم الكامل للصنف): لو ما يدخلش في maxW ينقسم في سطرين أصغر شوية، بدل ما يدخل على الأرقام
  const fitW = (s, size) => String(s||"").length * size * 0.52;
  const tWrap = (x, yy, s, o={}, maxW=0) => {
    s = String(s||""); const size = o.size||30;
    if(!maxW || fitW(s, size) <= maxW || s.indexOf(" ")<0){ t(x, yy, s, o); return; }
    const words = s.split(" "); let best = 1, bestD = Infinity;
    for(let i=1;i<words.length;i++){ const d = Math.abs(words.slice(0,i).join(" ").length - words.slice(i).join(" ").length); if(d < bestD){ bestD = d; best = i; } }
    const l1 = words.slice(0,best).join(" "), l2 = words.slice(best).join(" ");
    let z = Math.round(size*0.86); while(z > 14 && Math.max(fitW(l1,z), fitW(l2,z)) > maxW) z -= 1;
    t(x, yy - 4 - z*0.55, l1, Object.assign({}, o, {size:z})); t(x, yy - 4 + z*0.55, l2, Object.assign({}, o, {size:z}));
  };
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
      const nameW = cols.length > 1 ? Math.max(120, cols[0].x - cols[1].x - 70) : 0;
      cols.forEach((c, j) => (j===0 ? tWrap : t)(c.x, ry+rh/2+10, c.fmt(row), {size: o.size||26, w: total ? 800 : (j===0 ? 600 : 700), fill: c.fill ? c.fill(row) : (j===0 ? C.text : C.dark), anchor: c.anchor||"middle", dir: j===0 ? "rtl" : "ltr"}, j===0 ? nameW : 0));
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
      tWrap(W-P-32, ry+36, c.label, {size:25, w:600}, labelW);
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

export function yearSvgs(r){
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

// يرسم الصفحات ويجمعهم PDF. resvg: وحدة @resvg/resvg-wasm بعد initWasm، PDFLib: وحدة pdf-lib
export async function buildYearPdf(report, { Resvg, PDFDocument, font, logo }) {
  const r = Object.assign({}, report, { logo: logo || null });
  const doc = await PDFDocument.create();
  doc.setTitle(`تقرير سنة ${report.year || ""}`); doc.setAuthor("متجر بحجابها");
  for (const svg of yearSvgs(r)) {
    const resvg = new Resvg(svg, { font: { fontBuffers: [font], loadSystemFonts: false, defaultFontFamily: "Cairo" } });
    const img = resvg.render();
    const png = img.asPng();
    try { img.free(); resvg.free(); } catch (_) { /* */ }
    const pic = await doc.embedPng(png);
    const w = 595, h = pic.height * w / pic.width;
    doc.addPage([w, h]).drawImage(pic, { x: 0, y: 0, width: w, height: h });
  }
  return await doc.save();
}
