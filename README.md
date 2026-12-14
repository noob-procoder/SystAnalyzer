# Atlas · Azure Infrastructure Tracker

A web workspace for comparing an Azure landing zone blueprint with observed infrastructure, reviewing engineering steps, and verifying deployments. The Python server serves the browser application and persists the workspace in SQLite. Python 3.10+ is sufficient to run the app.

## Start the local workspace

```powershell
python app.py
```

Open [the local dashboard](http://127.0.0.1:8765). The first launch creates `data/tracker.sqlite3` with a sample landing zone. Restarting the server preserves edits. The sample includes a route-table mismatch, a missing monitoring workspace, and an existing proposal. Sample observations age like real observations and become stale after 24 hours.

The local demo starts as engineer Maya Chen. Select the name at the bottom of the sidebar to switch demo personas. The role switcher is available only in the loopback demo. A workspace with user accounts requires sign-in.

## Follow one deployment through verification

The **Orders rollout** example is simulated. Select it in the deployment filter, then select **Orders API**. Cloud Infrastructure owns the application. Its prerequisite resources link to Cloud Networking's queued integration subnet and Cloud Security's egress policy awaiting review. **Team queues** lists the teams waiting on each prerequisite. The hub network is verified against the sample inventory. The Orders key vault is planned.

Use **Planned**, **Deployed**, and **Compare** to switch topology layers. The diagram places the hub beside the workload VNets, nests subnets inside their VNets, and places PaaS and monitoring services below the network. Dotted connectors represent planned relationships. Solid connectors represent observed relationships. Select a node for configuration, discovery age, ownership, dependencies and change history. Use **Open step** to record a job start, failure, retry or successful execution. A successful job awaits a newer inventory snapshot matching the required configuration.

The unit schema accepts optional `deployment`, `environment`, `team`, and `reviewTeam` labels. Blueprint resources accept `boundary`, `segment`, `relationship`, and an optional official Azure `iconId`. Imported inventory can carry its own boundary and segment labels. The deployed layer uses the inventory's recorded relationships. The canvas serves the unmodified Microsoft SVGs locally from the official V25 archive. Unmapped types use Microsoft's All Resources icon. [Microsoft Azure architecture icons and usage terms](https://learn.microsoft.com/en-us/azure/architecture/icons/)

1. Select **Route table** on the overview map and choose **Propose change**. Edit its settings on the proposal canvas, add evidence and an optional attachment, then select **Submit for approval**.
2. Switch to validator Alex Morgan and open **Architecture review → Pending approval**. Open the submission and record a Networking decision with a rationale. A rejected proposal can be revised and resubmitted.
3. Switch to Maya, open the approved step, enter its external pipeline run reference, and record deployment.
4. Use **Sync inventory → Import inventory JSON** to import a fresh, independently obtained export. To exercise the sample case, copy the sample snapshot in the editor, set the route's `properties.disableBgpRoutePropagation` to `true` and set `observedAt` to the current UTC timestamp after the deployment. Label the source as a simulated export.
5. Open **Deployment units**. Traffic routing verifies when its current-baseline deployment has a newer observation and every managed check passes. A subsequent mismatching export reopens drift. Open **Submission evidence** or **Decision evidence** on the proposal to inspect the original comparison.

## Use your own landing zone

**Existing architecture** is the read-only view of the latest observed topology. From **Desired architecture**, **Pending approval**, or **Deployment preview**, select **Expand canvas** to open the visual editor. Drag resources from the palette, select them to edit settings, and use **Connect** to choose two endpoints and name the relationship. Submit the canvas to add its changes to the pending architecture.

In **Team queues → Assign team reviewers**, a Project manager assigns validator accounts to Cloud Infrastructure, Cloud Networking, and Cloud Security. A submission routes changes by resource type or the blueprint unit's configured review team. Connections go to Networking. Every affected team must approve before the submission enters deployment preview.

**Deployment preview** overlays approved additions and updates on the existing topology. Hover or focus a node, legend item, or matching row to highlight the relevant resources. Stale or incomplete inventory displays **Awaiting evidence** in the rollout list. Approvals without a structured target display **Component unspecified** there.

Create a separate database for your team. Run the account commands while that server is stopped. Each prompts for a password. Keep the SQLite file on a protected local volume.

```powershell
python app.py --db data/team.sqlite3 --empty --add-user Engineer --role Engineer
python app.py --db data/team.sqlite3 --add-user Architect --role Validator
python app.py --db data/team.sqlite3 --add-user Coordinator --role "Project manager"
python app.py --db data/team.sqlite3 --add-user Observer --role Viewer
python app.py --db data/team.sqlite3 --port 8766
```

Sign in as the engineer and open **Blueprints → Edit blueprint**. The JSON editor and file picker share the same schema. Save a draft, then sign in as a different validator to review and publish it. The first inventory import establishes the observed state. For network access, put the account-backed service behind a TLS reverse proxy that preserves the original Host header. Each database represents one project and environment.

### Blueprint and inventory contracts

| Input | Fields and meaning |
|---|---|
| Blueprint | `name`, `environment`, `units`, `resources`. Optional `managedScopes` lists scopes where extra observed resources should produce findings. Revisions keep the original input and publisher. |
| Unit | Stable `id`, display `name`, optional `dependsOn` array of unit IDs. Approval checks whether prerequisite units are currently verified and whether the owner recorded a blocker. |
| Desired resource | Unique logical `id`, `unit`, `name`, `type`, `scope`, Azure resource ID in `binding`, and an `expected` object. Keys in `expected` are dotted property paths. Unlisted properties are unmanaged. Resource ID bindings match case-insensitively. |
| Topology | `parent` references a desired resource ID. Imported observed edges use `parentBinding` containing the actual parent's Azure ID. A missing observation gives an unknown edge. An explicitly null parent records a known absent relationship. Optional `parentPath` identifies an Azure property containing a parent resource ID. Optional `routingDomain` groups virtual networks for desired address overlap validation. |
| Snapshot | `source`, timezone-aware ISO `observedAt`, `coverage` by scope, and `resources`. Each observation has `scope`, `binding`, a flat `properties` object using the same dotted paths, and optional `parentBinding`. Missing fields remain unknown. A complete scope must cover the declared bindings and resource types. |
| Coverage | `complete` permits absence findings. `partial` permits comparison of available records and marks unobserved resources unknown. `unreadable` makes the scope unknown. Stale snapshots also yield unknown results. Older imports cannot displace a newer snapshot. |

For example, a required subnet route-table association can be expressed as an expected `properties.routeTable.id`. Model each direction of a VNet peering with its own resource binding and check its remote network ID and peering state. These checks evaluate configuration. Endpoint reachability requires independent diagnostic evidence.

### Azure collection

Use **Sync inventory → Collect from Azure** with an authenticated Azure CLI on the server. The adapter reads baseline resources and approved component bindings. For managed scopes it also enumerates their bound resource groups to discover additional resources. It records missing permissions as partial coverage. It derives subnet containment from ARM IDs and reads remote VNet IDs from returned peering records. Set `parentPath` for other observable parent relationships, or import an inventory export. Optional blueprint `related` IDs and observed `relatedBindings` support comparison of multiple connections. [Azure CLI resource reads](https://learn.microsoft.com/en-us/cli/azure/resource?view=azure-cli-latest#az-resource-show)

For periodic collection, start the server with `--sync-minutes 15`. The collector discards a result if another snapshot or baseline supersedes its inputs while it is reading. Collection is disabled by default. The browser polls for team updates every ten seconds and checks the workspace revision before applying a change.

## Implementation and verification

| Location | Responsibility |
|---|---|
| `tracker/domain.py` | Blueprint and snapshot contracts, topology checks, evidence freshness and verification projections |
| `tracker/workflow.py` | Proposals, revisions, independent review, ownership, blockers, attachments and audit events |
| `tracker/azure.py` | Read-only Azure CLI collection adapter |
| `app.py` | SQLite transactions, session authentication, HTTP API, historical evidence and scheduled collection |
| `web/` | Dashboard, topology map, workflow screens and responsive browser UI |

```powershell
python -m unittest discover -s tests
```

The API tests use temporary databases and separate authenticated identities. The browser test starts a separate disposable workspace. To run it with Playwright installed, use `node tests/browser.cjs`. Optionally point `ATLAS_PLAYWRIGHT` at a local Playwright package and `ATLAS_BROWSER` at a Chromium executable.

This release implements the single-project workflow. The [architecture blueprint](azure-infrastructure-tracker.md) also covers later portfolio governance, federated sign-in, cross-project dependencies, and endpoint diagnostics.
