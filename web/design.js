const proposalComponents = proposal => proposal.components || (proposal.component ? [proposal.component] : []);
let designDraft;
const boardWidth = 1400, boardHeight = 1200, nodeWidth = 168, nodeHeight = 62;
const armParts = binding => binding.match(/^\/subscriptions\/([^/]+)\/resourceGroups\/([^/]+)/i);
const bindingKey = binding => binding.toLowerCase();
const newCanvasId = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), value=>value.toString(36)).join("-");
const catalogAliases = {group:"rg", nsg:"nsg", vnet:"vnet", vng:"vng p2s point to site vpn", lng:"lng", vm:"vm compute server"};

D.addEventListener("close",()=>{
  if(!D.open && D.classList.contains("design-dialog")){
    $("#dialogBody").replaceChildren();
    designDraft=null;
  }
});

function designEditor({unit, previous, resourceId, context, expanded = false} = {}) {
  if (!S.view.units.length) {
    modal("Propose a next step", empty("Publish a blueprint with deployment units first."));
    return;
  }
  const rows = S.view.rollout;
  const source = $(".architecture .blueprint-sheet", $("#body"));
  const sourceSheet = source?.cloneNode(true);
  const sourceWidth = source?.offsetWidth || boardWidth;
  const sourceHeight = source?.offsetHeight || 700;
  const sourcePanel = source?.closest(".architecture");
  if (sourceSheet) {
    const origin = source.getBoundingClientRect();
    for (const node of source.querySelectorAll(".azure-node")) {
      const row = rows.find(r=>r.id===node.dataset.id);
      const box = node.getBoundingClientRect();
      if (row) row.canvasPosition = {x:Math.round(box.left-origin.left), y:Math.round(box.top-origin.top)};
    }
  }
  const activeProposals = S.proposals.filter(p=>permitted(p) && (context==="pending" ? p.status==="Pending validation" :
    context==="approved" && p.status==="Approved"));
  const lockedBindings = new Set(activeProposals.flatMap(p=>proposalComponents(p).map(c=>bindingKey(c.binding))));
  const baselineIds = new Set(S.baseline.data.resources.map(r=>r.id));
  const references = (context === "desired"
    ? rows.filter(row => baselineIds.has(row.id))
    : rows.filter(row => row.observed || baselineIds.has(row.id) || lockedBindings.has(bindingKey(row.binding))));
  const known = new Map(references.map((r, i) => [bindingKey(r.binding), {
    ...r, x:r.canvasPosition?.x ?? 40 + i % 5 * 230, y:r.canvasPosition?.y ?? 60 + Math.floor(i / 5) * 104,
    locked:lockedBindings.has(bindingKey(r.binding)), submittedOnly:!r.observed && !baselineIds.has(r.id)
  }]));
  const changes = previous ? proposalComponents(previous).map((c, i) => ({
    ...structuredClone(c), id: c.id || newCanvasId(),
    x: c.position?.x ?? 80 + i % 5 * 195, y: c.position?.y ?? 370 + Math.floor(i / 5) * 94,
    kind: null, reference: known.get(bindingKey(c.binding))
  })) : [];
  designDraft = {
    known, changes, links: structuredClone(previous?.links || []), contextLinks:activeProposals.flatMap(p=>p.links || []),
    selected: changes[0]?.id,
    start: null, zoom: 1, unit: unit || S.view.units[0].id, version: S.view.version,
    width:Math.max(boardWidth,sourceWidth), height:Math.max(boardHeight,sourceHeight+150),
    mode:sourcePanel?.dataset.mode || "Planned", sourceSheet
  };
  const heading = previous ? "Revise architecture proposal" : "Propose a next step";
  const teams = S.reviewTeams.map(team => `<section class="design-category"><h4>${esc(team)}</h4>${
    Object.entries(S.catalog).filter(([, item]) => item.team === team).map(([key, item]) =>
      `<button type="button" draggable="true" class="design-palette-item" data-design-add="${key}">
        ${ic(item.icon)}<span>${esc(item.name)}</span>${ic("plus")}</button>`).join("")
  }</section>`).join("");
  modal(heading, form("propose", `
    <div class="design-toolbar">
      <label>Deployment unit<select name="unit" ${previous ? "disabled" : ""}>${options(S.view.units.map(u => [u.id, u.name]), designDraft.unit)}</select></label>
      <div class="actions" aria-label="Canvas tools">
        <button type="button" class="action" data-design-action="connect" aria-pressed="false">${ic("route")} Connect</button>
        <button type="button" class="action" data-design-action="zoomOut" aria-label="Zoom out">−</button>
        <output id="designZoom">100%</output>
        <button type="button" class="action" data-design-action="zoomIn" aria-label="Zoom in">+</button>
      </div>
      <p id="designStatus" class="hint" role="status"></p>
    </div>
    <div class="design-workspace">
      <aside class="design-palette" aria-label="Azure resource palette">
        <label>Resource types<input type="search" id="designSearch" placeholder="Find a resource type"></label>
        <p class="hint">Drag to place, or select to add.</p>${teams}
      </aside>
      <div class="design-viewport" aria-label="Proposal canvas">
        <div class="design-board-size"><div class="design-board" id="designBoard">
          <svg class="design-wires" aria-hidden="true"></svg><div class="design-nodes"></div>
        </div></div>
      </div>
      <aside class="design-inspector" aria-label="Resource properties"></aside>
    </div>
    <div class="design-details">
      ${field("Step title", "title", previous?.title)}
      ${field("Evidence and planned change", "evidence", previous?.evidence, true)}
      <label>Evidence attachment (optional, up to 500 KB)<input type="file" name="attachment"></label>
      ${previous ? hidden("revises", previous.id) : ""}
    </div>`, "Submit for approval"), `design-dialog${expanded ? " design-expanded" : ""}`);
  $(".modalhead", D).insertAdjacentHTML("beforeend",
    `<button type="button" class="iconbtn design-expand" data-design-action="expand" aria-label="${expanded ? "Restore canvas" : "Expand canvas"}">${ic("expand")}</button>`);
  initializeDesignArchitecture(sourceWidth);
  const resource = references.find(r => r.id === resourceId);
  if (resource) proposeReference(known.get(bindingKey(resource.binding)));
  renderDesign();
}

