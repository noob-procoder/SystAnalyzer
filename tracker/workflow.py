from base64 import b64decode
from hashlib import sha256
from pathlib import PurePath
from .domain import blueprint, inventory, instant, now, project, require, string
from .design import REVIEW_TEAMS, design_changes, proposal_components


def proposed_component(value, design, unit):
    require(isinstance(value, dict), "Supply a proposed component.")
    operation = value.get("operation")
    require(operation in ("Create", "Update"), "Choose Create or Update.")
    properties = value.get("properties")
    require(isinstance(properties, dict), "Proposed settings must be a JSON object.")
    binding = string(value.get("binding"), "resource binding", 1500)
    resource = next((r for r in design["resources"] if r["binding"].lower() == binding.lower()), None)
    if resource:
        require(resource["unit"] == unit, "Choose a component from the selected unit.")
        name, scope, binding = resource["name"], resource["scope"], resource["binding"]
    else:
        name = string(value.get("name"), "component name")
        scope = string(value.get("scope"), "inventory scope")
    return dict(name=name, scope=scope, binding=binding, operation=operation, properties=properties)


def change(s, cmd, body, actor, role, people=None):
    t = now().isoformat()
    base = s["versions"][-1]
    snap = s["snapshots"][-1]
    def permit(*roles):
        require(role in roles, "Your workspace role cannot perform this action.", 403)
    def note(action, detail, **refs):
        s["events"].append(dict(id=len(s["events"])+1, time=t, actor=actor, action=action, detail=detail, **refs))
    def unit_for(key):
        unit = next((u for u in base["data"]["units"] if u["id"] == key), None)
        require(unit, "Select a unit in the current baseline.")
        return unit
    def ready_for_batch(proposal):
        units = {proposal["unit"], *(c["unit"] for c in proposal["components"])}
        others = {**s, "proposals": [p for p in s["proposals"] if p is not proposal]}
        require(all(not u["blocker"] and not (set(u["waiting"]) - units)
                    for u in project(others)["units"] if u["id"] in units),
                "Resolve blocking prerequisites for the affected deployment units first.", 409)
    if cmd == "draft":
        permit("Engineer", "Validator")
        data = blueprint(body.get("data"))
        s["draft"] = dict(data=data, author=actor, time=t)
        note("Blueprint drafted", data["name"])
    elif cmd == "publish":
        permit("Validator")
        draft = s["draft"]
        require(draft, "There is no draft to publish.")
        require(draft["author"] != actor, "A different reviewer must publish this draft.", 403)
        item = dict(id=base["id"]+1, data=draft["data"], actor=actor, time=t)
        s["versions"].append(item)
        s["draft"] = None
        note("Baseline published", item["data"]["name"], version=item["id"])
    elif cmd == "inventory":
        permit("Engineer", "Validator")
        data = inventory(body.get("data"))
        require(instant(data["observedAt"]) > instant(snap["data"]["observedAt"]), "Use an observation newer than the current snapshot.", 409)
        s["snapshots"].append(dict(id=snap["id"]+1, data=data))
        note("Inventory synced", f"{data['source']} · {len(data['resources'])} resources", snapshot=snap["id"]+1, version=base["id"])
    elif cmd == "reviewers":
        permit("Project manager")
        assignments = body.get("assignments")
        require(isinstance(assignments, dict) and set(assignments) == set(REVIEW_TEAMS), "Choose a reviewer for each team.")
        require(all(isinstance(name, str) and (not name or (people or {}).get(name) == "Validator")
                    for name in assignments.values()), "Choose registered validator accounts.")
        s["reviewers"] = {team: name for team, name in assignments.items() if name}
        note("Team reviewers updated", ", ".join(f"{team} · {name or 'Unassigned'}" for team, name in assignments.items()))
    elif cmd == "propose":
        permit("Engineer", "Validator")
        unit = unit_for(body.get("unit"))
        title = string(body.get("title"), "step title")
        evidence = string(body.get("evidence"), "evidence or change description", 8000)
        file_ref = None
        if body.get("attachment"):
            file = body["attachment"]
            require(isinstance(file, dict), "Invalid attachment.")
            name = PurePath(string(file.get("name"), "file name")).name
            try:
                content = b64decode(file.get("data", ""), validate=True)
            except (ValueError, TypeError) as error:
                raise ValueError("Invalid attachment encoding.") from error
            require(0 < len(content) <= 512000, "Attachments must be between 1 byte and 500 KB.")
            digest = sha256(content).hexdigest()
            s["files"][digest] = file["data"]
            file_ref = dict(name=name, digest=digest)
        p = dict(id=len(s["proposals"])+1, unit=unit["id"], title=title, evidence=evidence, attachment=file_ref,
                 status="Proposed", version=base["id"], snapshot=snap["id"], author=actor, created=t)
        if "component" in body:
            p["component"] = proposed_component(body["component"], base["data"], unit["id"])
        if "components" in body:
            require("component" not in body, "Send one proposal format.")
            components, links = design_changes(body, s, unit)
            active_bindings = {c["binding"].lower() for q in s["proposals"]
                               if q["version"] == base["id"] and q["status"] in ("Pending validation", "Approved")
                               for c in proposal_components(q)}
            require(not active_bindings.intersection(c["binding"].lower() for c in components),
                    "A resource already has a submitted or approved change. Open that change before proposing another.", 409)
            teams = {item["team"] for item in components + links}
            p.update(components=components, links=links, reviews={team: {"status": "Pending validation"}
                     for team in REVIEW_TEAMS if team in teams}, status="Pending validation", submittedAt=t)
        if body.get("revises"):
            old = next((p for p in s["proposals"] if p["id"] == body["revises"]), None)
            require(old and old["status"] == "Rejected" and old["unit"] == unit["id"], "Only a rejected step for this unit can be revised.")
            p["revises"] = old["id"]
        s["proposals"].append(p)
        note("Proposal submitted" if "components" in p else "Step proposed", title, proposal=p["id"], version=base["id"], snapshot=snap["id"])
    elif cmd in ("submit", "decide", "deploy", "job"):
        p = next((p for p in s["proposals"] if p["id"] == body.get("id")), None)
        require(p, "Step not found.", 404)
        require(p["version"] == base["id"], "Create a new proposal against the current baseline.", 409)
        if cmd == "submit":
            permit("Engineer", "Validator")
            require(actor == p["author"] and p["status"] == "Proposed", "Only the author can submit a proposed step.", 409)
            p.update(status="Pending validation", snapshot=snap["id"], submittedAt=t)
            action = "Proposal submitted"
        elif cmd == "decide":
            permit("Validator")
            require(actor != p["author"], "Independent review is required.", 403)
            require(p["status"] == "Pending validation", "This step has already left the review queue.", 409)
            decision = body.get("decision")
            require(decision in ("Approved", "Rejected"), "Select an approval decision.")
            rationale = string(body.get("rationale"), "review rationale", 2000)
            if "reviews" in p:
                team = body.get("team")
                require(isinstance(team, str) and team in p["reviews"], "Choose a review team for this proposal.")
                require(s.get("reviewers", {}).get(team) == actor, "Only the assigned team validator can decide this review.", 403)
                review = p["reviews"][team]
                require(review["status"] == "Pending validation", "This team has already recorded a decision.", 409)
                last = all(item["status"] == "Approved" for key, item in p["reviews"].items() if key != team)
                if decision == "Approved" and last:
                    ready_for_batch(p)
                review.update(status=decision, reviewer=actor, rationale=rationale, decisionAt=t, decisionSnapshot=snap["id"])
                if decision == "Rejected" or last:
                    p.update(status=decision, reviewer=actor, rationale=rationale, decisionAt=t, decisionSnapshot=snap["id"])
                note(f"{team} · {decision}", p["title"], proposal=p["id"], version=p["version"], snapshot=snap["id"])
                s["rev"] += 1
                return
            if decision == "Approved":
                unit = next(u for u in project(s)["units"] if u["id"] == p["unit"])
                require(not unit["waiting"] and not unit["blocker"], "Resolve this unit's blocking prerequisites first.", 409)
                require(not any(q["unit"] == p["unit"] and q["version"] == p["version"] and q["status"] == "Approved" for q in s["proposals"]), "Another approved rollout is open for this unit.", 409)
            p.update(status=decision, reviewer=actor, rationale=rationale,
                     decisionAt=t, decisionSnapshot=snap["id"])
            action = "Step " + decision.lower()
        elif cmd == "job":
            permit("Engineer")
            require(p["status"]=="Approved", "A deployment job needs an approved step.",409)
            stage=body.get("stage")
            require(stage in ("Deploying","Failed"), "Choose a job outcome.")
            require(stage!=p.get("jobState"), "This job already has that state.",409)
            if stage=="Deploying":
                if "components" in p:
                    ready_for_batch(p)
                else:
                    unit=next(u for u in project(s)["units"] if u["id"]==p["unit"])
                    require(not unit["waiting"] and not unit["blocker"],"Resolve the current blockers before starting a job.",409)
            p.update(jobState=stage,jobAt=t,delivery=string(body.get("delivery"),"job reference",500))
            action="Job started" if stage=="Deploying" else "Job failed"
        else:
            permit("Engineer")
            require(p["status"] == "Approved", "Deployment requires an approved step.", 409)
            p.update(status="Deployed", jobState="Succeeded", delivery=string(body.get("delivery"), "deployment reference", 500), deployedAt=t)
            action = "Deployment recorded"
        note(action, p["title"], proposal=p["id"], version=p["version"], snapshot=snap["id"])
    elif cmd in ("assign", "comment", "blocker"):
        permit("Engineer", "Project manager", "Validator")
        unit = unit_for(body.get("unit"))
        if cmd == "assign":
            value = string(body.get("owner"), "owner")
            s["owners"][unit["id"]] = value
            if "team" in body:
                team=string(body["team"],"owning team")
                s.setdefault("teams",{})[unit["id"]]=team
                value=f"{value} · {team}"
        elif cmd == "comment":
            value = string(body.get("text"), "comment", 3000)
        else:
            value = body.get("text", "")
            require(isinstance(value, str) and len(value) <= 2000, "Invalid blocker.")
            s["blockers"][unit["id"]] = value.strip()
        note({"assign":"Owner assigned", "comment":"Comment added", "blocker":"Blocker updated"}[cmd],
             unit["name"] + " · " + (value or "Cleared"), unit=unit["id"])
    else:
        require(False, "Unknown action.", 404)
    s["rev"] += 1
