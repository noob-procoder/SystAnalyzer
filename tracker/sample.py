from copy import deepcopy
from datetime import timedelta
from .domain import now

PEOPLE = {"Maya Chen": "Engineer", "Alex Morgan": "Validator", "Jordan Lee": "Project manager", "Sam Patel": "Viewer",
          "Priya Rao": "Validator", "Elena Ruiz": "Validator"}
DEMO_REVIEWERS = {"Cloud Networking": "Alex Morgan", "Cloud Infrastructure": "Priya Rao", "Cloud Security": "Elena Ruiz"}


def initial():
    start = now()
    def stamp(minutes):
        return (start - timedelta(minutes=minutes)).isoformat()
    prefix = "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-platform/providers/"
    specs = [
        ("hub", "Hub network", "Hub connectivity", "Virtual network", "Microsoft.Network/virtualNetworks/vnet-hub", None, {"properties.addressSpace.addressPrefixes": ["10.0.0.0/16"]}),
        ("firewall", "Azure Firewall", "Network security", "Firewall", "Microsoft.Network/azureFirewalls/afw-hub", "hub", {"location": "eastus"}),
        ("dns", "Private DNS", "Name resolution", "Private DNS zone", "Microsoft.Network/privateDnsZones/internal.cloud", "hub", {"location": "global"}),
        ("spoke", "Workload spoke", "Workload networking", "Virtual network", "Microsoft.Network/virtualNetworks/vnet-app", "hub", {"properties.addressSpace.addressPrefixes": ["10.20.0.0/16"]}),
        ("route", "Route table", "Traffic routing", "Route table", "Microsoft.Network/routeTables/rt-app", "spoke", {"properties.disableBgpRoutePropagation": True}),
        ("logs", "Log Analytics", "Platform monitoring", "Workspace", "Microsoft.OperationalInsights/workspaces/log-platform", "hub", {"properties.retentionInDays": 30}),
    ]
    design = dict(name="Platform landing zone", environment="Production", managedScopes=["Platform"], units=[], resources=[])
    for key, name, unit, kind, path, parent, fields in specs:
        design["units"].append(dict(id=key, name=unit, dependsOn=[parent] if parent else []))
        design["resources"].append(dict(id=key, name=name, type=kind, unit=key, scope="Platform", binding=prefix+path, parent=parent, expected=fields))
    snapshot = dict(source="Sample inventory export", observedAt=stamp(8), coverage={"Platform":"complete"}, resources=[])
    proposals = []
    for r in design["resources"]:
        if r["id"] == "logs":
            continue
        props = deepcopy(r["expected"])
        if r["id"] == "route":
            props["properties.disableBgpRoutePropagation"] = False
        parent = next((n["binding"] for n in design["resources"] if n["id"] == r["parent"]), None)
        snapshot["resources"].append(dict(binding=r["binding"], scope=r["scope"], properties=props, parentBinding=parent))
        proposals.append(dict(id=len(proposals)+1, unit=r["unit"], title="Deploy " + r["name"], author="Maya Chen",
                              evidence="Platform build record", version=1, snapshot=1, status="Deployed", created=stamp(160),
                              reviewer="Alex Morgan", rationale="Approved rollout scope", submittedAt=stamp(134),
                              decisionAt=stamp(132), decisionSnapshot=1, deployedAt=stamp(130),
                              delivery="platform-build-041", attachment=None))
    proposals.append(dict(id=6, unit="logs", title="Provision the monitoring workspace", author="Maya Chen",
                          evidence="Monitoring baseline requires 30-day retention.", version=1, snapshot=2, status="Pending validation",
                          created=stamp(5), attachment=None))
    previous = deepcopy(snapshot)
    previous["observedAt"] = stamp(135)
    state = dict(rev=1, versions=[dict(id=1, data=design, actor="Alex Morgan", time=stamp(200))],
                 snapshots=[dict(id=1, data=previous), dict(id=2, data=snapshot)], proposals=proposals,
                 draft=None, owners={r["id"]: "Maya Chen" for r in design["resources"]}, blockers={},
                 events=[], files={})
    for when, actor, action, detail in [
        (200,"Alex Morgan","Baseline published","Platform landing zone · v1"),
        (130,"Maya Chen","Deployment recorded","Platform rollout · platform-build-041"),
        (8,"Maya Chen","Inventory synced","Sample inventory export · 5 resources"),
        (5,"Maya Chen","Proposal submitted","Provision the monitoring workspace")]:
        state["events"].append(dict(id=len(state["events"])+1, time=stamp(when), actor=actor, action=action, detail=detail))
    teams = {"hub":"Cloud Networking","firewall":"Cloud Security","dns":"Cloud Networking",
             "spoke":"Cloud Networking","route":"Cloud Networking","logs":"Cloud Infrastructure"}
    for unit in design["units"]:
        unit.update(team=teams[unit["id"]], deployment="Platform foundation")
    for resource in design["resources"]:
        resource["boundary"] = "Connectivity hub" if resource["id"] in ("hub","dns","firewall") else "Workload spoke" if resource["id"] in ("spoke","route") else "Platform services"
    for item in state["snapshots"]:
        for row in item["data"]["resources"]:
            row["boundary"]=next(r["boundary"] for r in design["resources"] if r["binding"]==row["binding"])
    specs = [
        ("subnet","Integration subnet","Subnet","Microsoft.Network/virtualNetworks/vnet-app/subnets/integration","spoke",
         "Cloud Networking",["spoke"],{"properties.addressPrefix":"10.20.1.0/24"},"Workload spoke"),
        ("policy","Egress firewall policy","Firewall policy","Microsoft.Network/firewallPolicies/orders-egress","firewall",
         "Cloud Security",["firewall"],{"properties.threatIntelMode":"Alert"},"Connectivity hub"),
        ("api","Orders API","App Service","Microsoft.Web/sites/orders-api","subnet",
         "Cloud Infrastructure",["subnet","policy"],{"properties.httpsOnly":True},"Workload spoke"),
        ("vault","Orders key vault","Key Vault","Microsoft.KeyVault/vaults/kv-orders",None,
         "Cloud Infrastructure",[],{"properties.enableRbacAuthorization":True},"Platform services")
    ]
    for key,name,kind,path,parent,team,deps,props,boundary in specs:
        design["units"].insert(-1,dict(id=key,name=name,team=team,dependsOn=deps,deployment="Orders rollout"))
        r=dict(id=key,name=name,type=kind,unit=key,scope="Platform",binding=prefix+path,parent=parent,expected=props,boundary=boundary)
        design["resources"].insert(-1,r)
        state["owners"][key]={"Cloud Networking":"Ravi Shah","Cloud Security":"Elena Ruiz","Cloud Infrastructure":"Maya Chen"}[team]
        if key in ("policy","subnet"):
            p=dict(id=len(proposals)+1,unit=key,title="Provision "+name,author=state["owners"][key],version=1,snapshot=2,
                   created=stamp(6),submittedAt=stamp(5),status="Pending validation",evidence="Orders private application rollout",
                   component=dict(operation="Create",binding=r["binding"],scope=r["scope"],name=name,properties=props))
            if key=="subnet":
                p.update(status="Approved",reviewer="Alex Morgan",rationale="Address range reserved",decisionAt=stamp(3),decisionSnapshot=2)
            proposals.append(p)
    state["sample"]=True
    # Give the sample real ARM hierarchy while keeping all inventory explicitly simulated.
    bindings={}
    for r in design["resources"]:
        group={"Connectivity hub":"rg-connectivity","Workload spoke":"rg-orders-network","Platform services":"rg-services"}[r["boundary"]]
        before=r["binding"]
        r["binding"]=before.replace("rg-platform",group)
        bindings[before]=r["binding"]
        if r["id"]=="spoke":
            r["relationship"]="VNet peering"
        if r["id"] in ("api","subnet"):
            r["segment"]="Application integration"
        if r["id"]=="api":
            r["relationship"]="VNet integration"
            r["parentPath"]="properties.virtualNetworkSubnetId"
    for item in state["snapshots"]:
        for r in item["data"]["resources"]:
            r["binding"]=bindings[r["binding"]]
            r["parentBinding"]=bindings.get(r["parentBinding"])
            if "/vnet-app" in r["binding"]:
                r["relationship"]="VNet peering"
    for p in proposals:
        if "component" in p:
            p["component"]["binding"]=bindings[p["component"]["binding"]]
    return state
