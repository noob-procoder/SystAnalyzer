const reviewViews = {
  existing: "Existing architecture",
  proposals: "Engineer proposals",
  approved: "Approved, awaiting creation"
};
let reviewView = "proposals";

function reviewWorkspace() {
  const tabs = Object.entries(reviewViews).map(([id, title]) =>
    `<a class="tab ${reviewView === id ? "selected" : ""}" href="#reviews/${id}" ${reviewView === id ? 'aria-current="page"' : ""}>${esc(title)}</a>`
  ).join("");
  const sources = `Blueprint v${S.view.version} · Snapshot ${S.view.snapshot} · ${esc(date(S.view.observedAt))}`;
  let content;
  if (reviewView === "existing") {
    const rows = S.inventory.data.resources;
    const byBinding = new Map(S.view.resources.map(r => [r.binding.toLowerCase(), r]));
    const visible = rows.map((item, index) => {
      const candidate = byBinding.get(item.binding.toLowerCase());
      const r = candidate?.scope === item.scope ? candidate : null;
      const name = r?.name || item.binding.split("/").pop();
      if (!match(`${name} ${item.scope} ${item.binding}`, r?.status)) return "";
      return `<tr><td><button class="tablebtn" data-do="observed" data-id="${index}">${esc(name)}</button></td><td>${esc(item.scope)}</td><td>${pill(r?.status || "Outside baseline")}</td></tr>`;
    }).join("");
    const absent = S.view.resources.filter(r => r.unit && !r.observed && match(r.name+" "+r.scope,r.status));
    content = head("Existing architecture",sources,link("Topology map","topology")) +
      filters(null,"Search components") +
      (visible ? `<div class="scroll"><table><thead><tr><th>Observed component</th><th>Scope</th><th>Against blueprint</th></tr></thead><tbody>${visible}</tbody></table></div>` : empty("No matching inventory records.")) +
      head("Blueprint components missing from this inventory","A gap requires fresh, complete scope coverage.") + resourcesTable(absent);
  } else if (reviewView === "approved") {
    const byId = new Map(S.proposals.map(p=>[p.id,p]));
    const rows = S.view.creation.map(item => {
      const p=byId.get(item.proposal);
      const name = p.component?.name || "Unspecified";
      if (!match(`${name} ${p.title} ${p.author}`,item.evidence)) return "";
      return `<tr><td><button class="tablebtn" data-do="proposal" data-id="${p.id}">${esc(p.title)}</button><p class="hint">${esc(name)}</p></td><td>${esc(p.author)}</td><td>${esc(p.reviewer)}</td><td>${pill(item.evidence)}</td><td>${esc(p.delivery || "No deployment reported")}</td></tr>`;
    }).join("");
    content = head("Approved, awaiting creation",sources) +
      filters(["Absent at last sync","Awaiting evidence","Component unspecified"],"Search approved work") +
      (rows ? `<div class="scroll"><table><thead><tr><th>Approved step / component</th><th>Engineer</th><th>Approved by</th><th>Creation evidence</th><th>Deployment reference</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty("No matching approved components awaiting creation."));
  } else {
    content = head("Engineer proposals","Open a submitted step to compare its proposed settings and record a decision.") +
      filters(null,"Search proposals") + proposalsTable(pending().slice().reverse().filter(p=>match(`${p.title} ${p.author} ${p.component?.name||""}`,p.status)));
  }
  return `<nav class="reviewtabs tabset" aria-label="Architecture review views">${tabs}</nav><section class="card">${content}</section>`;
}

function observedDetail(index) {
  const row = S.inventory.data.resources[Number(index)];
  if (!row) return;
  const r = S.view.resources.find(r=>r.scope===row.scope && r.binding.toLowerCase()===row.binding.toLowerCase());
  if (r) {resourceDetail(r.id);return}
  modal("Observed component",details([["Scope",row.scope],["Inventory source",S.inventory.data.source],["Observed at",date(S.view.observedAt)]])+`<p class="mono">${esc(row.binding)}</p><h3>Observed properties</h3>${pre(row.properties)}<p class="hint">No matching component in this published blueprint.</p>`);
}

function targetChoices(unit,previous,resourceId) {
  const resources = S.baseline.data.resources.filter(r => r.unit === unit);
  const priorResource = previous && resources.find(r => r.binding.toLowerCase() === previous.binding.toLowerCase());
  const selected = priorResource?.id || resourceId || (previous ? "" : resources[0]?.id || "");
  return `<label>Architecture component<select id="targetComponent">${options([...resources.map(r=>[r.id,r.name]),["","New component outside blueprint"]],selected)}</select></label><div class="form" id="componentSettings">${targetForm(selected, previous)}</div>`;
}

function targetForm(id,previous) {
  const r = S.view.resources.find(r=>r.id===id && r.unit);
  const operation = previous?.operation || (r?.observed ? "Update" : "Create");
  const binding = r ? hidden("binding",r.binding) : field("Azure resource ID","binding",previous?.binding);
  return `<label>Change type<select name="operation">${options([["Create","Create"],["Update","Update"]],operation)}</select></label>` +
    (r ? "" : field("Component name","componentName",previous?.name)+field("Inventory scope","componentScope",previous?.scope)) + binding +
    `<label>Proposed settings (JSON)<textarea required name="settings" aria-label="Proposed settings (JSON)" spellcheck="false">${json(previous?.properties || r?.expected || {})}</textarea></label>`;
}

function comparisonTable(p) {
  const c=p.component;
  if (!c) return `<p class="info">This earlier proposal records a unit-level change. Its engineer's description and submission evidence are available below.</p>`;
  const info=details([["Operation",c.operation],["Component",c.name],["Scope",c.scope]]);
  if (!permitted(p)) return info+"<h3>Submitted component settings</h3>"+pre(c.properties);
  const same = r => r.binding.toLowerCase()===c.binding.toLowerCase() && r.scope===c.scope;
  const desired=S.baseline.data.resources.find(same);
  const observed=S.inventory.data.resources.find(same);
  const props=[desired?.expected||{},observed?.properties||{},c.properties];
  const fields=new Set(props.flatMap(Object.keys));
  const renderValue=(obj,k)=>Object.hasOwn(obj,k)?`<code>${esc(JSON.stringify(obj[k]))}</code>`:"—";
  const rows=Array.from(fields).map(k=>`<tr><td>${esc(k)}</td>${props.map(obj=>`<td>${renderValue(obj,k)}</td>`).join("")}</tr>`).join("");
  return info+`<p class="mono">${esc(c.binding)}</p><h3>Component comparison</h3><p class="hint">Baseline v${p.version} · latest snapshot ${S.view.snapshot} · ${esc(date(S.view.observedAt))} · ${esc(S.inventory.data.coverage[c.scope]||"unreadable")} coverage</p>` +
    (desired?"":'<p class="info">This addition falls outside the published blueprint.</p>')+
    (!observed?'<p class="hint">No matching inventory record.</p>':"")+
    `<div class="scroll"><table class="compared"><thead><tr><th>Property</th><th>Desired</th><th>Observed</th><th>Proposed</th></tr></thead><tbody>${rows||'<tr><td colspan="4">No properties specified.</td></tr>'}</tbody></table></div>`;
}
