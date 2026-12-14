"""Read explicitly bound Azure resources through a locally authenticated Azure CLI."""
import json
import re
import shutil
import subprocess
from .domain import require, now
from .design import proposal_components, resource_kind


def collection_design(state):
    design=state["versions"][-1]
    resources={r["binding"].lower():dict(r,expected=dict(r["expected"])) for r in design["data"]["resources"]}
    for p in state["proposals"]:
        if p["version"]!=design["id"] or p["status"] not in ("Approved","Deployed"):
            continue
        for c in proposal_components(p):
            r=resources.setdefault(c["binding"].lower(),dict(binding=c["binding"],scope=c["scope"],type=c.get("type","Resource"),expected={}))
            for key,value in c["properties"].items():
                r["expected"].setdefault(key,value)
    return {**design["data"],"resources":list(resources.values())}


def collect(design):
    cli = shutil.which("az")
    require(cli, "Azure CLI is unavailable on the server. Import an inventory export or install and sign in to Azure CLI.", 422)
    observed_at = now().isoformat()
    result = dict(source="Azure CLI · bound resources", observedAt=observed_at, resources=[], coverage={}, errors=[],readBindings=[])
    intended={r.get("id"):r["binding"] for r in design["resources"] if r.get("id")}
    groups=set()
    for r in design["resources"]:
        scope, binding = r["scope"], r["binding"]
        # Azure CLI can be a Windows command wrapper. Allow only ARM ID characters.
        require(re.fullmatch(r"/subscriptions/[a-fA-F0-9-]{36}/[a-zA-Z0-9_./:-]+", binding, re.I), "Live collection needs a supported subscription resource ID for every binding.")
        result["coverage"].setdefault(scope, "complete")
        segments=binding.split("/")
        if scope in design.get("managedScopes",[]) and len(segments)>5 and segments[3].lower()=="resourcegroups":
            groups.add((scope,segments[2],segments[4]))
        try:
            command = ["resource", "show", "--ids", binding]
            if resource_kind(binding) == "group":
                command = ["group", "show", "--subscription", segments[2], "--name", segments[4]]
            call = subprocess.run([cli, *command, "--output", "json", "--only-show-errors"],
                                  capture_output=True, text=True, timeout=30, encoding="utf-8")
            if call.returncode:
                if "(ResourceNotFound)" in call.stderr or "(ResourceGroupNotFound)" in call.stderr:
                    result["readBindings"].append(binding)
                    continue
                raise ValueError("Read failed. Check Azure sign-in and resource permissions.")
            raw = json.loads(call.stdout)
            require(str(raw.get("id", "")).lower() == binding.lower(), "Azure returned a different resource ID.")
            props = {}
            for path in r["expected"]:
                value = raw
                for segment in path.split("."):
                    if not isinstance(value, dict) or segment not in value:
                        break
                    value = value[segment]
                else:
                    props[path] = value
            row = dict(binding=binding, scope=scope, properties=props)
            network=raw.get("properties",{})
            peers=network.get("virtualNetworkPeerings")
            if isinstance(peers,list):
                row["relatedBindings"]=[peer["properties"]["remoteVirtualNetwork"]["id"] for peer in peers
                                        if peer.get("properties",{}).get("remoteVirtualNetwork",{}).get("id")]
                intended_parent=intended.get(r.get("parent"))
                if intended_parent and intended_parent.lower() in (k.lower() for k in row["relatedBindings"]):
                    row["parentBinding"]=intended_parent
            if r.get("parentPath"):
                parent = raw
                for part in r["parentPath"].split("."):
                    if not isinstance(parent, dict) or part not in parent:
                        break
                    parent = parent[part]
                else:
                    if parent is None or isinstance(parent, str):
                        row["parentBinding"] = parent
            elif r["type"].lower() == "subnet" and "/subnets/" in binding.lower():
                row["parentBinding"] = binding.rsplit("/", 2)[0]
            result["resources"].append(row)
            result["readBindings"].append(binding)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            result["coverage"][scope] = "partial"
            result["errors"].append(dict(binding=binding, reason=str(error)[:250]))
    known={r["binding"].lower() for r in design["resources"]}
    for scope,subscription,group in sorted(groups):
        try:
            call=subprocess.run([cli,"resource","list","--subscription",subscription,"--resource-group",group,
                                 "--output","json","--only-show-errors"],capture_output=True,text=True,timeout=60,encoding="utf-8")
            require(call.returncode==0,"Resource group inventory unavailable.")
            items=json.loads(call.stdout)
            require(isinstance(items,list),"Expected a resource group inventory.")
            for item in items:
                rid=item["id"]
                if rid.lower() not in known:
                    result["resources"].append(dict(binding=rid,scope=scope,properties={"location":item.get("location"),"type":item.get("type")}))
                    known.add(rid.lower())
        except (KeyError,TypeError,ValueError,OSError,subprocess.TimeoutExpired) as error:
            result["coverage"][scope]="partial"
            result["errors"].append(dict(binding=group,reason=str(error)[:250]))
    return result
