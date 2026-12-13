const reviewViews = {
  existing: "Existing architecture",
  desired: "Desired architecture",
  proposals: "Engineer proposals",
  approved: "Deployment preview"
};
let reviewView = "proposals";

function baselineDiagram(rows=S.view.rollout) {
  const ids=new Set(S.baseline.data.resources.map(r=>r.id));
  return architecture(rows.filter(r=>ids.has(r.id)),{
    mode:"Planned",title:"Desired network diagram",subtitle:`Published blueprint v${S.view.version}`
  });
}
function reviewRow(r){
  return `<tr data-map-target="${esc(r.id)}"><td>${resourceLink(r)}</td><td>${esc(r.scope)}</td><td>${pill(comparisonStatus(r))}</td></tr>`;
}
function reviewWorkspace() {
  const tabs=Object.entries(reviewViews).map(([id,title])=>
    `<a class="tab ${reviewView===id?"selected":""}" href="#reviews/${id}" ${reviewView===id?'aria-current="page"':""}>${esc(title)}</a>`
  ).join("");
  const all=S.view.rollout;
  let canvas,content;
  if(reviewView==="existing"||reviewView==="desired"){
    const existing=reviewView==="existing";
    const baseline=new Set(S.baseline.data.resources.map(r=>r.id));
    const rows=all.filter(r=>(existing?r.observed:baseline.has(r.id))&&match(`${r.name} ${r.scope} ${r.binding}`,r.status));
    canvas=existing?architecture(rows,{mode:"Deployed",title:"Existing network diagram"}):baselineDiagram(rows);
    content=head(existing?"Observed resources":"Blueprint resources")+filters(null,"Search components")+
      (rows.length?`<div class="scroll"><table><thead><tr><th>Resource</th><th>Scope</th><th>Against blueprint</th></tr></thead><tbody>${rows.map(reviewRow).join("")}</tbody></table></div>`:empty("No matching resources."));
  }else{
    const approved=reviewView==="approved";
    const byBinding=new Map(all.map(r=>[keyOf(r),r]));
    const evidence=new Map(S.view.creation.map(item=>[item.proposal,item.evidence]));
    const entries=(approved?S.proposals.filter(permitted):pending()).slice().reverse().flatMap(p=>{
      const r=p.component&&byBinding.get(keyOf(p.component));
      if(approved&&!evidence.has(p.id)){
        if(!r||p.status!=="Approved"&&(p.status!=="Deployed"||r.activeStep!==p.id||r.verified))return [];
        if(p.status==="Approved"&&p.component.operation==="Create")return [];
      }
      const status=evidence.get(p.id)||(p.status==="Deployed"?"Awaiting verification":p.jobState||p.status);
      if(!match(`${p.title} ${p.author} ${r?.name||""}`,status))return [];
      return [{p,r,status}];
    });
    const changes=new Map();
    for(const {p,r,status} of entries){
      if(!r||changes.has(r.id))continue;
      const update=p.component.operation==="Update"||r.observed;
      const label=approved?(status==="Awaiting verification"?status:update?"Approved update":"Approved addition"):(update?"Proposed update":"Proposed addition");
      changes.set(r.id,{layer:update?"update":"addition",label});
    }
    canvas=architecture(all,{
      mode:"Compare",changes,title:approved?"Deployment preview diagram":"Proposed changes diagram",
      subtitle:approved?`${discoveryText()} · ${changes.size} approved ${changes.size===1?"change":"changes"}`:
        `${discoveryText()} · ${changes.size} ${changes.size===1?"component":"components"} under review`,
      additions:approved?"Approved additions":"Proposed additions",updates:approved?"Approved updates":"Proposed updates"
    });
    const rows=entries.map(({p,r,status})=>`<tr ${r?`data-map-target="${esc(r.id)}"`:""}><td><button class="tablebtn" data-do="proposal" data-id="${p.id}">${esc(p.title)}</button><p class="hint">${esc(r?.name||"Component unspecified")}</p></td><td>${esc(p.author)}</td><td>${esc(p.reviewer||"—")}</td><td>${pill(status)}</td><td>${esc(p.delivery||"—")}</td></tr>`).join("");
    content=head(approved?"Approved deployment work":"Engineer proposals",approved?"Approval and execution status by component.":"Open a submitted step to compare settings and record a decision.")+
      filters(null,approved?"Search approved work":"Search proposals")+
      (rows?`<div class="scroll"><table><thead><tr><th>Change / component</th><th>Engineer</th><th>Approved by</th><th>Status</th><th>Deployment reference</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty(approved?"No approved changes match.":"No submitted proposals match."));
  }
  return `<nav class="reviewtabs tabset" aria-label="Architecture review views">${tabs}</nav>${canvas}<section class="card space">${content}</section>`;
}

const reviewDiagramSelector="[data-map-target], [data-map-layer]";
function highlightReviewDiagram(panel=$(".rollout-diagram")){
  if(!panel)return;
  const focused=pointerDiagramItem?.isConnected?pointerDiagramItem:document.activeElement?.closest(reviewDiagramSelector);
  const target=focused?.dataset.mapTarget;
  const layer=focused?.dataset.mapLayer||panel.dataset.pinnedLayer;
  const nodes=[...panel.querySelectorAll(".azure-node")];
  const matches=nodes.filter(node=>target?node.dataset.id===target:layer==="existing"?node.dataset.observed==="true":node.dataset.layer===layer);
  const selected=new Set(matches.map(node=>node.dataset.id));
  const connections=new Set();
  if(target||layer==="addition"||layer==="update")for(const node of matches){
    for(let area=node.parentElement.closest("[data-area]");area;area=area.parentElement.closest("[data-area]"))connections.add(area.dataset.area);
  }
  for(const wire of panel.querySelectorAll("path[data-from]")){
    const connected=selected.has(wire.dataset.from)||selected.has(wire.dataset.to);
    wire.classList.toggle("emphasized",connected);
    if(connected&&target){connections.add(wire.dataset.from);connections.add(wire.dataset.to)}
  }
  for(const node of nodes){
    const id=node.dataset.id;
    node.classList.toggle("emphasized",selected.has(id));
    node.classList.toggle("diagram-neighbor",connections.has(id)&&!selected.has(id));
  }
  panel.classList.toggle("has-highlight",selected.size>0);
  const hint=$(".diagram-hint",panel),node=target&&matches[0];
  const term=layer==="existing"?"observed resource":layer==="addition"?"addition":"update";
  const text=node?`${$("strong",node).textContent} · ${node.dataset.state}${node.dataset.layer==="update"?(node.dataset.observed==="true"?" · Resource already in Azure":" · No observation for this resource"):""}`:
    layer&&selected.size?`${selected.size} ${term}${selected.size===1?"":"s"}`:hint.dataset.default;
  if(hint.textContent!==text)hint.textContent=text;
}
let pointerDiagramItem;
document.addEventListener("pointerover",event=>{
  const item=event.target.closest(reviewDiagramSelector);
  if(item&&item!==pointerDiagramItem){pointerDiagramItem=item;highlightReviewDiagram()}
});
document.addEventListener("pointerout",event=>{
  if(pointerDiagramItem?.contains(event.target)&&!pointerDiagramItem.contains(event.relatedTarget)){
    pointerDiagramItem=null;highlightReviewDiagram();
  }
});
document.addEventListener("focusin",()=>highlightReviewDiagram());
document.addEventListener("focusout",()=>queueMicrotask(()=>highlightReviewDiagram()));
document.addEventListener("click",event=>{
  const button=event.target.closest("[data-map-layer]");
  if(!button)return;
  const panel=button.closest(".architecture"),layer=button.dataset.mapLayer;
  panel.dataset.pinnedLayer=panel.dataset.pinnedLayer===layer?"":layer;
  for(const item of panel.querySelectorAll("[data-map-layer]"))
    item.setAttribute("aria-pressed",String(item.dataset.mapLayer===panel.dataset.pinnedLayer));
  highlightReviewDiagram(panel);
});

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