function initializeDesignArchitecture(width) {
  const board = $("#designBoard",D);
  let sheet = designDraft.sourceSheet;
  if (!sheet) {
    const holder = document.createElement("div");
    holder.innerHTML=architecture([...designDraft.known.values()],{mode:"Planned"});
    sheet=$(".blueprint-sheet",holder);
  }
  if (!sheet) return;
  sheet.style.width=width+"px";
  sheet.style.minWidth=width+"px";
  sheet.classList.add("design-architecture");
  const wrapper=document.createElement("section");
  wrapper.className="architecture";
  wrapper.dataset.mode=designDraft.mode;
  wrapper.append(sheet);
  board.prepend(wrapper);
  for(const element of sheet.querySelectorAll(".azure-node")){
    const row=S.view.rollout.find(r=>r.id===element.dataset.id);
    if(!row)continue;
    element.type="button";
    element.dataset.designNode=bindingKey(row.binding);
    delete element.dataset.do;
    delete element.dataset.mapTarget;
  }
  const origin=board.getBoundingClientRect();
  for(const element of sheet.querySelectorAll("[data-design-node]")){
    const reference=designDraft.known.get(element.dataset.designNode);
    const rect=element.getBoundingClientRect();
    if(reference){reference.x=Math.round(rect.left-origin.left);reference.y=Math.round(rect.top-origin.top);}
  }
}

function draftNodes() {
  const changed = new Set(designDraft.changes.map(c => c.reference && bindingKey(c.reference.binding)));
  return [
    ...[...designDraft.known].filter(([key]) => !changed.has(key)).map(([id, r]) => ({...r, id, referenceOnly: true})),
    ...designDraft.changes
  ];
}

