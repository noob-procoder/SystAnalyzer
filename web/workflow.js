const options=(rows,selected)=>rows.map(([v,n])=>`<option value="${esc(v)}" ${v===selected?"selected":""}>${esc(n)}</option>`).join("");
const field=(title,name,value="",multi=false)=>`<label>${esc(title)}${multi?`<textarea required name="${name}">${esc(value)}</textarea>`:`<input required name="${name}" value="${esc(value)}">`}</label>`;
const json=v=>esc(JSON.stringify(v,null,2));
const pre=v=>`<pre>${json(v)}</pre>`;
const form=(cmd,inside,submit)=>`<form class="form" data-form="${cmd}">${inside}<p class="formerror" role="alert"></p><button class="action primary" type="submit">${esc(submit)}</button></form>`;
function modal(title,content,dialogClass=""){modalRev=S.rev;D.className=dialogClass;$("#dialogBody").innerHTML=`<div class="modalhead"><h2>${esc(title)}</h2><button class="iconbtn" aria-label="Close dialog" data-do="close">${ic("close")}</button></div><div class="modalbody">${content}</div>`;if(!D.open)D.showModal();D.scrollTop=0}
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
function details(items){return `<div class="detailgrid">${items.map(([k,v])=>`<div><small>${esc(k)}</small><strong>${esc(v)}</strong></div>`).join("")}</div>`}
function propose(unit,old,resourceId){if(!S.view.units.length){modal("Propose a next step",empty("Publish a blueprint with deployment units first."));return}
unit=unit||S.view.units[0].id;
modal(old?"Revise step":"Propose a next step",form("propose",`<p class="info proposal-intro">Choose a resource from the palette, then drag it onto the canvas. Select the item on the canvas to adjust its settings without writing JSON.</p><label>Deployment unit<select name="unit">${options(S.view.units.map(u=>[u.id,u.name]),unit)}</select></label><div id="targetFields">${targetChoices(unit,old?.component,resourceId)}</div>${field("Step title","title",old?.title)}${field("Evidence and planned change","evidence",old?.evidence,true)}<label>Evidence attachment (optional, up to 500 KB)<input type="file" name="attachment"></label>${old?hidden("revises",old.id):""}`, "Save proposal"),"proposal-dialog")}
function unitDetail(id){const u=S.view.units.find(u=>u.id===id);if(!u)return;
const deps=u.dependsOn||[];const info=details([["Current state",unitStatus(u)],["Owner",u.owner],["Resource alignment",`${u.aligned} / ${u.total}`],["Prerequisites",deps.length?`${deps.length-u.waiting.length} / ${deps.length} verified`:"No prerequisites"]]);
modal(u.name,info+(u.blocker?`<div class="info">Blocker · ${esc(u.blocker)}</div>`:"")+(u.waiting.length?`<p class="hint">Waiting for ${esc(u.waiting.join(", "))}.</p>`:"")+resourcesTable(S.view.resources.filter(r=>r.unit===id))+
`<div class="actions">${canEdit()?button("Propose step","newunit:"+id,"plus",true):""}${S.role!=="Viewer"?button("Manage unit","manage:"+id,"user"):""}</div><h3>Unit activity</h3>`+feed(S.events.filter(e=>e.unit===id).slice(-5).reverse()))}
function resourceDetail(id){const r=S.view.resources.find(r=>r.id===id);if(!r)return;
modal(r.name,`${pill(r.status)}${details([["Type",r.type],["Scope",r.scope],["Observed at",date(S.view.observedAt)],["Scope coverage",r.coverage+(r.fresh?"":" · stale")]])}<h3>Azure resource binding</h3><p class="mono">${esc(r.binding)}</p><h3>Desired properties</h3>${pre(r.expected)}<h3>Observed properties</h3>${r.actual?pre(r.actual):`<p class="hint">${r.status==="Gap"?"Absent from this complete inventory.":"No usable observation for this resource."}</p>`}${r.checks.length?"<h3>Validation checks</h3>"+r.checks.map(c=>`<details><summary>${esc(c.field)} ? ${esc(c.status)}</summary>${pre({expected:c.expected,observed:c.actual})}</details>`).join(""):""}<div class="actions">${r.unit?button("Open deployment unit","unit:"+r.unit,"layers"):""}${r.unit&&canEdit()?button("Propose change","newresource:"+r.id,"plus",true):""}</div>`)}
function proposalDetail(id){const p=S.proposals.find(q=>q.id===Number(id));if(!p)return;
const active=permitted(p),unit=S.view.units.find(u=>u.id===p.unit);
let controls="";
if(active&&p.status==="Proposed"&&p.author===S.actor)controls=form("submit",hidden("id",p.id),"Submit for validation");
if(active&&p.status==="Pending validation"&&S.role==="Validator"&&S.actor!==p.author)controls=form("decide",hidden("id",p.id)+`<label>Decision<select name="decision"><option>Approved</option><option>Rejected</option></select></label>`+field("Review rationale","rationale","",true),"Record decision");
if(active&&p.status==="Approved"&&S.role==="Engineer")controls=form("deploy",hidden("id",p.id)+field("Pipeline run or deployment reference","delivery"),"Record deployment")+form("job",hidden("id",p.id)+`<label>Job progress<select name="stage"><option>Deploying</option><option>Failed</option></select></label>`+field("Job reference","delivery",p.delivery),"Save job progress");
if(active&&p.status==="Rejected"&&canEdit())controls=button("Revise proposal","revise:"+p.id,"plus",true);
modal(p.title,`${pill(p.status)}${details([["Deployment unit",unit?.name||p.unit],["Author",p.author],["Baseline",`v${p.version}`],["Proposal time",date(p.created)]])}${comparisonTable(p)}<h3>Evidence and planned change</h3><p>${esc(p.evidence)}</p>${p.attachment?`<a href="/api/files/${p.attachment.digest}" download="${esc(p.attachment.name)}">Download ${esc(p.attachment.name)}</a>`:""}${p.revises?`<p class="hint">Revises step #${p.revises}</p>`:""}${p.reviewer?`<h3>Decision by ${esc(p.reviewer)}</h3><p>${esc(p.rationale)}</p>`:""}${p.delivery?`<h3>Deployment reference</h3><p>${esc(p.delivery)}</p>`:""}${!active?'<div class="info">Superseded baseline. Propose a step against the current version.</div>':""}<div class="actions"><button class="action" data-do="history" data-id="${p.version},${p.snapshot},${p.id}">${ic("history")} Submission evidence</button>${p.decisionSnapshot?`<button class="action" data-do="history" data-id="${p.version},${p.decisionSnapshot},${p.id},decision">${ic("history")} Decision evidence</button>`:""}</div>${active&&p.status==="Pending validation"?`<h3>Current unit findings</h3><p class="hint">Snapshot ${S.view.snapshot} ? ${date(S.view.observedAt)}</p>${S.view.resources.filter(r=>r.unit===p.unit).map(r=>`<details><summary>${esc(r.name)} ? ${esc(r.status)}</summary>${pre({expected:r.expected,observed:r.actual,checks:r.checks})}</details>`).join("")}`:""}${controls?`<h3>Next action</h3>${controls}`:""}`)}
async function historyDetail(id){const [v,s,p,kind]=id.split(",");const h=await api(`/api/history?version=${v}&snapshot=${s}${p?"&proposal="+p+"&phase="+(kind||"submit"):""}`);
modal("Historical comparison",details([["Baseline",`v${v}`],["Snapshot",s],["Rule version",h.ruleVersion],["Observed at",date(h.snapshot.data.observedAt)]])+`<h3>Coverage</h3>${pre(h.snapshot.data.coverage)}${h.snapshot.data.errors?.length?`<h3>Collection errors</h3>${pre(h.snapshot.data.errors)}`:""}<h3>Resource comparisons</h3>${h.resources.map(r=>`<details><summary>${esc(r.name)} · ${esc(r.status)}</summary>${pre({expected:r.expected,observed:r.actual})}</details>`).join("")}<details><summary>Blueprint JSON</summary>${pre(h.version.data)}</details><details><summary>Inventory JSON</summary>${pre(h.snapshot.data)}</details>`)}
function manage(id){const u=S.view.units.find(u=>u.id===id);modal("Manage "+u.name,`<h3>Ownership</h3>${form("assign",hidden("unit",id)+`<label>Owning team<select name="team">${options([...new Set([u.team,...owningTeams])].map(n=>[n,n]),u.team)}</select></label><label>Owner<select name="owner">${options([...new Set([u.owner,...Object.keys(S.people),"Unassigned"])].map(n=>[n,n]),u.owner)}</select></label>`,"Save owner")}<h3>Blocker</h3>${form("blocker",hidden("unit",id)+`<label>Blocking issue (clear to resolve)<textarea name="text">${esc(u.blocker)}</textarea></label>`,"Save blocker")}<h3>Comment</h3>${form("comment",hidden("unit",id)+field("Comment","text","",true),"Add comment")}`)}
function importForm(cmd,data){
const design=cmd==="draft";
modal(design?"Edit target blueprint":"Import inventory",`<p class="info">${design?"Edit the current design or load a JSON file. Save the draft for independent publication.":"Import a timestamped export. Declare coverage for each scope and use a fresh observedAt value. The editor starts with the current snapshot."}</p>`+
form(cmd,`<label>Load JSON file<input type="file" id="jsonfile" accept=".json,application/json"></label><label>${design?"Blueprint":"Inventory"} JSON<textarea aria-label="${design?"Blueprint":"Inventory"} JSON" class="codearea" name="data" required spellcheck="false">${json(data)}</textarea></label>`,design?"Save blueprint draft":"Import and validate"))}
const baseExample={name:"My landing zone",environment:"Development",units:[{id:"network",name:"Network foundation",dependsOn:[]}],resources:[{id:"hub",name:"Hub network",type:"Virtual network",unit:"network",scope:"Platform",binding:"/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-platform/providers/Microsoft.Network/virtualNetworks/vnet-hub",parent:null,expected:{location:"eastus"}}]};
async function action(key,id){
if(key.includes(":"))[key,id]=key.split(":");
switch(key){
case "close":D.close();break;
case "menu":mobile=!mobile;render();break;
case "go":location.hash=id;break;
case "canvasmode":canvasMode=id;renderBody();break;
case "inspect":inspectResource(id);break;
case "resetfilters":for(const k of Object.keys(mapFilters))mapFilters[k]="";renderBody();break;
case "stage":mapFilters.status=mapFilters.status===id?"":id;renderBody();break;
case "deployment":for(const k of Object.keys(mapFilters))mapFilters[k]="";mapFilters.deployment=id;if(page==="overview"||page==="topology")renderBody();else location.hash="overview";break;
case "team":selectedTeam=id;if(D.open)D.close();if(page==="teams")renderBody();else location.hash="teams";break;
case "unit":unitDetail(id);break;
case "resource":resourceDetail(id);break;
case "propose":case "newunit":propose(id);break;
case "newresource":{const r=S.view.resources.find(r=>r.id===id);if(r)propose(r.unit,null,id);break}
case "proposal":proposalDetail(id);break;
case "revise":{const old=S.proposals.find(p=>p.id===Number(id));propose(old.unit,old);break}
case "manage":manage(id);break;
case "history":await historyDetail(id);break;
case "draft":importForm("draft",S.draft?.data||(S.baseline.data.resources.length?S.baseline.data:baseExample));break;
case "basejson":modal("Published blueprint",pre(S.baseline.data));break;
case "draftreview":modal("Review blueprint draft",`<p class="info">Submitted by ${esc(S.draft.author)} against baseline v${S.view.version}.</p><details><summary>Current baseline</summary>${pre(S.baseline.data)}</details><h3>Proposed baseline</h3>${pre(S.draft.data)}${S.role==="Validator"&&S.actor!==S.draft.author?form("publish","","Publish baseline"):""}`);break;
case "sync":modal("Sync inventory",`${details([["Last source",S.inventory.data.source],["Last observed",date(S.view.observedAt)]])}<button class="stackitem" data-do="import"><span class="listicon">${ic("upload")}</span><span><strong>Import inventory JSON</strong><small class="hint">Compare an exported snapshot with the current blueprint.</small></span>${ic("chev")}</button><button class="stackitem" data-do="azureconfirm"><span class="listicon green">${ic("cloud")}</span><span><strong>Collect from Azure</strong><small class="hint">Read bound resources using the server's Azure CLI session.</small></span>${ic("chev")}</button>`);break;
case "import":importForm("inventory",S.inventory.data);break;
case "azureconfirm":modal("Collect from Azure",`<p class="info">Read ${S.view.resources.length} bound resources. This requires Azure CLI on the server, signed in with access to the configured subscriptions.</p>`+form("azure","","Collect and validate"));break;
case "profile":modal(S.demo?"Local demo personas":"Workspace account",S.demo?`<p class="info">Choose a demo identity to exercise the engineer and independent reviewer workflows.</p>`+form("persona",`<label>Persona<select name="name">${options(Object.entries(S.people).map(([n,r])=>[n,n+" · "+r]),S.actor)}</select></label>`,"Switch persona"):details([["Name",S.actor],["Role",S.role]])+form("logout","","Sign out"));break;
}}
function fileData(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(",")[1]);reader.onerror=()=>reject(new Error("Could not read attachment."));reader.readAsDataURL(file)})}
document.addEventListener("click",async e=>{const resource=e.target.closest("[data-proposal-resource]");if(resource&&!busy){selectProposalResource(resource.dataset.proposalResource);return}if(e.target.closest("[data-proposal-remove]")&&!busy){const canvas=$("#proposalCanvas",D);canvas.dataset.resourceId="";canvas.classList.remove("has-item");canvas.innerHTML=`<div class="proposal-dropzone">${ic("plus")}<strong>Drop a resource here</strong><span>Choose a resource from the left to place it on the canvas.</span></div>`;D.querySelectorAll("[data-proposal-resource]").forEach(tile=>{tile.classList.remove("selected");tile.setAttribute("aria-pressed","false")});return}const b=e.target.closest("[data-do]");if(!b||busy)return;try{await action(b.dataset.do,b.dataset.id)}catch(err){toast(err.message)}});
document.addEventListener("dragstart",e=>{const resource=e.target.closest("[data-proposal-resource]");if(resource){e.dataTransfer.effectAllowed="copy";e.dataTransfer.setData("text/plain",resource.dataset.proposalResource)}});
document.addEventListener("dragover",e=>{if(e.target.closest("#proposalCanvas")){e.preventDefault();e.dataTransfer.dropEffect="copy";e.target.closest("#proposalCanvas").classList.add("drag-over")}});
document.addEventListener("dragleave",e=>{const canvas=e.target.closest("#proposalCanvas");if(canvas&&!canvas.contains(e.relatedTarget))canvas.classList.remove("drag-over")});
document.addEventListener("drop",e=>{const canvas=e.target.closest("#proposalCanvas");if(!canvas)return;e.preventDefault();canvas.classList.remove("drag-over");const id=e.dataTransfer.getData("text/plain");if(id)selectProposalResource(id)});
document.addEventListener("change",async e=>{if(e.target.matches('form[data-form="propose"] select[name="unit"]'))$("#targetFields").innerHTML=targetChoices(e.target.value);if(e.target.id==="filter"){filter=e.target.value;renderBody()}if(e.target.id==="jsonfile"&&e.target.files[0]){const f=e.target.files[0];try{if(f.size>3900000)throw new Error("JSON file is too large.");const parsed=JSON.parse(await f.text());$('[name="data"]',D).value=JSON.stringify(parsed,null,2);$(".formerror",D).textContent=""}catch(err){$(".formerror",D).textContent=err.message}}});
document.addEventListener("input",e=>{if(e.target.id==="search"){search=e.target.value;const pos=e.target.selectionStart;renderBody();const next=$("#search");next.focus();next.setSelectionRange(pos,pos)}});
D.addEventListener("click",e=>{if(e.target===D&&!busy)D.close()});
document.addEventListener("submit",async e=>{
const f=e.target;if(!(f instanceof HTMLFormElement))return;e.preventDefault();if(busy)return;
const data=Object.fromEntries(new FormData(f)), cmd=f.dataset.form;
const send=f.querySelector('[type="submit"],button:last-child'),err=$(".formerror",f);
busy=true;send.disabled=true;if(err)err.textContent="";
try{
if(f.id==="login"||cmd==="persona")await api("/api/session",data);
else if(cmd==="logout"){await api("/api/logout",{});D.close();login();return}
else {if("attachment" in data){const file=data.attachment;if(file.size>512000)throw new Error("Attachment exceeds 500 KB.");data.attachment=file.size?{name:file.name,data:await fileData(file)}:null}
if(cmd==="propose"){const component=selectedVisualComponent(f);if(!component)throw new Error("Place a resource on the proposal canvas first.");const legacy=f.elements.settings?.value;const legacyDefault=f.elements.settings?.dataset.defaultSettings;let legacyChanged=false;if(legacy&&legacyDefault){try{legacyChanged=JSON.stringify(JSON.parse(legacy))!==JSON.stringify(JSON.parse(legacyDefault))}catch(error){throw new Error("The selected resource settings could not be read.")}}if(legacyChanged)component.properties=JSON.parse(legacy);data.component=component;delete data.settings}
if("data" in data)data.data=JSON.parse(data.data);if(data.id)data.id=Number(data.id);if(data.revises)data.revises=Number(data.revises);
await api("/api/actions/"+cmd,{...data,rev:modalRev})}
if(D.open)D.close();await refresh(true);
if(cmd==="propose"){location.hash="planner";toast("Proposal saved. Open it to submit for validation.")}
else if(cmd)toast(({draft:"Draft saved for independent review.",publish:"Baseline published.",inventory:"Inventory imported and validated.",persona:"Workspace identity updated.",azure:"Azure collection completed."})[cmd]||"Workspace updated.");
}catch(error){if(err)err.textContent=error.message;else toast(error.message)}finally{busy=false;send.disabled=false}
});
window.addEventListener("hashchange",navigate);
navigate();refresh(true).catch(e=>{if(e.status===401)login();else $("#app").innerHTML=`<main class="loading">${esc(e.message)}</main>`});
setInterval(()=>{if(S&&!D.open&&!busy&&!document.hidden&&!["INPUT","SELECT","TEXTAREA"].includes(document.activeElement.tagName))refresh().catch(e=>{if(e.status===401)login();else toast("Workspace refresh failed. Reconnecting…")})},10000);
