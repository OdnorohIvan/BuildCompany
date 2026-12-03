"use strict";
const $ = (selector, root = document) => root.querySelector(selector);
const main = $("#main"), dialog = $("#dialog"), form = $("#edit-form");
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const e = escapeHtml;
const money = value => Number(value).toLocaleString("uk-UA", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const qty = value => Number(value).toLocaleString("uk-UA", {maximumFractionDigits: 3});
const dateText = iso => iso ? iso.split("-").reverse().join(".") : "—";
const today = () => { const d = new Date(); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-"); };
const catalogsInfo = {
  customers: ["Замовники", "Замовник", "phone", "Телефон"],
  crews: ["Бригади", "Бригада", "specialty", "Спеціалізація"],
  materials: ["Матеріали", "Матеріал", "unit", "Одиниця виміру"]
};
let catalogs = {}, projects = [], detail = null, kind = "customers", tab = "stages";
let query = "", statusFilter = "", activeId = null, loadSerial = 0, searchSerial = 0, saveAction, timer;

async function api(path, method = "GET", data) {
  const options = {method, headers: {Accept: "application/json"}};
  if (data !== undefined) {options.headers["Content-Type"] = "application/json"; options.body = JSON.stringify(data);}
  const response = await fetch("/api" + path, options);
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Помилка HTTP ${response.status}`);
  return result;
}
function notify(text) {
  const box = $("#message"); box.textContent = text; box.hidden = false;
  clearTimeout(timer); timer = setTimeout(() => {box.hidden = true;}, 3200);
}
function button(label, action, id = "", css = "secondary") {
  return `<button type="button" class="${css}" data-action="${action}" data-id="${e(id)}">${e(label)}</button>`;
}
function table(headings, rows) {
  if (!rows.length) return `<p class="empty">Записів немає.</p>`;
  return `<div class="table-wrap"><table><thead><tr>${headings.map(h => `<th scope="col">${e(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}
function metric(label, value, unit = "", feature = false) {
  return `<dl class="metric${feature ? " feature" : ""}"><dt>${e(label)}</dt><dd>${e(value)}${unit ? ` <small>${e(unit)}</small>` : ""}</dd></dl>`;
}
function state(p) {
  if (!Number(p.stage_count)) return ["Планування", ""];
  if (Number(p.stage_count) === Number(p.accepted_count)) return ["Прийнято", "accepted"];
  return ["У роботі", "active"];
}
function pill(text, style) { return `<span class="tag ${style}">${e(text)}</span>`; }
function drawList() {
  const total = key => projects.reduce((v,p) => v + Number(p[key]), 0);
  main.innerHTML = `<div class="heading"><h1>Будівельні об’єкти</h1>${button("+ Новий об’єкт","new-project","","primary")}</div>
    <section class="metrics" aria-label="Зведення за всіма договорами">
    ${metric("Об’єктів у реєстрі",projects.length,"",true)}${metric("Вартість договорів",qty(total("contract_value")),"грн")}${metric("Одержано оплат",qty(total("paid")),"грн")}${metric("Залишок до сплати",qty(total("balance")),"грн")}</section>
    <section class="panel"><div class="panel-head"><h2>Реєстр договорів</h2><div class="filters">
    <input type="search" id="search" aria-label="Пошук договорів" placeholder="Об’єкт, договір або замовник" value="${e(query)}">
    <select id="filter" aria-label="Стан об’єкта">${["","Планування","У роботі","Прийнято"].map(x => `<option value="${e(x)}" ${x===statusFilter?"selected":""}>${e(x || "Усі стани")}</option>`).join("")}</select></div></div><div id="list"></div></section>`;
  showRows(projects.filter(p => [p.title,p.contract_no,p.address,p.customer_name].some(x=>x.toLocaleLowerCase("uk").includes(query.toLocaleLowerCase("uk")))));
}
function showRows(rows) {
  const list = $("#list"); if (!list) return;
  const filtered = rows.filter(p => !statusFilter || state(p)[0] === statusFilter);
  if (!filtered.length) {list.innerHTML = '<p class="empty">За цими умовами об’єктів не знайдено.</p>';return;}
  list.innerHTML = table(["Договір / об’єкт","Замовник","Строк договору","Етапи","До сплати, грн","Стан"],
    filtered.map(p => `<tr><td><span class="code">${e(p.contract_no)}</span><a class="row-link" href="#project/${p.id}">${e(p.title)}</a></td>
    <td>${e(p.customer_name)}</td><td>${dateText(p.due_date)}</td><td>${p.accepted_count} / ${p.stage_count}</td><td class="numeric">${money(p.balance)}</td><td>${pill(...state(p))}</td></tr>`));
}
let searchTimer;
function search() {
  const current = ++searchSerial;
  clearTimeout(searchTimer);
  searchTimer=setTimeout(async () => {
    try { const rows = await api("/projects?q="+encodeURIComponent(query)); if(current===searchSerial) showRows(rows); }
    catch(error) { if(current===searchSerial) notify(error.message); }
  },160);
}
function drawDetail() {
  const {project:p, stages, payments, materials} = detail;
  main.innerHTML = `<a class="crumb" href="#projects">← Усі об’єкти</a>
    <div class="heading"><div><span class="code">${e(p.contract_no)}</span><h1>${e(p.title)}</h1>
    <p class="sub">${e(p.address)} · ${e(p.customer_name)}</p>
    <p class="board-meta">${dateText(p.start_date)} – ${dateText(p.due_date)}</p></div>
    <div class="actions">${button("Редагувати","edit-project")}${button("Видалити","delete-project","","text-btn remove")}</div></div>
    <section class="metrics" aria-label="Показники об’єкта">${metric("Вартість договору",qty(p.contract_value),"грн",true)}
    ${metric("Одержано оплат",qty(p.paid),"грн")}${metric("Залишок до сплати",qty(p.balance),"грн")}${metric("Кошторис матеріалів",qty(p.material_cost),"грн")}</section>
    <div class="tabs">${[["stages","Етапи робіт"],["materials","Потреба в матеріалах"],["payments","Оплати"]].map(([v,n])=>button(n,"tab",v,"tab"+(tab===v?" selected":""))).join("")}</div><div id="detail-body"></div>`;
  const body = $("#detail-body");
  if (tab === "stages") {
    body.innerHTML = `<div class="panel-head section-title"><h2>Етапи робіт</h2>${button("+ Додати етап","new-stage")}</div>` + (stages.length ? stages.map(stageCard).join("") : '<div class="panel empty">Для цього об’єкта ще немає етапів.</div>');
  } else if (tab === "materials") {
    body.innerHTML = `<section class="panel"><div class="panel-head"><h2>Зведений кошторис матеріалів</h2></div>${table(["Матеріал","Одиниця","Кількість","Сума, грн"],materials.map(m=>`<tr><td>${e(m.name)}</td><td>${e(m.unit)}</td><td>${qty(m.quantity)}</td><td class="numeric">${money(m.cost)}</td></tr>`))}</section>`;
  } else {
    body.innerHTML = `<section class="panel"><div class="panel-head"><h2>Журнал оплат</h2>${button("+ Зареєструвати оплату","payment","","primary")}</div>
    ${table(["Квитанція","Дата оплати","Сума, грн"],payments.map(r=>`<tr><td>${e(r.receipt_no)}</td><td>${dateText(r.paid_on)}</td><td class="numeric">${money(r.amount)}</td></tr>`))}</section>`;
  }
}
function stageCard(s) {
  const accepted = Boolean(s.act_no);
  return `<article class="stage"><div class="stage-head"><div><span class="code">Етап ${s.position} · ${e(s.crew_name)}</span><h3>${e(s.title)}</h3>
    <span class="note">Строк ${dateText(s.due_on)} · Матеріали ${money(s.material_cost)} грн</span></div>
    <div class="actions">${accepted ? pill(`${s.act_no} · ${dateText(s.signed_on)}`,"accepted") : button("Прийняти етап","act",s.id)+button("Змінити","edit-stage",s.id,"text-btn")+button("Видалити","delete-stage",s.id,"text-btn remove")}</div></div>
    <details><summary>Позиції кошторису (${s.lines.length})</summary>${table(["Матеріал","Кількість","Ціна, грн","Сума, грн"],s.lines.map(m=>`<tr><td>${e(m.name)}</td><td>${qty(m.quantity)} ${e(m.unit)}</td><td class="numeric">${money(m.unit_cost)}</td><td class="numeric">${money(m.line_cost)}</td></tr>`))}</details></article>`;
}
function drawCatalogs() {
  const [, , prop, label] = catalogsInfo[kind];
  main.innerHTML = `<div class="heading"><h1>Довідники</h1>${button("+ Додати запис","new-record","","primary")}</div>
    <div class="tabs">${Object.entries(catalogsInfo).map(([k,v])=>button(v[0],"kind",k,"tab"+(kind===k?" selected":""))).join("")}</div>
    <section class="panel"><div class="panel-head"><h2>${e(catalogsInfo[kind][0])}</h2></div>
    ${table(["Назва / ім’я", label, "Дії"],catalogs[kind].map(r=>`<tr><td>${e(r.name)}</td><td>${e(r[prop])}</td><td><div class="actions">${button("Змінити","edit-record",r.id,"text-btn")}${button("Видалити","delete-record",r.id,"text-btn remove")}</div></td></tr>`))}</section>`;
}
async function loadPage() {
  const serial = ++loadSerial; ++searchSerial;
  const hash = location.hash.slice(1), match = /^project\/(\d+)$/.exec(hash);
  const id = match ? Number(match[1]) : null;
  if (activeId !== id) tab = "stages";
  activeId = id;
  $("#nav-projects").classList.toggle("active",hash!=="catalogs");
  $("#nav-catalogs").classList.toggle("active",hash==="catalogs");
  main.setAttribute("aria-busy","true");
  try {
    const [refs, data] = await Promise.all([api("/catalogs"), id ? api("/projects/"+id) : hash==="catalogs" ? Promise.resolve(null) : api("/projects")]);
    if (serial!==loadSerial) return;
    catalogs = refs;
    if (id) {detail=data;drawDetail();}
    else if (hash==="catalogs") drawCatalogs();
    else {projects=data;drawList();}
  } catch(error) {
    if(serial===loadSerial) main.innerHTML=`<section class="panel empty"><h2>Не вдалося відкрити дані</h2><p>${e(error.message)}</p><div class="actions">${button("Спробувати знову","reload")}<a href="#projects">До реєстру</a></div></section>`;
  } finally {if(serial===loadSerial) main.setAttribute("aria-busy","false");}
}
function field(label,name,value="",type="text",extra="",wide=false) {
  return `<label class="field ${wide?"wide":""}">${e(label)}<input required name="${name}" type="${type}" value="${e(value)}" ${extra}></label>`;
}
function select(label,name,options,value="",extra="") {
  return `<label class="field">${e(label)}<select name="${name}" required ${extra}><option value="">Оберіть…</option>${options.map(o=>`<option value="${e(o.id)}" ${String(o.id)===String(value)?"selected":""}>${e(o.name)}</option>`).join("")}</select></label>`;
}
function showForm(title,fields,action,label="Зберегти") {
  $("#dialog-title").textContent=title;$("#fields").innerHTML=fields;$("#form-error").hidden=true;
  $("#save").textContent=label;$("#save").className=label==="Видалити"?"danger":"primary";$("#save").disabled=false;saveAction=action;dialog.showModal();
}
function projectForm(edit) {
  const p = edit ? detail.project : {};
  showForm(edit?"Редагування об’єкта":"Новий об’єкт",
    field("Номер договору","contract_no",p.contract_no,"text",'maxlength="32"')+select("Замовник","customer_id",catalogs.customers,p.customer_id)+
    field("Назва об’єкта","title",p.title,"text",'maxlength="140"',true)+field("Адреса","address",p.address,"text",'maxlength="200"',true)+
    field("Початок договору","start_date",p.start_date||today(),"date")+field("Строк договору","due_date",p.due_date,"date")+
    field("Вартість договору, грн","contract_value",p.contract_value,"number",'min="0.01" step="0.01"',true),
    async d=>{const row=await api(edit?"/projects/"+p.id:"/projects",edit?"PUT":"POST",d);return "#project/"+row.id;});
}
function recordForm(id) {
  const row=catalogs[kind].find(x=>x.id===id)||{};
  const [,title,prop,label] = catalogsInfo[kind];
  const units=["шт.","кг","т","м","м²","м³","міш."].map(x=>({id:x,name:x}));
  showForm(row.id?"Редагування запису":title,
    field("Назва / ім’я","name",row.name)+
    (kind==="materials"?select(label,"unit",units,row.unit,row.id?"disabled":""):field(label,prop,row[prop])),
    async d=>{if(kind==="materials" && row.id) d.unit=row.unit;await api("/catalogs/"+kind+(row.id?"/"+row.id:""),row.id?"PUT":"POST",d);});
}
function lineRow(l={}) {
  return `<div class="line">${select("Матеріал","material_id",catalogs.materials.map(m=>({id:m.id,name:m.name+" ("+m.unit+")"})),l.material_id)}${field("Кількість","quantity",l.quantity,"number",'min="0.001" step="0.001"')}${field("Ціна, грн","unit_cost",l.unit_cost,"number",'min="0.01" step="0.01"')}<button type="button" class="icon" data-action="remove-line" aria-label="Прибрати позицію">×</button></div>`;
}
function stageForm(id) {
  const s=detail.stages.find(x=>x.id===id)||{}, next=Math.max(0,...detail.stages.map(x=>x.position))+1;
  showForm(s.id?"Редагування етапу":"Новий етап",field("Назва етапу","title",s.title,"text",'maxlength="120"',true)+
    field("Порядковий номер","position",s.position||next,"number",'min="1" step="1"')+select("Бригада","crew_id",catalogs.crews,s.crew_id)+
    field("Строк етапу","due_on",s.due_on||detail.project.due_date,"date")+
    `<div class="wide"><h3>Кошторис матеріалів</h3><div id="lines" class="lines">${(s.lines||[]).map(lineRow).join("")}</div>${button("+ Позиція","add-line","","text-btn")}</div>`,
    async d=>{d.lines=Array.from(document.querySelectorAll("#lines .line"),row=>Object.fromEntries(Array.from(row.querySelectorAll("[name]"),el=>[el.name,el.value])));
    for(const k of ["material_id","quantity","unit_cost"]) delete d[k];
    await api(s.id?"/stages/"+s.id:"/projects/"+activeId+"/stages",s.id?"PUT":"POST",d);});
}
function confirmation(title,message,path,after="") {
  showForm(title,`<p class="wide">${e(message)}</p>`,async()=>{await api(path,"DELETE");return after;},"Видалити");
}
document.addEventListener("click",ev=>{
  const b=ev.target.closest("[data-action]"); if(!b) return;
  const id=Number(b.dataset.id), action=b.dataset.action;
  switch(action) {
    case "reload":loadPage();break;
    case "close":dialog.close();break;
    case "kind":kind=b.dataset.id;drawCatalogs();break;
    case "tab":tab=b.dataset.id;drawDetail();break;
    case "new-project":projectForm(false);break;
    case "edit-project":projectForm(true);break;
    case "delete-project":confirmation("Видалити об’єкт?",detail.project.title,"/projects/"+activeId,"#projects");break;
    case "new-stage":stageForm();break;
    case "edit-stage":stageForm(id);break;
    case "delete-stage":confirmation("Видалити етап і його кошторис?",detail.stages.find(x=>x.id===id).title,"/stages/"+id);break;
    case "new-record":recordForm();break;
    case "edit-record":recordForm(id);break;
    case "delete-record":confirmation("Видалити запис?",catalogs[kind].find(x=>x.id===id).name,"/catalogs/"+kind+"/"+id);break;
    case "add-line":$("#lines").insertAdjacentHTML("beforeend",lineRow());break;
    case "remove-line":b.closest(".line").remove();break;
    case "act":showForm("Приймання етапу",field("Номер акта","act_no","","text",'maxlength="40"')+field("Дата підписання","signed_on",today(),"date")+`<p class="note wide">Після підписання кошторис цього етапу буде закрито для змін.</p>`,async d=>{await api("/stages/"+id+"/acts","POST",d);},"Підписати");break;
    case "payment":showForm("Реєстрація оплати",field("Номер квитанції","receipt_no","","text",'maxlength="40"')+field("Дата оплати","paid_on",today(),"date")+field("Сума, грн","amount","","number",'min="0.01" step="0.01"',true)+`<p class="note wide">Залишок за договором ${money(detail.project.balance)} грн.</p>`,async d=>{await api("/projects/"+activeId+"/payments","POST",d);},"Зареєструвати");break;
  }
});
form.addEventListener("submit",async ev=>{
  ev.preventDefault();const submit=$("#save");if(submit.disabled) return;submit.disabled=true;
  try {
    const target=await saveAction(Object.fromEntries(new FormData(form)));dialog.close();notify("Зміни збережено.");
    if(target && target!==location.hash) location.hash=target;else await loadPage();
  } catch(error){const box=$("#form-error");box.textContent=error.message;box.hidden=false;}
  finally{submit.disabled=false;}
});
$("#main").addEventListener("input",ev=>{if(ev.target.id==="search"){query=ev.target.value;search();}});
$("#main").addEventListener("change",ev=>{if(ev.target.id==="filter"){statusFilter=ev.target.value;search();}});
window.addEventListener("hashchange",loadPage);
loadPage();