function contextFor(unit) {
  const resources = S.baseline.data.resources;
  return resources.find(r => r.unit === unit && armParts(r.binding)) || resources.find(r => armParts(r.binding));
}

function designBinding(node) {
  if (node.binding && (!node.kind || node.referenceOnly)) return node.binding;
  const item = S.catalog[node.kind];
  if (!node.azureName || !node.subscription) return "";
  if (item.parent) {
    const parent = findCanvasNode(node.parentId);
    const binding = parent && designBinding(parent);
    return binding ? `${binding}/${item.collection}/${node.azureName}` : "";
  }
  const group = node.kind === "group" ? node.azureName : node.group;
  if (!group) return "";
  const base = `/subscriptions/${node.subscription}/resourceGroups/${group}`;
  return item.collection ? `${base}/providers/${item.collection}/${node.azureName}` : base;
}

function addDesignResource(kind, point) {
  if (designDraft.changes.length >= 100) return;
  const template = S.catalog[kind], context = contextFor(designDraft.unit), parts = armParts(context?.binding || "");
  const i = designDraft.changes.length;
  const viewport = $(".design-viewport", D);
  const node = {
    id: newCanvasId(), kind, type: template.name, name: template.name, azureName: "",
    subscription: parts?.[1] || "", group: parts?.[2] || "", scope: context?.scope || designScopes()[0] || "",
    operation: "Create", properties: structuredClone(template.settings),
    ...(point || {x: 26 + Math.round(viewport.scrollLeft / designDraft.zoom) + i % 3 * 187,
      y: 340 + Math.round(viewport.scrollTop / designDraft.zoom) + Math.floor(i / 3) * 82})
  };
  constrainNode(node);
  designDraft.changes.push(node);
  designDraft.selected = node.id;
  renderDesign();
  const element = [...D.querySelectorAll("[data-design-node]")].find(item => item.dataset.designNode === node.id);
  element?.scrollIntoView({block: "nearest", inline: "nearest"});
  $("[data-design-field=azureName]", D)?.focus({preventScroll: true});
}

function proposeReference(reference) {
  const node = {
    id: newCanvasId(), reference, binding: reference.binding, type: reference.type, name: reference.name,
    scope: reference.scope, operation: reference.observed ? "Update" : "Create",
    properties: structuredClone(Object.keys(reference.expected).length ? reference.expected : reference.actual || {}),
    x: reference.x, y: reference.y
  };
  designDraft.changes.push(node);
  designDraft.selected = node.id;
}

function designScopes() {
  return [...new Set([...S.baseline.data.resources.map(r => r.scope), ...Object.keys(S.inventory.data.coverage)])];
}

function renderDesign() {
  const board = $("#designBoard", D);
  board.style.transform = `scale(${designDraft.zoom})`;
  const size = $(".design-board-size", D).style;
  board.style.width=designDraft.width+"px";
  board.style.height=designDraft.height+"px";
  size.width = `${designDraft.width * designDraft.zoom}px`;
  size.height = `${designDraft.height * designDraft.zoom}px`;
  $("#designZoom", D).textContent = `${Math.round(designDraft.zoom * 100)}%`;
  const nodes = draftNodes();
  for(const element of board.querySelectorAll(".design-architecture [data-design-node]")){
    const replacement=designDraft.changes.find(r=>r.reference && bindingKey(r.reference.binding)===element.dataset.designNode);
    element.style.visibility=replacement?"hidden":"";
    element.setAttribute("aria-pressed",String(designDraft.selected===element.dataset.designNode));
  }
  $(".design-nodes", board).innerHTML = nodes.filter(r=>!r.referenceOnly && r.operation!=="Delete").map(r => `
    <button type="button" class="azure-node graphnode design-node" data-design-node="${esc(r.id)}"
      aria-pressed="${designDraft.selected === r.id}" style="left:${r.x}px;top:${r.y}px">
      <img alt="" src="${esc(azureIcon(r.reference || {type:r.type,binding:designBinding(r) || "",iconId:designIcon(r.kind)}))}">
      <span><strong>${esc(r.name)}</strong><small>${esc(r.operation+" · "+r.type)}</small></span>
    </button>`).join("");
  drawDesignLinks();
  renderDesignInspector();
  refreshDesignStatus();
}

