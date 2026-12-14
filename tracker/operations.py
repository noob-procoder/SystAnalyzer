"""Resource-level rollout and ownership projection shared by the canvas and work queues."""
from collections import defaultdict
from datetime import timedelta
from .domain import instant
from .icons import icon_for
from .design import proposal_components


def arm_kind(binding):
    parts = binding.lower().split("/providers/")[-1].split("/")
    return "/".join(parts[:1]+parts[1::2]) if len(parts) >= 3 else "Resource"


def rollout(state, base, snapshot, compared, units, at):
    design, inventory = base["data"], snapshot["data"]
    when = inventory["observedAt"]
    fresh = timedelta(0) <= at - instant(when) <= timedelta(hours=24)
    observed = {(r["scope"],r["binding"].lower()):r for r in inventory["resources"]}
    rows, history = {}, defaultdict(list)
    unit_map = {u["id"]:u for u in units}
    for resource in compared:
        rows[resource["scope"],resource["binding"].lower()] = dict(resource, planned=bool(resource["unit"]))
    for key, obs in observed.items():
        if key not in rows:
            rows[key] = dict(id="inventory:"+obs["scope"]+":"+key[1], name=obs["binding"].split("/")[-1],
                             scope=key[0], binding=obs["binding"], unit=None, planned=False, expected={},
                             type=arm_kind(obs["binding"]), status="Outside baseline", checks=[])
    for p in state["proposals"]:
        if p["version"] != base["id"]:
            continue
        components = proposal_components(p)
        if not components and "components" not in p:
            for key, row in rows.items():
                if row["unit"] == p["unit"]:
                    history[key].append(p)
            continue
        for c in components:
            key = (c["scope"],c["binding"].lower())
            if p["status"] != "Rejected" and (key not in rows or not rows[key]["planned"]):
                ident = rows.get(key, {}).get("id") or "proposal:" + str(p["id"])
                if "id" in c and key not in rows:
                    ident += ":" + c["id"]
                rows[key] = dict(id=ident, name=c["name"], binding=c["binding"], scope=c["scope"],
                                 type=c.get("type",arm_kind(c["binding"])), unit=c.get("unit",p["unit"]), planned=True,
                                 expected=c["properties"], status="Proposed addition", checks=[],
                                 proposedParent=c.get("parentBinding"))
            history[key].append({**p,"component":c})
    by_binding = {r["binding"].lower(): r for r in rows.values()}
    for r in rows.values():
        parent = by_binding.get((r.pop("proposedParent", None) or "").lower())
        if parent:
            r["parent"] = parent["id"]
    for key, r in rows.items():
        obs = observed.get(key)
        work = history[key]
        active = next((p for p in reversed(work) if p["status"]!="Rejected"), {})
        unit = unit_map.get(r["unit"], {})
        scope = inventory["coverage"].get(r["scope"],"unreadable")
        actual = obs["properties"] if obs else {}
        r["iconId"]=icon_for(r,arm_kind(r["binding"]))
        if r["status"] == "Proposed addition":
            if not fresh or scope=="unreadable":
                r["status"]="Unknown"
            elif obs is None:
                covered=(r["binding"].lower() in (b.lower() for b in inventory.get("readBindings",[])) or
                         r["scope"] in design.get("managedScopes",[]) and inventory["source"]!="Azure CLI · bound resources")
                r["status"]="Gap" if scope=="complete" and covered else "Unknown"
            elif any(k in actual and actual[k]!=v for k,v in r["expected"].items()):
                r["status"]="Drift"
            else:
                r["status"]="Aligned" if all(k in actual for k in r["expected"]) else "Unknown"
        last_job = next((p for p in reversed(work) if p.get("deployedAt")), {})
        verified = bool(r["status"]=="Aligned" and obs and fresh and scope!="unreadable")
        if last_job:
            required = last_job.get("component",{}).get("properties",{})
            if "components" in last_job:
                required = {**r["expected"], **required}
                verified = bool(obs and fresh and scope!="unreadable")
            verified = verified and instant(when)>instant(last_job["deployedAt"]) and all(k in actual and actual[k]==v for k,v in required.items())
            if last_job.get("component", {}).get("operation") == "Delete":
                covered = (r["binding"].lower() in [b.lower() for b in inventory.get("readBindings", [])]
                           or r["scope"] in design.get("managedScopes", []))
                verified = bool(not obs and fresh and scope == "complete" and covered
                                and instant(when) > instant(last_job["deployedAt"]))
        job = active.get("jobState")
        workflow = active.get("status")
        if workflow in ("Approved","Pending validation","Proposed"):
            if active.get("component", {}).get("operation") == "Delete":
                verified = False
            proposed=active.get("component",{}).get("properties",{})
            if any(k not in actual or actual[k]!=v for k,v in proposed.items()) or job in ("Deploying","Failed"):
                verified=False
        if workflow=="Approved" and job in ("Deploying","Failed"):
            stage=job
        elif workflow=="Approved":
            stage="Queued"
        elif workflow=="Pending validation":
            stage="Awaiting review"
        elif workflow=="Proposed":
            stage="Planned"
        elif workflow=="Deployed" and not verified:
            stage="Awaiting verification"
        else:
            stage="Deployed" if obs else "Planned"
        parts=r["binding"].split("/")
        subscription = parts[2] if len(parts)>2 and parts[1].lower()=="subscriptions" else r["scope"]
        times=[base["time"]]+([when] if obs else [])
        times.extend(v for p in work for k,v in p.items() if k in ("created","submittedAt","decisionAt","jobAt","deployedAt") and v)
        times.extend(e["time"] for e in state["events"] if unit and e.get("unit")==unit["id"])
        r.update(stage=stage, verified=verified, observed=bool(obs), actual=actual if obs else None,
                 observedParent=(obs or {}).get("parentBinding"), observedLinks=(obs or {}).get("relatedBindings",[]), coverage=scope, fresh=fresh,
                 deployment=unit.get("deployment",unit.get("name","Discovered resources")),
                 environment=unit.get("environment",design["environment"]), subscription=subscription,
                 team=unit.get("team","Unassigned"), owner=unit.get("owner","Unassigned"), updated=max(times,key=instant),
                 proposals=[p["id"] for p in work], activeStep=active.get("id"), prerequisites=unit.get("dependsOn",[]),
                 reviewTeam=active.get("component",{}).get("team",unit.get("reviewTeam",unit.get("team","Unassigned"))),
                 blocker=unit.get("blocker",""))
    members=defaultdict(list)
    for r in rows.values():
        members[r["unit"]].append(r)
    for r in rows.values():
        r["waitingOn"]=[d["id"] for dep in r["prerequisites"] for d in members[dep] if not d["verified"]]
        if (r["waitingOn"] or r["blocker"]) and r["stage"] in ("Queued","Planned","Awaiting review"):
            r["stage"]="Blocked"
    return list(rows.values())
