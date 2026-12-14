"""Pure validation and projection functions for versioned landing-zone designs."""
from datetime import datetime, timedelta, timezone
from graphlib import TopologicalSorter, CycleError
import ipaddress
import re
from .icons import ICONS


class Problem(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(condition, message, status=400):
    if not condition:
        raise Problem(message, status)


def now():
    return datetime.now(timezone.utc)


def instant(value):
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        require(result.tzinfo is not None, "Include a timezone in the observation timestamp.")
        return result.astimezone(timezone.utc)
    except (TypeError, AttributeError, ValueError) as error:
        raise Problem("Use an ISO timestamp with a timezone.") from error


def string(value, label, limit=160):
    require(isinstance(value, str) and 0 < len(value.strip()) <= limit, f"Enter a valid {label} (up to {limit} characters).")
    return value.strip()


def records(rows, label):
    require(isinstance(rows, list) and 0 < len(rows) <= 500, f"Supply between 1 and 500 {label}.")
    indexed = {}
    for row in rows:
        require(isinstance(row, dict), f"Each item in {label} must be an object.")
        key = string(row.get("id"), "logical ID", 80)
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", key) and key not in indexed, "Use unique alphanumeric logical IDs.")
        indexed[key] = row
    return indexed


def blueprint(data):
    require(isinstance(data, dict), "Supply a blueprint object.")
    string(data.get("name"), "landing zone name")
    string(data.get("environment"), "environment")
    managed = data.get("managedScopes", [])
    require(isinstance(managed, list) and all(isinstance(s, str) for s in managed), "managedScopes must list fully managed scope names.")
    units = records(data.get("units"), "deployment units")
    resources = records(data.get("resources"), "resources")
    deps = {}
    for key, unit in units.items():
        string(unit.get("name"), "unit name")
        for field in ("team","reviewTeam","environment","deployment"):
            if field in unit:
                string(unit[field],field)
        links = unit.get("dependsOn", [])
        require(isinstance(links, list) and all(isinstance(v, str) and v in units for v in links), "A unit dependency is invalid.")
        deps[key] = links
        require(any(r.get("unit") == key for r in resources.values()), "Every unit needs at least one resource.")
    try:
        tuple(TopologicalSorter(deps).static_order())
    except CycleError as error:
        raise Problem("The deployment dependencies contain a cycle.") from error
    bindings = set()
    for resource in resources.values():
        for field in ("boundary","segment","relationship","iconId"):
            if field in resource:
                string(resource[field],field)
        if "iconId" in resource:
            require(resource["iconId"] in ICONS,"Choose an icon ID in the official Azure icon pack.")
        for field in ("name", "type", "scope", "binding", "unit"):
            string(resource.get(field), field, 1500 if field == "binding" else 160)
        require(resource["unit"] in units, "A resource refers to an unknown unit.")
        binding = resource["binding"].lower()
        require(binding not in bindings, "Each resource needs a unique binding.")
        bindings.add(binding)
        fields = resource.get("expected")
        require(isinstance(fields, dict), "Expected properties must be an object.")
        for path, value in fields.items():
            string(path, "property path", 300)
            if path.endswith(("addressPrefix", "addressPrefixes")):
                try:
                    if path.endswith("addressPrefixes"):
                        require(isinstance(value, list) and value, f"{path} needs an array of network prefixes.")
                    for prefix in value if isinstance(value, list) else [value]:
                        require(isinstance(prefix, str), "Use CIDR strings for network prefixes.")
                        ipaddress.ip_network(prefix, strict=True)
                except (ValueError, TypeError) as error:
                    raise Problem(f"Invalid network prefix on {resource['name']}.") from error
        parent = resource.get("parent")
        if "related" in resource:
            links=resource["related"]
            require(isinstance(links,list) and all(isinstance(k,str) and k in resources and k!=resource["id"] for k in links),"Invalid related resource ID.")
        require(parent is None or isinstance(parent, str) and parent in resources, "Unknown topology parent.")
        if "parentPath" in resource:
            string(resource["parentPath"], "parent property path")
    try:
        tuple(TopologicalSorter({k: [r["parent"]] if r.get("parent") else [] for k, r in resources.items()}).static_order())
    except CycleError as error:
        raise Problem("The topology contains a parent cycle.") from error
    domains = {}
    for r in resources.values():
        domain = r.get("routingDomain")
        if domain and r["type"].lower() == "virtual network":
            string(domain, "routing domain")
            networks = domains.setdefault(domain, [])
            for p in r["expected"].get("properties.addressSpace.addressPrefixes", []):
                net = ipaddress.ip_network(p)
                require(not any(net.overlaps(other) for other in networks if net.version == other.version),
                        f"Overlapping VNet address space in routing domain {domain}.")
                networks.append(net)
        if r["type"].lower() == "subnet" and r.get("parent"):
            ranges = resources[r["parent"]]["expected"].get("properties.addressSpace.addressPrefixes", [])
            subnet = r["expected"].get("properties.addressPrefix")
            if subnet and ranges:
                net = ipaddress.ip_network(subnet)
                require(any(net.version == parent.version and net.subnet_of(parent) for parent in map(ipaddress.ip_network, ranges)),
                        f"Subnet {r['name']} falls outside its parent VNet.")
    return data


def inventory(data):
    require(isinstance(data, dict), "Supply an inventory object.")
    string(data.get("source"), "inventory source")
    require(instant(data.get("observedAt")) <= now(), "An observation cannot be in the future.")
    coverage = data.get("coverage")
    require(isinstance(coverage, dict) and coverage and all(v in ("complete", "partial", "unreadable") for v in coverage.values()), "Declare coverage per scope as complete, partial or unreadable.")
    rows = data.get("resources")
    if "readBindings" in data:
        require(isinstance(data["readBindings"],list) and all(isinstance(b,str) for b in data["readBindings"]), "Invalid list of inventoried bindings.")
    require(isinstance(rows, list) and len(rows) <= 3000, "Supply a list of up to 3,000 observed resources.")
    seen = set()
    for row in rows:
        require(isinstance(row, dict), "Invalid observation.")
        binding = string(row.get("binding"), "resource binding", 1500).lower()
        require(binding not in seen and isinstance(row.get("scope"), str) and row["scope"] in coverage, "Duplicate binding or undeclared scope.")
        require(isinstance(row.get("properties"), dict), "Observed properties must be an object.")
        require(row.get("parentBinding") is None or isinstance(row["parentBinding"], str), "Invalid observed parent binding.")
        if "relatedBindings" in row:
            require(isinstance(row["relatedBindings"],list) and all(isinstance(k,str) for k in row["relatedBindings"]),"Invalid observed relationships.")
        seen.add(binding)
    return data


def evaluate(design, snapshot, at=None):
    at = at or now()
    fresh = timedelta(0) <= at - instant(snapshot["observedAt"]) <= timedelta(hours=24)
    actual = {r["binding"].lower(): r for r in snapshot["resources"]}
    bindings = {r["binding"].lower(): r["id"] for r in design["resources"]}
    desired = {r["id"]: r for r in design["resources"]}
    results = []
    for r in design["resources"]:
        observed = actual.get(r["binding"].lower())
        coverage = snapshot["coverage"].get(r["scope"], "unreadable")
        if observed and observed["scope"] != r["scope"]:
            observed = None
            coverage = "unreadable"
        checks = []
        if not fresh or coverage == "unreadable":
            status = "Unknown"
        elif observed is None:
            status = "Gap" if coverage == "complete" else "Unknown"
        else:
            for field, expected in r["expected"].items():
                props = observed["properties"]
                outcome = "Unknown" if field not in props else "Aligned" if expected == props[field] else "Drift"
                checks.append(dict(field=field, expected=expected, actual=props.get(field), status=outcome))
            if r.get("parent"):
                parent_binding = desired[r["parent"]]["binding"]
                observed_parent = observed.get("parentBinding")
                outcome = "Unknown" if "parentBinding" not in observed else "Aligned" if (observed_parent or "").lower() == parent_binding.lower() else "Drift"
                checks.append(dict(field="Topology parent", expected=parent_binding, actual=observed_parent, status=outcome))
            outcomes = {c["status"] for c in checks}
            if "related" in r:
                wanted=sorted({desired[k]["binding"].lower() for k in r["related"]})
                found=sorted({k.lower() for k in observed.get("relatedBindings",[])})
                outcome="Unknown" if "relatedBindings" not in observed else "Aligned" if wanted==found else "Drift"
                checks.append(dict(field="Related resources",expected=wanted,actual=found,status=outcome))
                outcomes.add(outcome)
            status = "Drift" if "Drift" in outcomes else "Unknown" if "Unknown" in outcomes else "Aligned"
        results.append({**r, "status":status, "checks":checks, "observed":observed is not None,
                        "actualParent":bindings.get(((observed or {}).get("parentBinding") or "").lower()),
                        "coverage":coverage, "fresh":fresh, "actual":observed and observed["properties"]})
    for key, r in actual.items():
        if key not in bindings and r["scope"] in design.get("managedScopes", []):
            results.append(dict(id="observed:"+key, name=r["binding"].rsplit("/",1)[-1], type="Inventory resource",
                                binding=r["binding"], scope=r["scope"], unit=None, parent=None, expected={}, checks=[],
                                status="Unexpected" if fresh and snapshot["coverage"][r["scope"]]!="unreadable" else "Unknown",
                                actualParent=bindings.get((r.get("parentBinding") or "").lower()), observed=True,
                                coverage=snapshot["coverage"][r["scope"]], fresh=fresh, actual=r["properties"]))
    return results


def project(state, at=None):
    base = state["versions"][-1]
    snap = state["snapshots"][-1]
    resources = evaluate(base["data"], snap["data"], at)
    units = []
    for unit in base["data"]["units"]:
        members = [r for r in resources if r["unit"] == unit["id"]]
        claims = [p for p in state["proposals"] if p["version"] == base["id"] and p.get("deployedAt")
                  and (p["unit"] == unit["id"] or any(c["unit"] == unit["id"] for c in p.get("components", [])))]
        deployed = max((p["deployedAt"] for p in claims), default=None)
        aligned = sum(r["status"] == "Aligned" for r in members)
        units.append({**unit, "aligned":aligned, "total":len(members),
                      "team":state.get("teams",{}).get(unit["id"],unit.get("team","Unassigned")),
                      "deployedAt":deployed, "owner":state["owners"].get(unit["id"], "Unassigned"),
                      "blocker":state["blockers"].get(unit["id"], "")})
    outcomes = []
    for resource in resources:
        if resource["checks"]:
            outcomes.extend(c["status"] for c in resource["checks"])
        else:
            outcomes.append(resource["status"])
    coverage = dict(conclusive=sum(result != "Unknown" for result in outcomes), applicable=len(outcomes))
    creation = creation_queue(state, base, snap, at or now())
    from .operations import rollout
    operations = rollout(state, base, snap, resources, units, at or now())
    for unit in units:
        planned=[r for r in operations if r["planned"] and r["unit"]==unit["id"]]
        unit["verified"]=bool(planned and all(r["verified"] for r in planned))
    verified_ids={u["id"] for u in units if u["verified"]}
    for unit in units:
        unit["waiting"]=[dep for dep in unit.get("dependsOn",[]) if dep not in verified_ids]
    return dict(units=units, resources=resources, rollout=operations, creation=creation, version=base["id"], snapshot=snap["id"],
                ruleVersion="1", coverage=coverage, observedAt=snap["data"]["observedAt"])


def creation_queue(state, base, latest, at):
    """Report approved creates until inventory establishes presence. Preserve legacy approval records."""
    rows = []
    baseline_bindings = {r["binding"].lower() for r in base["data"]["resources"]}
    snapshots = state["snapshots"]
    index = {}
    def has_component(snapshot, scope, key):
        if snapshot["id"] not in index:
            index[snapshot["id"]] = {(r["scope"], r["binding"].lower()) for r in snapshot["data"]["resources"]}
        return (scope, key) in index[snapshot["id"]]
    from .design import proposal_components
    proposals = ((p, c) for p in state["proposals"] for c in
                 (proposal_components(p) or ([] if "components" in p else [None])))
    for p, target in proposals:
        if p["version"] != base["id"] or p["status"] not in ("Approved", "Deployed"):
            continue
        if not target:
            if p["status"] == "Approved":
                rows.append(dict(proposal=p["id"], evidence="Component unspecified"))
            continue
        if target["operation"] != "Create":
            continue
        key, scope = target["binding"].lower(), target["scope"]
        decision = instant(p["decisionAt"])
        observed_since_approval = any(
            instant(item["data"]["observedAt"]) >= decision
            and item["data"]["coverage"].get(scope, "unreadable") != "unreadable"
            and has_component(item, scope, key)
            for item in reversed(snapshots)
        )
        if observed_since_approval:
            continue
        data = latest["data"]
        observed = instant(data["observedAt"])
        fresh = timedelta(0) <= at - observed <= timedelta(hours=24)
        coverage = data["coverage"].get(scope, "unreadable")
        if fresh and coverage != "unreadable" and has_component(latest, scope, key):
            continue
        covers_binding = key in baseline_bindings or key in (b.lower() for b in data.get("readBindings",[])) or (
            scope in base["data"].get("managedScopes", []) and data["source"] != "Azure CLI · bound resources"
        )
        after_claim = not p.get("deployedAt") or observed >= instant(p["deployedAt"])
        absent = fresh and coverage == "complete" and covers_binding and after_claim
        evidence = "Absent at last sync" if absent else "Awaiting evidence"
        rows.append(dict(proposal=p["id"], evidence=evidence, **({"component": target["id"]} if "id" in target else {})))
    return rows