function designIcon(kind) {
  return {group:"10007",vnet:"10061",subnet:"02742",nsg:"10067",route:"10082",storage:"10086",
    vm:"10021",app:"10035",logs:"00009",vault:"10245",firewall:"10084",policy:"00272",dns:"10064"}[kind] || "10001";
}

function linkNode(endpoint) {
  return findCanvasNode(endpoint) || draftNodes().find(r => bindingKey(designBinding(r)) === endpoint.toLowerCase());
}

function findCanvasNode(id) {
  return draftNodes().find(r=>r.id===id || (r.reference && bindingKey(r.reference.binding)===id));
}

function drawDesignLinks() {
  const board = $("#designBoard", D);
  const svg = $(".design-wires", board);
  svg.innerHTML = `<defs><marker id="design-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7"
    orient="auto"><path d="M0 0L8 4L0 8Z"/></marker></defs>`;
  const movedLinks=[];
  for(const wire of board.querySelectorAll(".design-architecture .wires > path[data-from]")){
    const endpoints=["from","to"].map(side=>{
      const row=S.view.rollout.find(r=>r.id===wire.dataset[side]);
      return row && findCanvasNode(bindingKey(row.binding));
    });
    const changed=endpoints.some(r=>r && !r.referenceOnly);
    wire.style.visibility=changed?"hidden":"";
    if(changed && endpoints.every(r=>r && r.operation!=="Delete")){
      movedLinks.push({source:endpoints[0].id,target:endpoints[1].id,label:""});
    }
  }
  for (const link of [...movedLinks,...designDraft.contextLinks,...designDraft.links]) {
    const a = linkNode(link.source), b = linkNode(link.target);
    if (!a || !b || a.operation==="Delete" || b.operation==="Delete") continue;
    const below = b.y >= a.y, x1 = a.x + 51, x2 = b.x + 51;
    const y1 = a.y + (below ? 79 : 0), y2 = b.y + (below ? 0 : 79), mid = (y1 + y2) / 2;
    svg.insertAdjacentHTML("beforeend", `<path d="M${x1} ${y1}V${mid}H${x2}V${y2}" marker-end="url(#design-arrow)"/>
      <text x="${(x1 + x2) / 2}" y="${mid - 7}">${esc(link.label)}</text>`);
  }
}

const settingLabels = {
  "properties.vpnClientConfiguration.vpnClientAddressPool.addressPrefixes": "Point-to-site client address pool",
  "properties.vpnClientConfiguration.vpnClientProtocols": "Point-to-site VPN protocols",
  "properties.vpnClientConfiguration.vpnAuthenticationTypes": "Point-to-site authentication types",
  "properties.remoteVirtualNetwork.id": "Remote virtual network",
  "properties.virtualNetworkGateway1.id": "Virtual network gateway",
  "properties.localNetworkGateway2.id": "Local network gateway",
  "properties.addressSpace.addressPrefixes": "Virtual network address prefixes"
};

const resourceSettings = {
  "properties.remoteVirtualNetwork.id": ["vnet", "virtualNetworks"],
  "properties.virtualNetworkGateway1.id": ["vng", "virtualNetworkGateways"],
  "properties.localNetworkGateway2.id": ["lng", "localNetworkGateways"]
};

const tableSettings = {
  "properties.routes": {
    label: "Routes", item: "route",
    fields: [["name", "Name", ""], ["addressPrefix", "Destination", ""],
      ["nextHopType", "Next hop", ["VirtualNetworkGateway", "VnetLocal", "Internet", "VirtualAppliance", "None"]],
      ["nextHopIpAddress", "Next-hop IP address", ""]]
  },
  "properties.securityRules": {
    label: "Security rules", item: "rule",
    fields: [["name", "Name", ""], ["priority", "Priority", 100], ["direction", "Direction", ["Inbound", "Outbound"]],
      ["access", "Access", ["Allow", "Deny"]], ["protocol", "Protocol", ["Tcp", "Udp", "Icmp", "*"]],
      ["sourceAddressPrefix", "Source address or service tag", "*"], ["sourcePortRange", "Source port range", "*"],
      ["destinationAddressPrefix", "Destination address or service tag", "*"], ["destinationPortRange", "Destination port range", "*"]]
  }
};

