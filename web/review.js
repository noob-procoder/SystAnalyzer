const reviewViews = {
  existing: "Existing architecture",
  desired: "Desired architecture",
  proposals: "Pending approval",
  approved: "Deployment preview"
};
let reviewView = "proposals";
let pendingTeam = "";
let reviewArchitectureLinks = [];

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
  reviewArchitectureLinks = [];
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
    const evidence=new Map(S.view.creation.map(item=>[`${item.proposal}:${item.component || ""}`,item.evidence]));
    const entries=(approved?S.proposals.filter(permitted):pending()).slice().reverse().flatMap(p=>{
      if(!approved && pendingTeam && !p.reviews?.[pendingTeam] &&
          (p.reviews || !all.some(r=>r.reviewTeam===pendingTeam && r.proposals.includes(p.id))))return [];
      const components=proposalComponents(p);
      const items=components.flatMap(c=>{
        if(!approved && pendingTeam && c.team && c.team!==pendingTeam)return [];
        const r=byBinding.get(keyOf(c)), proof=evidence.get(`${p.id}:${c.id || ""}`);
        if(!r)return [];
        if(approved && !proof && (p.status==="Approved"?c.operation==="Create":
          p.status!=="Deployed" || r.activeStep!==p.id || r.verified))return [];
        return [{c,r,status:proof || (p.status==="Deployed"?"Awaiting verification":p.jobState||p.status)}];
      });
      const links=(p.links || []).filter(link=>!pendingTeam || approved || link.team===pendingTeam);
      const legacyApproval=approved && !components.length && evidence.has(`${p.id}:`);
      if(approved && !items.length && !(links.length && p.status==="Approved") && !legacyApproval)return [];
      const status=items[0]?.status || evidence.get(`${p.id}:`) || p.status;
      if(!match(`${p.title} ${p.author} ${items.map(item=>item.r.name).join(" ")} ${links.map(l=>l.label).join(" ")}`,status))return [];
      return [{p,items,links,status}];
    });
    const changes=new Map();
    for(const {items} of entries)for(const {c,r,status} of items){
      if(changes.has(r.id))continue;
      const update=c.operation==="Update"||r.observed;
      const label=approved?(status==="Awaiting verification"?status:update?"Approved update":"Approved addition"):(update?"Proposed update":"Proposed addition");
      changes.set(r.id,{layer:c.operation==="Delete"?"removal":update?"update":"addition",
        label:c.operation==="Delete"?(approved?"Approved removal":"Proposed removal"):label});
    }
    reviewArchitectureLinks=entries.flatMap(entry=>entry.links);
    const referenceBindings=new Set(reviewArchitectureLinks.flatMap(l=>[l.source.toLowerCase(),l.target.toLowerCase()]));
    canvas=architecture(all,{
      mode:"Compare",changes,referenceBindings,editorContext:approved?"approved":"pending",title:approved?"Deployment preview diagram":"Pending approval network architecture",
      subtitle:approved?`${discoveryText()} · ${changes.size} approved ${changes.size===1?"change":"changes"}`:
        `${discoveryText()} · ${changes.size} ${changes.size===1?"component":"components"} under review`,
      additions:approved?"Approved additions":"Proposed additions",updates:approved?"Approved updates":"Proposed updates"
    });
    const rows=entries.map(({p,items,links,status})=>`<tr ${items.length===1?`data-map-target="${esc(items[0].r.id)}"`:""}><td><button class="tablebtn" data-do="proposal" data-id="${p.id}">${esc(p.title)}</button><p class="hint">${esc([...items.map(i=>i.r.name),...links.map(l=>l.label)].join(", ") || "Unit-level change")}</p></td><td>${esc(p.author)}</td><td>${p.reviews?reviewSummary(p):esc(p.reviewer||"—")}</td><td>${pill(status)}</td><td>${esc(p.delivery||"—")}</td></tr>`).join("");
    const teamFilter=approved?"":`<div class="filters"><label>Review team <select id="pendingTeam">${options([["","All teams"],...S.reviewTeams.map(t=>[t,t])],pendingTeam)}</select></label></div>`;
    content=head(approved?"Approved deployment work":"Submitted changes",approved?"Approval and execution status by component.":"Open a submission to see resource details and team decisions.")+
      teamFilter+
      filters(null,approved?"Search approved work":"Search proposals")+
      (rows?`<div class="scroll"><table><thead><tr><th>Changes</th><th>Proposed by</th><th>Reviews</th><th>Status</th><th>Deployment reference</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty(approved?"No approved changes match.":"No submitted proposals match."));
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

function comparisonTable(p, c=p.component) {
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

function reviewSummary(p) {
  return Object.entries(p.reviews).map(([team, review]) =>
    `<p>${esc(team)} · ${esc(review.reviewer || S.reviewers[team] || "Unassigned")} ${pill(review.status)}</p>`).join("");
}

function architectureProposalDetail(p) {
  if (!p.components) return comparisonTable(p);
  const names = new Map([...S.view.rollout, ...p.components].map(r=>[r.binding.toLowerCase(),r.name]));
  const label = binding => names.get(binding.toLowerCase()) || binding;
  const sections = Object.entries(p.reviews).map(([team, review]) => {
    const assigned = S.reviewers[team];
    const mayDecide = permitted(p) && p.status==="Pending validation" && review.status==="Pending validation" &&
      S.role==="Validator" && assigned===S.actor && S.actor!==p.author;
    const changes = p.components.filter(c=>c.team===team).map(c=>
      `<details><summary>${esc(c.operation)} ${esc(c.name)} · ${esc(c.type)}</summary>${comparisonTable(p,c)}</details>`).join("");
    const links = p.links.filter(l=>l.team===team).map(l=>
      `<p>${esc(label(l.source))} → ${esc(label(l.target))} · ${esc(l.label)}</p>`).join("");
    const decision = mayDecide ? form("decide",hidden("id",p.id)+hidden("team",team)+
      '<label>Decision<select name="decision"><option>Approved</option><option>Rejected</option></select></label>'+
      field("Review rationale","rationale","",true),"Record decision") : "";
    return `<section class="design-team-review"><strong>${esc(team)}</strong>${pill(review.status)}
      <p class="hint">${esc(review.reviewer || assigned || "Reviewer unassigned")}</p>
      ${changes}${links}${review.rationale?`<p>${esc(review.rationale)}</p><p class="hint">${esc(date(review.decisionAt))} · Snapshot ${review.decisionSnapshot}</p>`:""}
      ${decision}</section>`;
  });
  return submittedLayout(p,names)+`<h3>Team reviews</h3><div class="design-review-status">${sections.join("")}</div>`;
}

function submittedLayout(p,names) {
  const nodes = new Map(p.components.map(c=>[c.binding.toLowerCase(),{...c,...c.position}]));
  const missing = [...new Set(p.links.flatMap(l=>[l.source,l.target]).filter(binding=>!nodes.has(binding.toLowerCase())))];
  const bottom = Math.max(0,...p.components.map(c=>c.position.y)) + 100;
  for(const [index,binding] of missing.entries()){
    nodes.set(binding.toLowerCase(),{name:names.get(binding.toLowerCase()) || binding,
      x:30+(index%5)*190,y:bottom+Math.floor(index/5)*82,reference:true});
  }
  const tiles = [...nodes.values()];
  if(!tiles.length)return "";
  const left=Math.min(...tiles.map(n=>n.x))-12, top=Math.min(...tiles.map(n=>n.y))-18;
  const width=Math.max(...tiles.map(n=>n.x))+nodeWidth-left+12;
  const height=Math.max(...tiles.map(n=>n.y))+nodeHeight-top+18;
  const links = p.links.map(l=>{
    const a=nodes.get(l.source.toLowerCase()), b=nodes.get(l.target.toLowerCase());
    const x1=a.x+nodeWidth/2, y1=a.y+nodeHeight/2, x2=b.x+nodeWidth/2, y2=b.y+nodeHeight/2;
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text x="${(x1+x2)/2}" y="${(y1+y2)/2-6}">${esc(l.label)}</text>`;
  }).join("");
  return `<details><summary>Submitted canvas</summary><div class="submitted-layout">
    <svg role="img" aria-label="Submitted resource layout and connections" viewBox="${left} ${top} ${width} ${height}" width="${width}" height="${height}">
      ${links}${tiles.map(n=>`<g transform="translate(${n.x},${n.y})"><rect width="${nodeWidth}" height="${nodeHeight}" rx="7" class="${n.reference?"reference":""}"/>
      <text class="tile-label" x="9" y="25">${esc(n.name.length>22?n.name.slice(0,21)+"…":n.name)}</text>
      <text class="tile-label" x="9" y="46">${esc(n.operation || "Reference")}</text><title>${esc(n.name)}</title></g>`).join("")}
    </svg></div></details>`;
}

function reviewerAssignments() {
  const validators = Object.keys(S.people).filter(name=>S.people[name]==="Validator");
  modal("Assign team reviewers", form("reviewers", S.reviewTeams.map(team=>
    `<label>${esc(team)}<select name="${esc(team)}">${options([["","Unassigned"],...validators.map(n=>[n,n])],S.reviewers[team] || "")}</select></label>`
  ).join(""), "Save reviewers"));
}

document.addEventListener("change", event=>{
  if(event.target.id==="pendingTeam"){
    pendingTeam=event.target.value;
    renderBody();
    $("#pendingTeam")?.focus();
  }
});
