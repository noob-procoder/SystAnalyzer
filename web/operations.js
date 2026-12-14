const trackingStages=["Planned","Queued","Deploying","Deployed","Blocked","Failed","Awaiting verification","Awaiting review"];
const owningTeams=["Cloud Infrastructure","Cloud Networking","Cloud Security"];
const mapFilters={environment:"",subscription:"",deployment:"",team:"",status:""};
const stageTones={"Verified":"green","Deployed":"green","Queued":"blue","Deploying":"blue","Blocked":"amber","Failed":"red","Awaiting verification":"violet","Awaiting review":"violet"};
const tag=(v)=>`<span class="pill ${stageTones[v]||color(v)}">${esc(v)}</span>`;
let canvasMode="Compare", selectedTeam="";
function azureIcon(r){
  return `/icons/${r.iconId}`;
}
function record(id){return S.view.rollout.find(r=>r.id===id)}
function resourceLink(r){return `<button class="tablebtn" data-do="inspect" data-id="${esc(r.id)}">${esc(r.name)}</button>`}
function teamLink(team){return `<button class="linkbtn" data-do="team" data-id="${esc(team)}">${esc(team)}</button>`}
function actionFor(r) {
  const dep=record(r.waitingOn[0]);
  if(r.stage==="Blocked" && dep)return {team:dep.stage==="Awaiting review"?dep.reviewTeam:dep.team,owner:dep.stage==="Awaiting review"?"Independent validator":dep.owner,text:`${dep.stage==="Awaiting review"?"Review":"Verify"} ${dep.name}`};
  const text={"Planned":"Propose next step","Queued":"Start deployment job","Deploying":"Record job result","Blocked":r.blocker||"Resolve prerequisite","Failed":"Investigate and retry job","Awaiting review":"Review proposed change","Awaiting verification":"Sync and check configuration","Deployed":r.verified?"Verification complete":r.status==="Drift"?"Reconcile configuration":"Review inventory evidence"}[r.stage];
  return {team:r.stage==="Awaiting review"?r.reviewTeam:r.team,owner:r.stage==="Awaiting review"?"Independent validator":r.owner,text};
}
function filteredRows(){
  return S.view.rollout.filter(r=>Object.entries(mapFilters).every(([k,v])=>!v||(k==="status"?(v==="Verified"?r.verified:r.stage===v):r[k]===v)));
}
function trackingFilters(){
  const labels={environment:"Environment",subscription:"Subscription",deployment:"Deployment",team:"Owning team",status:"Status"};
  return `<div class="trackfilters">${Object.entries(labels).map(([k,name])=>{
    const values=k==="status"?[...trackingStages,"Verified"]:[...new Set(S.view.rollout.map(r=>r[k]))].sort();
    return `<label>${name}<select aria-label="${name}" data-track-filter="${k}"><option value="">All ${k==="status"?"statuses":k==="team"?"teams":name.toLowerCase()+"s"}</option>${options(values.map(v=>[v,v]),mapFilters[k])}</select></label>`;
  }).join("")}<button class="linkbtn" data-do="resetfilters">Reset</button></div>`;
}
function progressStrip(rows){
  return `<div class="stage-strip">${trackingStages.map(s=>`<button data-do="stage" data-id="${s}" class="${mapFilters.status===s?"chosen":""}"><small>${s}</small><strong>${rows.filter(r=>r.stage===s).length}</strong></button>`).join("")}</div>`;
}
function discoveryText(){
  const data=S.inventory.data, coverage=Object.values(data.coverage);
  if(!coverage.length)return "No discovery snapshot";
  const utc=date(data.observedAt),stale=Date.now()-Date.parse(data.observedAt)>86400000;
  return `Last sync ${utc} · ${stale?"Stale":coverage.includes("unreadable")?"Scope unavailable":coverage.includes("partial")?"Partial coverage":"Complete coverage"}`;
}
function comparisonStatus(r){return r.status==="Gap"?"Missing":r.status==="Outside baseline"?"Outside baseline":r.status}
function armPart(binding, part) {
  const bits=binding.split("/");
  const index=bits.findIndex(bit=>bit.toLowerCase()===part);
  return index<0?"":bits[index+1]||"";
}
const keyOf=r=>`${r.scope}|${r.binding.toLowerCase()}`;
function diagramGroups(items, group){
  const groups=new Map();
  for(const item of items){
    const key=group(item);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  return groups;
}
function networkDiagram(resources, observations, mode, changes){
  const byId=new Map(resources.map(r=>[r.id,r]));
  const byBinding=new Map(resources.map(r=>[r.binding.toLowerCase(),r]));
  const kind=r=>r?.binding.toLowerCase().split("/providers/").pop().split("/").filter((_,i)=>i%2===1).join("/");
  const isVnet=r=>kind(r)==="virtualnetworks";
  const isSubnet=r=>kind(r)==="virtualnetworks/subnets";
  const isFirewall=r=>["azurefirewalls","firewallpolicies"].includes(kind(r));
  const isMonitoring=r=>/operationalinsights|microsoft\.insights/i.test(r.binding);
  const isCompute=r=>["virtualmachines","virtualmachinescalesets"].includes(kind(r));
  const isNetwork=r=>kind(r)?.startsWith("virtualnetworks")||/\/providers\/microsoft\.network\//i.test(r.binding);
  const group=r=>armPart(r.binding,"resourcegroups")||r.scope;
  function observedParent(r){
    const row=observations.get(keyOf(r));
    if(!row)return undefined;
    if(row.parentBinding)return byBinding.get(row.parentBinding.toLowerCase());
    if(isSubnet(r))return byBinding.get(r.binding.toLowerCase().split("/subnets/")[0]);
  }
  function parent(r){
    if(mode==="Deployed"||!r.planned||changes&&!changes.has(r.id))return observedParent(r);
    return byId.get(r.parent)||(changes?observedParent(r):undefined);
  }
  function enclosingNetwork(r){
    const visited=new Set([r.id]);
    for(let p=parent(r);p&&p.subscription===r.subscription&&!visited.has(p.id);p=parent(p)){
      if(isVnet(p))return p;
      visited.add(p.id);
    }
  }
  function subnet(r){
    const p=parent(r);
    return isSubnet(p)?p:undefined;
  }
  return {group,kind,isVnet,isSubnet,isFirewall,isMonitoring,isNetwork,isCompute,enclosingNetwork,subnet,observedParent};
}
function nodeStatus(r,mode){
  if(mode==="Compare")return comparisonStatus(r);
  if(mode==="Planned")return r.stage;
  if(!r.fresh||r.coverage==="unreadable")return "Last known";
  return r.verified?"Verified":"Observed";
}
function atlasNode(r, mode, header, change){
  const observed=mode==="Deployed"||(change!==undefined&&r.observed);
  const current=nodeStatus(r,observed?"Deployed":mode);
  const state=change?.label||current;
  const config=observed?r.actual:r.expected;
  const layer=change?.layer||(observed?"existing":"desired");
  const prefixes=header&&(config?.["properties.addressSpace.addressPrefixes"]||config?.["properties.addressPrefixes"]||config?.["properties.addressPrefix"]);
  const address=Array.isArray(prefixes)?prefixes.join(", "):prefixes;
  return `<button class="azure-node graphnode${header?" network-node":""}" data-state="${esc(state)}" data-layer="${layer}" data-observed="${r.observed}" data-map-target="${esc(r.id)}" data-do="inspect" data-id="${esc(r.id)}"><img alt="" src="${esc(azureIcon(r))}"><span><strong>${esc(r.name)}</strong><small>${address?esc(address)+" · ":""}${esc(state)}</small></span></button>`;
}
function architecture(rows, context){
  const mode=context?.mode||canvasMode, changes=context?.changes;
  const displayed=rows.filter(r=>changes?r.observed||changes.has(r.id)||context.referenceBindings?.has(r.binding.toLowerCase()):mode==="Planned"?r.planned:mode==="Deployed"?r.observed:true);
  const available=new Set(displayed.map(r=>r.id));
  const observations=new Map(S.inventory.data.resources.map(r=>[keyOf(r),r]));
  const layout=networkDiagram(S.view.rollout,observations,mode,changes);
  const node=(r,isHeader)=>atlasNode(r,mode,isHeader,changes?(changes.get(r.id)||{}):undefined);
  const header=(r,icon)=>available.has(r.id)?node(r,true):`<div class="network-context"><img src="/icons/${icon}" alt="">${esc(r.name)}</div>`;
  const rgLabel=name=>`<div class="rg-name"><img src="/icons/10007" alt="">${esc(name)}</div>`;
  const tileRow=items=>`<div class="architecture-icons">${items.map(r=>node(r,false)).join("")}</div>`;
  const subnetBox=(r,items)=>`<section class="subnet-zone" data-area="${esc(r.id)}">${header(r,"02742")}${items.length?tileRow(items):""}</section>`;
  function services(title,items,band){
    if(!items.length)return "";
    const groups=diagramGroups(items,layout.group);
    return `<section class="architecture-band ${band}"><h3>${title}</h3><div class="service-groups">${[...groups].map(([name,group])=>`<section class="service-group">${rgLabel(name)}${tileRow(group)}</section>`).join("")}</div></section>`;
  }
  function subscription([id,items]){
    const networks=new Map();
    const outside=[];
    for(const r of items){
      const net=layout.isVnet(r)?r:layout.isNetwork(r)||layout.isCompute(r)?layout.enclosingNetwork(r):undefined;
      if(!net){outside.push(r);continue}
      if(!networks.has(net.id))networks.set(net.id,{net,items:[]});
      if(net!==r)networks.get(net.id).items.push(r);
    }
    const isHub=g=>[g.net.name,g.net.binding,g.net.boundary].some(value=>/\bhub\b|connectivity/i.test(value||""));
    const networkGroups=[...networks.values()].sort((a,b)=>Number(isHub(b))-Number(isHub(a)));
    function networkBlock(g){
      const standalone=g.items.filter(r=>!layout.isSubnet(r)&&!layout.subnet(r));
      const subnets=new Map();
      for(const r of g.items){
        const segment=layout.isSubnet(r)?r:layout.subnet(r);
        if(!segment)continue;
        if(!subnets.has(segment.id))subnets.set(segment.id,{segment,items:[]});
        if(segment!==r)subnets.get(segment.id).items.push(r);
      }
      const security=standalone.filter(layout.isFirewall);
      const shared=standalone.filter(r=>!layout.isFirewall(r));
      const subnetGroups=[...subnets.values()].map(({segment,items})=>subnetBox(segment,items)).join("");
      return `<section class="rg-network ${isHub(g)?"hub-network":"spoke-network"}">${rgLabel(layout.group(g.net))}<div class="vnet-frame" data-area="${esc(g.net.id)}">${header(g.net,"10061")}<div class="vnet-content">${security.length?`<section class="subnet-zone"><h3>Firewall services</h3>${tileRow(security)}</section>`:""}${subnetGroups}${shared.length?`<section class="network-services">${tileRow(shared)}</section>`:""}</div></div></section>`;
    }
    const hub=networkGroups.filter(isHub),spokes=networkGroups.filter(g=>!isHub(g));
    const apps=outside.filter(r=>!layout.isMonitoring(r)),monitor=outside.filter(layout.isMonitoring);
    return `<section class="subscription-box"><header><img src="/icons/10002" alt=""><strong>Azure subscription</strong><code>${esc(id)}</code></header><div class="subscription-layout">
      ${hub.length?`<div class="hub-column">${hub.map(networkBlock).join("")}</div>`:""}
      <div class="spoke-column">${spokes.length?`<div class="spoke-row">${spokes.map(networkBlock).join("")}</div>`:""}${services("PaaS and shared services",apps,"paas-band")}${services("Monitoring and governance",monitor,"governance-band")}</div>
    </div></section>`;
  }
  const controls=context?"":`<div class="tabset" aria-label="Canvas mode">${["Planned","Deployed","Compare"].map(m=>`<button class="tab ${mode===m?"selected":""}" aria-pressed="${mode===m}" data-do="canvasmode" data-id="${m}">${m}</button>`).join("")}</div>`;
  const source=context?.editorContext || (mode==="Planned"?"desired":"compare");
  const expand=mode!=="Deployed" && canEdit()?button("Expand canvas","expandcanvas:"+source,"expand"):"";
  const legend=changes?`<div class="rollout-legend" aria-label="Diagram layers">${[["existing","Existing in Azure"],["addition",context.additions],["update",context.updates]].map(([id,label])=>`<button type="button" data-map-layer="${id}" aria-pressed="false" class="tab"><i></i>${esc(label)}</button>`).join("")}</div>`:"";
  const sheet=[...diagramGroups(displayed,r=>r.subscription)].map(subscription).join("");
  const hint=changes?"Hover or focus a resource or a layer to see it in the diagram.":"";
  return `<section class="card architecture${changes?" rollout-diagram":""}" data-mode="${mode}">${head(context?.title||"Architecture canvas",esc(context?.subtitle||discoveryText()),`<div class="actions">${controls}${expand}</div>`)}${legend}<div class="canvas-scroll">${displayed.length?`<div class="blueprint-sheet">${sheet}<svg class="wires" aria-hidden="true"></svg></div>`:empty("No resources match this view and filter selection.")}</div>${changes?`<p class="diagram-hint" aria-live="polite" data-default="${hint}">${hint}</p>`:""}<div class="cardfoot"><span>${displayed.length} resources</span><span class="line-key">${mode!=="Deployed"?"┄ Planned relationship  ":""}${mode!=="Planned"?"━ Observed relationship":""}</span></div></section>`;
}
function wireDiagram(){
  const sheet=$(".blueprint-sheet");
  if(window.graphObserver)window.graphObserver.disconnect();
  if(!sheet)return;
  const panel=sheet.closest(".architecture"), mode=panel.dataset.mode;
  const nodes=new Map([...sheet.querySelectorAll(".azure-node")].map(n=>[n.dataset.id,n]));
  const changes=panel.classList.contains("rollout-diagram")?new Set([...nodes].filter(([,node])=>node.dataset.layer!=="existing").map(([id])=>id)):null;
  const areas=new Map([...sheet.querySelectorAll("[data-area]")].map(n=>[n.dataset.area,n]));
  const rows=S.view.rollout, bindings=new Map(rows.map(r=>[r.binding.toLowerCase(),r]));
  const observations=new Map(S.inventory.data.resources.map(r=>[keyOf(r),r]));
  const layout=networkDiagram(rows,observations,mode,changes);
  function draw(){
    const box=sheet.getBoundingClientRect(),svg=$(".wires",sheet);
    const drawn=new Set(),labels=[];
    function edge(from,to,planned,proposedLabel=""){
      const source=record(from),target=record(to),aNode=nodes.get(from),bNode=nodes.get(to);
      if(!aNode||!bNode||from===to)return "";
      // A child inside its parent frame already has a visible containment relationship.
      if(!proposedLabel && (areas.get(from)?.contains(bNode)||areas.get(to)?.contains(aNode)))return "";
      const peering=layout.isVnet(source)&&layout.isVnet(target);
      const observed=observations.get(keyOf(target));
      const integration=layout.isSubnet(source)&&layout.kind(target)==="sites";
      const label=proposedLabel||(peering?"VNet peering":integration?"VNet integration":(planned?target.relationship:observed?.relationship)||"");
      const key=JSON.stringify([...(peering&&!proposedLabel?[from,to].sort():[from,to]),planned,proposedLabel]);
      if(drawn.has(key))return "";
      drawn.add(key);
      const a=(areas.get(from)||aNode).getBoundingClientRect(), b=(areas.get(to)||bNode).getBoundingClientRect();
      const horizontal=peering&&Math.max(a.left,b.left)>=Math.min(a.right,b.right);
      const sameRow=aNode.parentElement===bNode.parentElement&&Math.abs(a.top-b.top)<10;
      let route,labelX,labelY;
      if(horizontal){
        const forward=a.left<b.left, x1=(forward?a.right:a.left)-box.left,x2=(forward?b.left:b.right)-box.left;
        const y=Math.max(a.top,b.top)-box.top+55;
        route=`M${x1} ${y}H${x2}`;
        labelX=(x1+x2)/2;labelY=y-9;
      }else if(sameRow){
        const forward=a.left<b.left;
        const x1=(forward?a.right:a.left)-box.left,x2=(forward?b.left:b.right)-box.left;
        const y=a.top-box.top+22;
        route=`M${x1} ${y}H${x2}`;
        labelX=(x1+x2)/2;labelY=y-8;
      }else if(layout.isMonitoring(target)&&a.right<b.left){
        const x1=a.left+a.width/2-box.left,y1=a.bottom-box.top;
        const x2=b.left-box.left,y2=b.top-box.top+22,gutter=x2-80;
        route=`M${x1} ${y1}V${y1+25}H${gutter}V${y2}H${x2}`;
        labelX=(x1+gutter)/2;labelY=y1+19;
      }else{
        const down=a.top<b.top;
        const x1=a.left+a.width/2-box.left, x2=b.left+b.width/2-box.left;
        const y1=(down?a.bottom:a.top)-box.top, y2=(down?b.top:b.bottom)-box.top, gutter=(y1+y2)/2;
        if(Math.abs(y2-y1)>150){
          const lane=a.right<b.left?a.right-box.left+14:b.left-box.left-14;
          route=`M${x1} ${y1}v${down?10:-10}H${lane}V${gutter}H${x2}V${y2}`;
        }else route=`M${x1} ${y1}V${gutter}H${x2}V${y2}`;
        labelX=(x1+x2)/2;labelY=gutter-7;
      }
      if(label)labels.push(`<text x="${labelX}" y="${labelY}">${esc(label)}</text>`);
      const marker=planned?"planned-arrow":"observed-arrow";
      return `<path d="${route}" class="${planned?"intent":"observed"}" data-from="${esc(from)}" data-to="${esc(to)}" marker-end="url(#${marker})"${peering?` marker-start="url(#${marker})"`:""}><title>${esc(source.name)} → ${esc(target.name)}</title></path>`;
    }
    const paths=rows.map(r=>{
      const planned=new Set([r.parent,...(r.related||[])].filter(Boolean));
      const deployed=new Set([layout.observedParent(r)?.id,...(r.observedLinks||[]).map(id=>bindings.get(id.toLowerCase())?.id)].filter(Boolean));
      let edges="";
      if(mode!=="Deployed"&&r.planned&&(!changes||changes.has(r.id)))for(const id of planned)if(mode==="Planned"||!deployed.has(id))edges+=edge(id,r.id,true);
      if(mode!=="Planned")for(const id of deployed)edges+=edge(id,r.id,false);
      return edges;
    }).join("");
    const proposedPaths=changes?reviewArchitectureLinks.map(link=>
      edge(bindings.get(link.source.toLowerCase())?.id,bindings.get(link.target.toLowerCase())?.id,true,link.label)
    ).join(""):"";
    svg.innerHTML=`<defs><marker id="planned-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path fill="#718397" d="m0 0 8 4-8 4Z"/></marker><marker id="observed-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path fill="#17779e" d="m0 0 8 4-8 4Z"/></marker></defs>${paths}${proposedPaths}${labels.join("")}`;
    if(changes)highlightReviewDiagram(panel);
  }
  window.graphObserver=new ResizeObserver(draw);window.graphObserver.observe(sheet);draw();
}
function trackingTable(rows){
  return rows.length?`<div class="scroll"><table><thead><tr><th>Resource</th><th>Deployment</th><th>Progress</th><th>Next action</th><th>Responsible team</th></tr></thead><tbody>${rows.map(r=>{
    const a=actionFor(r);return `<tr><td>${resourceLink(r)}</td><td><button class="linkbtn" data-do="deployment" data-id="${esc(r.deployment)}">${esc(r.deployment)}</button></td><td>${tag(r.stage)} ${r.verified?tag("Verified"):""}</td><td>${esc(a.text)}</td><td>${teamLink(a.team)}<br><small class="hint">${esc(a.owner)}</small></td></tr>`;
  }).join("")}</tbody></table></div>`:empty("No matching resources.");
}
function trackingPage(){
  const rows=filteredRows();
  return trackingFilters()+progressStrip(rows)+architecture(rows)+`<section class="card space">${head("Deployment tracking",`${rows.filter(r=>r.verified).length} verified resources`)}${trackingTable(rows)}</section>`;
}
function queues(){
  const all=S.view.rollout;
  const teams=[...new Set([...owningTeams,...all.map(r=>r.team),...all.map(r=>r.reviewTeam)])];
  const team=selectedTeam||teams[0],owned=all.filter(r=>r.team===team);
  const nav=`<nav class="reviewtabs tabset">${teams.map(t=>`<button class="tab ${t===team?"selected":""}" data-do="team" data-id="${esc(t)}">${esc(t)}</button>`).join("")}</nav>`;
  const blocked=all.flatMap(r=>r.waitingOn.map(id=>({r,dep:record(id)}))).filter(x=>x.dep?.team===team);
  const reviews=pending().filter(p=>p.reviews?p.reviews[team]?.status==="Pending validation":all.some(r=>r.reviewTeam===team&&r.proposals.includes(p.id)));
  const contributing=pending().filter(p=>p.reviews?.[team]);
  const assignment=S.reviewTeams.includes(team)?`Assigned validator · ${esc(S.reviewers[team] || "Unassigned")}`:"";
  const manage=S.role==="Project manager"?button("Assign team reviewers","reviewers","user"):"";
  return nav+`<section class="card">${head(esc(team),"Assigned resources and next actions",manage)}${trackingTable(owned)}</section>
    <section class="card space">${head("Pending reviews",assignment)}${proposalsTable(reviews)}</section>
    <section class="card space">${head("Submitted architecture changes")}${proposalsTable(contributing)}</section>
    <section class="card space">${head("Teams waiting on this queue")}${blocked.map(({r,dep})=>`<div class="dependency">${resourceLink(r)} <span>(${esc(r.team)}) is waiting for</span> ${resourceLink(dep)} · ${tag(dep.stage)}</div>`).join("")||empty("No dependent resources are waiting on this team.")}</section>`;
}
function inspectResource(id){
  const r=record(id);if(!r)return;const a=actionFor(r), p=S.proposals.find(p=>p.id===r.activeStep);
  const unit=S.view.units.find(u=>u.id===r.unit);
  const depRows=S.view.rollout.filter(d=>r.prerequisites.includes(d.unit));
  const work=S.proposals.filter(q=>r.proposals.includes(q.id));
  const log=S.events.filter(e=>r.proposals.includes(e.proposal)||r.unit&&e.unit===r.unit).slice().reverse();
  modal(r.name,`<div class="resource-title"><img src="${esc(azureIcon(r))}" alt="">${tag(r.stage)} ${r.verified?tag("Verified"):""}</div>`+
    details([["Deployment",r.deployment],["Owner",r.owner],["Latest update",date(r.updated)],["Owning team",r.team],["Discovery",discoveryText()],["Scope evidence",r.coverage],["Inventory source",S.inventory.data.source],["Latest job",p?.jobState||(p?.deployedAt?"Succeeded":"No job reported")]])+
    `<div class="info"><strong>${esc(a.text)}</strong> · ${teamLink(a.team)}</div><p class="mono">${esc(r.binding)}</p>`+
    `<h3>Dependencies</h3>${depRows.map(d=>`<div class="dependency">${resourceLink(d)} ${tag(d.verified?"Verified":d.stage)} ${teamLink(d.team)}</div>`).join("")||'<p class="hint">No prerequisite resources.</p>'}`+
    `<div class="state-columns"><section><h3>Planned configuration</h3>${r.planned?pre(r.expected):empty("Outside the plan.")}</section><section><h3>Observed Azure state</h3>${r.observed?pre(r.actual):empty("No observation in this snapshot.")}</section></div>${p?.component?`<h3>Step configuration · ${esc(p.status)}</h3>${pre(p.component.properties)}`:""}<h3>Deployment history</h3>${proposalsTable(work)}${feed(log.slice(0,8))}`+
    `<div class="actions">${p?button("Open step","proposal:"+p.id,"file",true):""}${unit?button("Open deployment unit","unit:"+unit.id,"layers"):""}${canEdit()&&r.planned&&S.baseline.data.resources.some(item=>item.id===r.id)?button("Propose change","newresource:"+r.id,"plus"):""}</div>`);
}
document.addEventListener("change",event=>{
  const k=event.target.dataset.trackFilter;if(k&&Object.hasOwn(mapFilters,k)){mapFilters[k]=event.target.value;renderBody()}
});