function designTable(path, rows) {
  const {label, item, fields} = tableSettings[path];
  return `<fieldset class="design-setting-table"><legend>${label}</legend>${rows.map((row, index)=>
    `<details open><summary>${esc(row.name || `${item} ${index + 1}`)}</summary>${fields.map(([key, name, initial])=>{
      const value = (key === "name" ? row.name : row.properties?.[key]) ?? "";
      const attrs = `aria-label="${name}" data-design-row="${index}" data-design-table="${path}" data-design-cell="${key}"`;
      const control = Array.isArray(initial) ? `<select ${attrs}>${options(initial.map(v=>[v,v]),value)}</select>` :
        `<input ${attrs} value="${esc(value)}" ${typeof initial==="number"?'type="number" min="100" max="4096"':""}>`;
      return `<label>${name}${control}</label>`;
    }).join("")}<button type="button" class="linkbtn danger" data-design-table="${path}" data-design-delete-row="${index}">Remove ${item}</button></details>`
  ).join("")}<button class="action" type="button" data-design-table="${path}" data-design-action="addRow">Add ${item}</button></fieldset>`;
}

function designSetting(path, value) {
  const label = settingLabels[path] || path.split(".").pop().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase());
  const attr = `data-design-setting="${esc(path)}"`;
  if (Array.isArray(value) && Object.hasOwn(tableSettings,path)) return designTable(path,value);
  if (Object.hasOwn(resourceSettings,path)) {
    const [kind, collection] = resourceSettings[path];
    const resources = draftNodes().filter(r => r.kind===kind || new RegExp(`/${collection}/[^/]+$`,"i").test(r.binding || ""));
    const choices = [["", "Choose a resource"], ...resources.filter(r=>designBinding(r)).map(r => [designBinding(r), r.name])];
    if (value && !choices.some(([key]) => key === value)) choices.push([value, value]);
    return `<label>${esc(label)}<select ${attr}>${options(choices, value)}</select></label>`;
  }
  if (typeof value === "boolean") {
    return `<label>${esc(label)}<select ${attr}>${options([["true", "Yes"], ["false", "No"]], String(value))}</select></label>`;
  }
  if (Array.isArray(value) && value.every(v => typeof v === "string")) {
    return `<label>${esc(label)}<textarea ${attr} placeholder="One value per line">${esc(value.join("\n"))}</textarea></label>`;
  }
  if (value !== null && typeof value === "object") return `<p class="hint">${esc(label)} · Existing settings retained</p>`;
  return `<label>${esc(label)}<input ${attr} ${typeof value === "number" ? 'type="number" step="any"' : ""} value="${esc(value)}"></label>`;
}

function virtualNetworkChoices() {
  return draftNodes().filter(r => r.kind === "vnet" || /\/virtualNetworks\/[^/]+$/i.test(r.binding || ""));
}

