import base64
from contextlib import closing
from datetime import timedelta
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from app import Handler, ThreadingHTTPServer, db, initialize, password_hash, scheduled_collection
from tracker import azure
from tracker.domain import Problem, blueprint, evaluate, now, project
from tracker.sample import initial


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self.state = initial()
        self.design = self.state["versions"][-1]["data"]
        self.snap = self.state["snapshots"][-1]["data"]

    def test_scope_freshness_and_topology(self):
        self.assertEqual(sum(u["verified"] for u in project(self.state)["units"]), 4)
        self.snap["coverage"]["Platform"] = "partial"
        self.assertEqual(evaluate(self.design,self.snap)[-1]["status"], "Unknown")
        self.snap["resources"][1]["parentBinding"] = self.design["resources"][3]["binding"]
        firewall = evaluate(self.design,self.snap)[1]
        self.assertEqual((firewall["status"],firewall["actualParent"]), ("Drift","spoke"))
        self.snap["resources"].append(dict(scope="Platform",binding="extra",properties={}))
        self.assertEqual(evaluate(self.design,self.snap)[-1]["status"], "Unexpected")
        self.assertEqual({r["status"] for r in evaluate(self.design,self.snap,now()+timedelta(days=2))},{"Unknown"})

    def test_invalid_baselines(self):
        self.design["units"][0]["dependsOn"] = ["spoke"]
        with self.assertRaisesRegex(Problem,"cycle"):
            blueprint(self.design)
        self.design["units"][0]["dependsOn"] = []
        hub, spoke = self.design["resources"][0], self.design["resources"][3]
        for r in (hub,spoke):
            r.update(routingDomain="corp",expected={"properties.addressSpace.addressPrefixes":["10.0.0.0/16"]})
        with self.assertRaisesRegex(Problem,"Overlapping"):
            blueprint(self.design)

    def test_cross_team_release_and_stale_evidence(self):
        from tracker.workflow import change
        def resources(at=None):
            return {r["id"]:r for r in project(self.state,at)["rollout"]}
        initial_rows=resources()
        self.assertTrue(initial_rows["hub"]["verified"])
        self.assertEqual(set(initial_rows["api"]["waitingOn"]),{"subnet","policy"})
        self.assertEqual(initial_rows["vault"]["stage"],"Planned")
        for key in ("subnet","policy"):
            step=next(p for p in self.state["proposals"] if p["unit"]==key)
            if key=="policy":
                change(self.state,"decide",dict(id=step["id"],decision="Approved",rationale="Egress reviewed"),"Alex Morgan","Validator")
            change(self.state,"job",dict(id=step["id"],stage="Deploying",delivery=key+"-job"),"Maya Chen","Engineer")
            self.assertEqual(resources()[key]["stage"],"Deploying")
            change(self.state,"deploy",dict(id=step["id"],delivery=key+"-run"),"Maya Chen","Engineer")
            self.assertEqual(resources()[key]["stage"],"Awaiting verification")
            self.assertIn(key,resources()["api"]["waitingOn"])
            result=resources()[key]
            parent=resources()[result["parent"]]
            data={**self.snap,"observedAt":now().isoformat(),"resources":list(self.state["snapshots"][-1]["data"]["resources"])}
            data["resources"].append(dict(scope=result["scope"],binding=result["binding"],properties=result["expected"],parentBinding=parent["binding"]))
            change(self.state,"inventory",dict(data=data),"Maya Chen","Engineer")
            self.assertTrue(resources()[key]["verified"])
        self.assertEqual(resources()["api"]["stage"],"Planned")
        self.assertFalse(resources(now()+timedelta(days=2))["subnet"]["verified"])
        self.assertEqual(resources(now()+timedelta(days=2))["api"]["stage"],"Blocked")

    def test_azure_partial_read(self):
        r = self.design["resources"][0]
        with patch.object(azure.shutil,"which",return_value="az"), patch.object(azure.subprocess,"run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = json.dumps(dict(id=r["binding"],properties=dict(addressSpace=dict(addressPrefixes=["10.0.0.0/16"]))))
            result = azure.collect(dict(resources=[r]))
            self.assertEqual(result["resources"][0]["properties"],r["expected"])
            run.return_value.returncode = 1
            run.return_value.stderr = "AuthorizationFailed"
            self.assertEqual(azure.collect(dict(resources=[r]))["coverage"]["Platform"],"partial")

    def test_managed_group_discovery_and_off_blueprint_proposal(self):
        from types import SimpleNamespace
        from tracker.workflow import change
        hub=self.design["resources"][0]
        extra=hub["binding"].replace("Microsoft.Network/virtualNetworks/vnet-hub","Microsoft.Storage/storageAccounts/artifacts")
        responses=[dict(id=hub["binding"],properties={"addressSpace":{"addressPrefixes":["10.0.0.0/16"]}}),
                   [dict(id=extra,location="eastus",type="Microsoft.Storage/storageAccounts")]]
        with patch.object(azure.shutil,"which",return_value="az"), patch.object(azure.subprocess,"run") as run:
            run.side_effect=[SimpleNamespace(returncode=0,stdout=json.dumps(v)) for v in responses]
            inv=azure.collect(dict(resources=[hub],managedScopes=["Platform"]))
        self.assertEqual(len(inv["resources"]),2)
        change(self.state,"inventory",dict(data=inv),"Maya Chen","Engineer")
        rows=project(self.state)["rollout"]
        unexpected=next(r for r in rows if r["binding"]==extra)
        self.assertTrue(unexpected["observed"])
        self.assertEqual((unexpected["planned"],unexpected["status"],unexpected["iconId"]),(False,"Unexpected","10086"))
        component=dict(binding=extra+"2",scope="Platform",name="New artifacts",operation="Create",properties={"location":"eastus"})
        change(self.state,"propose",dict(unit="api",title="Provision storage",evidence="Orders archive",component=component),"Maya Chen","Engineer")
        addition=next(r for r in project(self.state)["rollout"] if r["binding"]==component["binding"])
        self.assertTrue(addition["planned"])
        self.assertFalse(addition["observed"])


class HttpWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        path = Path(self.dir.name)/"test.sqlite3"
        initialize(path)
        self.server = ThreadingHTTPServer(("127.0.0.1",0),Handler)
        self.server.path, self.server.demo = path, False
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()
        self.cookies = {}
        with closing(db(path)) as con, con:
            for name,role in [("Engineer A","Engineer"),("Reviewer B","Validator"),("Reader","Viewer")]:
                con.execute("INSERT INTO users VALUES(?,?,?,?)",(name,role,b"test salt",password_hash("test password",b"test salt")))
        for name in ("Engineer A","Reviewer B","Reader"):
            with self.call("/api/session",dict(name=name,password="test password")) as r:
                self.cookies[name] = r.headers["Set-Cookie"].split(";")[0]

    def tearDown(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()
        self.dir.cleanup()

    def call(self, path, data=None, who=None):
        headers = {"Content-Type":"application/json"}
        if who:
            headers["Cookie"] = self.cookies[who]
        return urlopen(Request(self.url+path,data=json.dumps(data).encode() if data is not None else None,headers=headers),timeout=5)

    def state(self):
        with self.call("/api/state",who="Reader") as r:
            return json.load(r)

    def act(self,cmd,who="Engineer A",**data):
        payload = {"rev":self.state()["rev"], **data}
        with self.call("/api/actions/"+cmd,payload,who) as r:
            return json.load(r)

    def test_authorization_pinning_and_evidence(self):
        with self.assertRaises(HTTPError) as denied:
            self.call("/api/state")
        self.assertEqual(denied.exception.code,401)
        with self.assertRaises(HTTPError) as denied:
            self.act("comment","Reader",unit="route",text="Edit")
        self.assertEqual(denied.exception.code,403)
        self.act("propose",unit="route",title="Repair route",evidence="Network review",
                 attachment=dict(name="review.txt",data=base64.b64encode(b"evidence").decode()))
        p = self.state()["proposals"][-1]
        self.act("submit",id=p["id"])
        self.act("decide","Reviewer B",id=p["id"],decision="Rejected",rationale="Supply pipeline reference.")
        self.act("propose",unit="route",title="Repair route",evidence="Pipeline 123",revises=p["id"])
        pid = self.state()["proposals"][-1]["id"]
        self.act("submit",id=pid)
        rev = self.state()["rev"]
        self.act("decide","Reviewer B",id=pid,decision="Approved",rationale="Checked dependencies.")
        with self.assertRaises(HTTPError) as stale:
            self.act("decide","Reviewer B",id=pid,decision="Rejected",rationale="Race",rev=rev)
        self.assertEqual(stale.exception.code,409)
        self.act("deploy",id=pid,delivery="run-123")
        self.assertFalse(next(u for u in self.state()["view"]["units"] if u["id"]=="route")["verified"])
        snap = self.state()["inventory"]["data"]
        route = next(r for r in snap["resources"] if "/routeTables/" in r["binding"])
        route["properties"]["properties.disableBgpRoutePropagation"] = True
        snap["observedAt"] = now().isoformat()
        self.act("inventory",data=snap)
        self.assertTrue(next(u for u in self.state()["view"]["units"] if u["id"]=="route")["verified"])
        route["properties"]["properties.disableBgpRoutePropagation"] = False
        snap["observedAt"] = now().isoformat()
        self.act("inventory",data=snap)
        self.assertFalse(next(u for u in self.state()["view"]["units"] if u["id"]=="route")["verified"])
        with self.call("/api/history?version=1&snapshot=3",who="Reader") as r:
            self.assertEqual(next(n for n in json.load(r)["resources"] if n["id"]=="route")["status"], "Aligned")
        with self.call("/api/files/"+p["attachment"]["digest"],who="Reviewer B") as r:
            self.assertEqual(r.read(),b"evidence")
        with closing(db(self.server.path)) as con:
            stored = json.loads(con.execute("SELECT data FROM workspace").fetchone()[0])
            self.assertEqual(len(stored["snapshots"]),4)

    def test_design_review_and_collaboration(self):
        design = self.state()["baseline"]["data"]
        design["name"] = "New baseline"
        self.act("draft","Reviewer B",data=design)
        with self.assertRaises(HTTPError) as denied:
            self.act("publish","Reviewer B")
        self.assertEqual(denied.exception.code,403)
        self.act("draft",data=design)
        self.act("publish","Reviewer B")
        self.assertEqual(self.state()["view"]["version"],2)
        for cmd, data in [("assign",dict(owner="Engineer A")),("comment",dict(text="Investigating")),("blocker",dict(text="Waiting for DNS"))]:
            self.act(cmd,unit="hub",**data)
        u = self.state()["view"]["units"][0]
        self.assertEqual((u["owner"],u["blocker"]),("Engineer A","Waiting for DNS"))
        self.assertEqual(self.state()["events"][-2]["detail"],"Hub connectivity · Investigating")

    def test_approved_component_creation_uses_inventory_evidence(self):
        target = self.state()["baseline"]["data"]["resources"][-1]
        component = dict(binding=target["binding"], operation="Create", properties={"properties.retentionInDays":45})
        self.act("propose",unit=target["unit"],title="Create monitoring",evidence="Retain logs for 45 days.",component=component)
        p = self.state()["proposals"][-1]
        self.assertEqual(p["component"]["properties"],component["properties"])
        self.act("submit",id=p["id"])
        self.assertNotIn(p["id"],[item["proposal"] for item in self.state()["view"]["creation"]])
        self.act("decide","Reviewer B",id=p["id"],decision="Approved",rationale="Reviewed variance.")
        def evidence():
            return {r["proposal"]:r["evidence"] for r in self.state()["view"]["creation"]}
        self.assertEqual(evidence()[p["id"]],"Absent at last sync")
        self.act("deploy",id=p["id"],delivery="build-42")
        self.assertEqual(evidence()[p["id"]],"Awaiting evidence")
        snap = self.state()["inventory"]["data"]
        def observe():
            snap["observedAt"] = now().isoformat()
            self.act("inventory",data=snap)
        snap["coverage"][target["scope"]] = "partial"
        observe()
        self.assertEqual(evidence()[p["id"]],"Awaiting evidence")
        snap["coverage"][target["scope"]] = "complete"
        observe()
        self.assertEqual(evidence()[p["id"]],"Absent at last sync")
        snap["resources"].append(dict(binding=target["binding"],scope=target["scope"],properties=component["properties"]))
        observe()
        self.assertNotIn(p["id"],evidence())
        snap["resources"].pop()
        observe()
        self.assertNotIn(p["id"],evidence())

    def test_scheduled_sync_commits_snapshot_and_records_failure(self):
        class OneCycle:
            def __init__(self):
                self.calls = 0
            def wait(self, seconds):
                self.calls += 1
                return self.calls > 1
        snapshot = self.state()["inventory"]["data"]
        snapshot["observedAt"] = now().isoformat()
        with patch("app.collect",return_value=snapshot):
            scheduled_collection(self.server.path,1,OneCycle())
        self.assertEqual(self.state()["inventory"]["id"],3)
        with patch("app.collect",side_effect=Problem("CLI unavailable.")):
            scheduled_collection(self.server.path,1,OneCycle())
        self.assertEqual(self.state()["events"][-1]["action"],"Scheduled sync failed")
        self.assertEqual(self.state()["inventory"]["id"],3)

    def test_visual_proposal_requires_all_assigned_team_decisions(self):
        from tracker.design import INFRA, NETWORK, SECURITY

        validators = {"Network reviewer": "Validator", "Security reviewer": "Validator", "Coordinator": "Project manager"}
        with closing(db(self.server.path)) as con, con:
            for name, role in validators.items():
                con.execute("INSERT INTO users VALUES(?,?,?,?)", (name, role, b"test salt", password_hash("test password", b"test salt")))
        for name in validators:
            with self.call("/api/session", dict(name=name, password="test password")) as response:
                self.cookies[name] = response.headers["Set-Cookie"].split(";")[0]
        self.act("reviewers", "Coordinator", assignments={
            INFRA: "Reviewer B", NETWORK: "Network reviewer", SECURITY: "Security reviewer"
        })

        observed = self.state()["inventory"]["data"]
        hub = self.state()["baseline"]["data"]["resources"][0]["binding"]
        group = hub.split("/providers/")[0]
        storage = group + "/providers/Microsoft.Storage/storageAccounts/atlasartifacts"
        nsg = group + "/providers/Microsoft.Network/networkSecurityGroups/nsg-artifacts"
        self.act("propose", unit="hub", title="Artifacts network", evidence="New application rollout.",
                 components=[
                     dict(id="storage", name="Artifacts", operation="Create", scope="Platform", binding=storage,
                          properties={"location": "eastus"}, position={"x": 250, "y": 150}),
                     dict(id="nsg", name="Artifact security", operation="Create", scope="Platform", binding=nsg,
                          properties={"location": "eastus"}, position={"x": 550, "y": 150})
                 ], links=[dict(source=hub, target=nsg, label="Network association")])
        state = self.state()
        proposal = state["proposals"][-1]
        pid = proposal["id"]
        self.assertEqual(set(proposal["reviews"]), {INFRA, NETWORK, SECURITY})
        self.assertEqual(state["inventory"]["data"], observed)
        self.assertTrue(all(not row["observed"] for row in state["view"]["rollout"] if row["binding"] in (storage, nsg)))
        with self.assertRaises(HTTPError) as denied:
            self.act("decide", "Reviewer B", id=pid, team=NETWORK, decision="Approved", rationale="Misrouted.")
        self.assertEqual(denied.exception.code, 403)
        denied.exception.close()
        self.act("decide", "Reviewer B", id=pid, team=INFRA, decision="Approved", rationale="Storage reviewed.")
        self.assertEqual(self.state()["proposals"][-1]["status"], "Pending validation")
        with self.assertRaises(HTTPError) as denied:
            self.act("deploy", id=pid, delivery="pipeline-12")
        self.assertEqual(denied.exception.code, 409)
        denied.exception.close()
        self.act("decide", "Network reviewer", id=pid, team=NETWORK, decision="Approved", rationale="Connection reviewed.")
        self.act("decide", "Security reviewer", id=pid, team=SECURITY, decision="Approved", rationale="Security group reviewed.")
        result = self.state()
        self.assertEqual(result["proposals"][-1]["status"], "Approved")
        self.assertEqual({row["component"] for row in result["view"]["creation"] if row["proposal"] == pid}, {"storage", "nsg"})

    def test_canvas_removal_requires_approval_and_fresh_absence(self):
        from tracker.workflow import change
        from tracker.design import NETWORK
        state = initial()
        state["reviewers"] = {NETWORK: "Alex Morgan"}
        dns = next(r for r in state["versions"][-1]["data"]["resources"] if r["id"] == "dns")
        change(state, "propose", dict(unit="dns", title="Remove DNS", evidence="Zone retired",
            components=[dict(id="remove-dns", name=dns["name"], binding=dns["binding"], scope=dns["scope"],
                             operation="Delete", properties=dns["expected"], position={"x": 100,"y": 200})],
            links=[]), "Maya Chen", "Engineer")
        pid = state["proposals"][-1]["id"]
        self.assertFalse(next(r for r in project(state)["rollout"] if r["id"] == "dns")["verified"])
        change(state,"decide",dict(id=pid, team=NETWORK, decision="Approved", rationale="Retirement reviewed"),
               "Alex Morgan","Validator")
        change(state,"deploy",dict(id=pid, delivery="dns-retirement"),"Maya Chen","Engineer")
        self.assertFalse(next(r for r in project(state)["rollout"] if r["id"] == "dns")["verified"])
        snapshot = state["snapshots"][-1]["data"]
        data = {**snapshot,"observedAt":now().isoformat(),
                "resources":[r for r in snapshot["resources"] if r["binding"] != dns["binding"]]}
        change(state,"inventory",dict(data=data),"Maya Chen","Engineer")
        self.assertTrue(next(r for r in project(state)["rollout"] if r["id"] == "dns")["verified"])


if __name__ == "__main__":
    unittest.main()