function renderDesignInspector() {
  const pane = $(".design-inspector", D);
  const node = draftNodes().find(r => r.id === designDraft.selected);
  let detail = '<p class="hint">Select a resource to edit its settings.</p>';
  if (node?.referenceOnly) {
    detail = `<h3>${esc(node.name)}</h3><p class="hint">${esc(node.type)} · ${esc(node.scope)}</p>
      ${node.locked?'<p class="hint">This resource already has a change in review or deployment preview.</p>':
        `<button type="button" class="action" data-design-action="edit">Propose ${node.observed ? "update" : "creation"}</button>
        <button type="button" class="action danger" data-design-action="delete">Remove resource</button>`}`;
  } else if (node) {
    const template = S.catalog[node.kind];
    const input = (label, key, attrs = "") => `<label>${label}<input data-design-field="${key}" value="${esc(node[key])}" ${attrs}></label>`;
    const parent = template?.parent ? `<label>Parent virtual network<select data-design-field="parentId">${options(
      [["", "Choose a virtual network"], ...virtualNetworkChoices().map(r => [r.id, r.name])], findCanvasNode(node.parentId)?.id || "")}</select></label>` : "";
    const location = template && !parent ? input("Subscription ID", "subscription", 'placeholder="Azure subscription GUID"') +
      (node.kind === "group" ? "" : input("Resource group", "group", 'list="designResourceGroups"')+
        `<datalist id="designResourceGroups">${canvasGroupChoices(node).map(name=>`<option value="${esc(name)}"></option>`).join("")}</datalist>`) : "";
    const scope = template && !parent ? `<label>Inventory scope<select data-design-field="scope">${options(designScopes().map(v => [v, v]), node.scope)}</select></label>` : "";
    detail = `<h3>${esc(node.type)}</h3>${node.operation==="Delete"?"<p>Resource removal proposed.</p>":""}<div class="design-fields">
      ${input("Display name", "name", 'maxlength="160"')}
      ${template ? input("Azure resource name", "azureName") : `<p class="mono hint">${esc(node.binding)}</p>`}
      ${location}${parent}${scope}
      ${Object.entries(node.properties).map(([path, value]) => designSetting(path, value)).join("")}
      <button type="button" class="action danger" data-design-action="remove">Remove change</button>
      ${node.reference && node.operation!=="Delete"?'<button type="button" class="action danger" data-design-action="delete">Remove resource</button>':""}
    </div>`;
  }
  const links = designDraft.links.map((link, index) => `<div class="design-link-item">
    <small>${esc(linkNode(link.source)?.name || "Resource")} → ${esc(linkNode(link.target)?.name || "Resource")}</small>
    <label>Relationship<input data-design-link="${index}" value="${esc(link.label)}" maxlength="160"></label>
    <button type="button" class="linkbtn danger" data-design-remove-link="${index}">Remove connection</button>
  </div>`).join("");
  pane.innerHTML = detail + (links ? `<h3>Connections</h3>${links}` : "");
}

function refreshDesignStatus() {
  const {connecting, start, changes, links} = designDraft;
  $("[data-design-action=connect]", D).setAttribute("aria-pressed", String(Boolean(connecting)));
  $("#designStatus", D).textContent = connecting
    ? (start ? "Select the destination resource." : "Select the source resource.")
    : `${changes.length} resource changes · ${links.length} connections`;
}

function selectDesignNode(id) {
  if (designDraft.connecting) {
    if (draftNodes().find(r=>r.id===id)?.submittedOnly) {
      $("#designStatus",D).textContent = "Choose a blueprint, observed, or new resource in this proposal.";
      return;
    }
    if (designDraft.start && designDraft.start !== id) {
      const source = designDraft.start;
      if (!designDraft.links.some(l => l.source === source && l.target === id)) {
        designDraft.links.push({source, target: id, label: "Connects to"});
      }
      designDraft.connecting = false;
      designDraft.start = null;
    } else {
      designDraft.start = id;
    }
  }
  designDraft.selected = id;
  renderDesign();
  [...D.querySelectorAll("[data-design-node]")].find(n => n.dataset.designNode === id)?.focus({preventScroll: true});
}

function constrainNode(node) {
  node.x = Math.max(0, Math.min(designDraft.width - nodeWidth, Math.round(node.x)));
  node.y = Math.max(0, Math.min(designDraft.height - nodeHeight, Math.round(node.y)));
}

function canvasGroupChoices(node) {
  return [...new Set(draftNodes().flatMap(r=>{
    const parts=armParts(designBinding(r) || "");
    return parts && parts[1].toLowerCase()===node.subscription.toLowerCase() ? [parts[2]] : [];
  }))].sort();
}

function designPayload(data) {
  const components = designDraft.changes.map(node => {
    const binding = designBinding(node);
    if (!binding) throw new Error(`Complete the Azure resource name and placement for ${node.name}.`);
    const parent = node.parentId && findCanvasNode(node.parentId);
    const properties = Object.fromEntries(Object.entries(node.properties).filter(([, value]) =>
      !node.kind || value !== "" && (!Array.isArray(value) || value.length)));
    return {id: node.id, name: node.name, operation: node.operation, binding, scope: parent?.scope || node.scope,
      position: {x: node.x, y: node.y}, properties};
  });
  const links = designDraft.links.map(link => {
    const source = linkNode(link.source), target = linkNode(link.target);
    return {source: source ? designBinding(source) : "", target: target ? designBinding(target) : "", label: link.label};
  });
  return {...data, unit: designDraft.unit, components, links};
}

D.addEventListener("click", event => {
  if (busy || !D.classList.contains("design-dialog")) return;
  const button = event.target.closest("button");
  if (!button) return;
  const {designAdd, designNode, designAction, designRemoveLink, designTable: path, designDeleteRow} = button.dataset;
  if (designAdd) return addDesignResource(designAdd);
  if (designNode) return selectDesignNode(designNode);
  if (designRemoveLink !== undefined) {
    designDraft.links.splice(Number(designRemoveLink), 1);
    return renderDesign();
  }
  const selected = draftNodes().find(r => r.id === designDraft.selected);
  if(designAction==="delete" && selected && !selected.locked){
    const binding=designBinding(selected).toLowerCase();
    if(draftNodes().some(r=>r.id!==selected.id && r.operation!=="Delete" &&
        designBinding(r).toLowerCase().startsWith(binding+"/"))){
      toast("Remove the child resources first.");
      return;
    }
    if(selected.referenceOnly)proposeReference(selected);
    const change=designDraft.changes.find(r=>r.id===designDraft.selected);
    change.operation="Delete";
    designDraft.links=designDraft.links.filter(l=>linkNode(l.source)?.id!==change.id && linkNode(l.target)?.id!==change.id);
    renderDesign();
    return;
  }
  if (path && selected) {
    const rows = selected.properties[path];
    if (designDeleteRow !== undefined) rows.splice(Number(designDeleteRow),1);
    else if (designAction === "addRow") {
      const properties = Object.fromEntries(tableSettings[path].fields.slice(1).map(([key,,value])=>
        [key, Array.isArray(value) ? value[0] : value]));
      rows.push({name: "",properties});
    }
    return renderDesignInspector();
  }
  if (designAction === "expand") {
    const expanded = D.classList.toggle("design-expanded");
    button.setAttribute("aria-label", expanded ? "Restore canvas" : "Expand canvas");
    return;
  }
  if (designAction === "connect") {
    designDraft.connecting = !designDraft.connecting;
    designDraft.start = null;
  }
  if (designAction === "zoomIn") designDraft.zoom = Math.min(1.6, designDraft.zoom + 0.2);
  if (designAction === "zoomOut") designDraft.zoom = Math.max(0.4, designDraft.zoom - 0.2);
  if (designAction === "edit" && selected?.referenceOnly) {
    proposeReference(selected);
    for (const link of designDraft.links) {
      for (const side of ["source", "target"]) if (link[side] === selected.id) link[side] = designDraft.selected;
    }
  }
  if (designAction === "remove" && selected) {
    if (designDraft.changes.some(r => r.parentId && findCanvasNode(r.parentId)?.id === selected.id)) {
      toast("Choose another parent for the child resources first.");
      return;
    }
    designDraft.links = designDraft.links.filter(l => linkNode(l.source)?.id !== selected.id && linkNode(l.target)?.id !== selected.id);
    designDraft.changes = designDraft.changes.filter(r => r.id !== selected.id);
    designDraft.selected = null;
  }
  if (designAction) renderDesign();
});

D.addEventListener("input", event => {
  const field = event.target;
  if (field.id === "designSearch") {
    for (const item of D.querySelectorAll("[data-design-add]")) {
      item.hidden = !(item.textContent.toLowerCase()+" "+(catalogAliases[item.dataset.designAdd] || "")).includes(field.value.trim().toLowerCase());
    }
    for (const group of D.querySelectorAll(".design-category")) group.hidden = !group.querySelector("button:not([hidden])");
  }
  if (!D.classList.contains("design-dialog")) return;
  const {designField, designSetting: setting, designLink, designRow, designTable: path, designCell} = field.dataset;
  const node = designDraft.changes.find(r => r.id === designDraft.selected);
  if (designField && node) {
    node[designField] = field.value;
    const active = $(".design-node[aria-pressed=true] strong", D);
    if (active && designField === "name") active.textContent = field.value;
    drawDesignLinks();
  }
  if (setting && node) {
    const old = node.properties[setting];
    node.properties[setting] = Array.isArray(old) ? field.value.split("\n").map(v => v.trim()).filter(Boolean) :
      typeof old === "boolean" ? field.value === "true" : field.type === "number" ? field.valueAsNumber : field.value;
  }
  if (designCell && node) {
    const row = node.properties[path][Number(designRow)];
    if (designCell === "name") row.name = field.value;
    else {
      row.properties ||= {};
      row.properties[designCell] = field.type === "number" ? field.valueAsNumber : field.value;
    }
  }
  if (designLink !== undefined) {
    designDraft.links[Number(designLink)].label = field.value;
    drawDesignLinks();
  }
});

D.addEventListener("change", event => {
  if (event.target.matches('.design-toolbar [name="unit"]')) designDraft.unit = event.target.value;
});

const designDragType = "application/x-atlas-resource";
D.addEventListener("dragstart", event => {
  const tile = event.target.closest("[data-design-add]");
  if (!tile || busy) return;
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(designDragType, tile.dataset.designAdd);
});
D.addEventListener("dragover", event => {
  if (event.target.closest("#designBoard") && event.dataTransfer.types.includes(designDragType) && !busy) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
});
D.addEventListener("drop", event => {
  const board = event.target.closest("#designBoard");
  const kind = event.dataTransfer.getData(designDragType);
  if (!board || !Object.hasOwn(S.catalog, kind) || busy) return;
  event.preventDefault();
  const rect = board.getBoundingClientRect(), scale = designDraft.zoom;
  addDesignResource(kind, {x: (event.clientX - rect.left) / scale - nodeWidth / 2, y: (event.clientY - rect.top) / scale - nodeHeight / 2});
});

D.addEventListener("pointerdown", event => {
  const element = event.target.closest("[data-design-node]");
  if (!element || event.button !== 0 || busy || designDraft.connecting) return;
  const node = designDraft.changes.find(r => r.id === element.dataset.designNode);
  if (!node) return;
  const x = event.clientX, y = event.clientY, ox = node.x, oy = node.y;
  let moved = false;
  element.setPointerCapture(event.pointerId);
  function move(e) {
    const dx = (e.clientX - x) / designDraft.zoom, dy = (e.clientY - y) / designDraft.zoom;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    node.x = ox + dx;
    node.y = oy + dy;
    constrainNode(node);
    element.style.left = `${node.x}px`;
    element.style.top = `${node.y}px`;
    drawDesignLinks();
  }
  element.addEventListener("pointermove", move);
  element.addEventListener("lostpointercapture", () => {
    element.removeEventListener("pointermove", move);
    if (moved) selectDesignNode(node.id);
  }, {once: true});
});

D.addEventListener("keydown", event => {
  const offsets = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
  const direction = offsets[event.key], id = event.target.dataset.designNode;
  if (!id || !direction || busy) return;
  const node = designDraft.changes.find(r => r.id === id);
  if (!node) return;
  event.preventDefault();
  node.x += direction[0] * 16;
  node.y += direction[1] * 16;
  constrainNode(node);
  event.target.style.left = `${node.x}px`;
  event.target.style.top = `${node.y}px`;
  drawDesignLinks();
});
