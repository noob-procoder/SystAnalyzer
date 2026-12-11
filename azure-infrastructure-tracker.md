# Azure Infrastructure Tracker

## 1. System architecture and data flow

The tracker answers three questions for each deployment unit. What did the team agree to build? What can it verify in Azure today? Who owns the next decision? A unit can be a platform foundation, a workload spoke, or a connectivity change spanning two subscriptions.

**Proposed starting boundary.** The tracker owns design versions, evidence, validation and decisions. Engineers deploy through their existing delivery process. The first release can run entirely from imported designs and inventory exports. Azure discovery plugs into the same observation contract later.

```mermaid
flowchart LR
    A[Design editor or infrastructure plan] --> B[Blueprint adapter and review]
    B --> C[(Published desired version)]
    D[Inventory export or Azure APIs] --> E[Discovery and normalization]
    E --> F[(Observation snapshot and coverage)]
    C --> G[Validation engine]
    F --> G
    R[Versioned checks] --> G
    G --> H[Findings and unit scores]
    H --> I[Team workspace]
    I --> J[Proposal and independent review]
    J -->|Decision and audit event| I
    J -->|Approved scope| K[Engineer or existing delivery pipeline]
    K -->|Deploys| L[Azure environment]
    L --> D
    E -->|Sync status| I
```

| Path | Trigger and result |
|---|---|
| Publish intent | An engineer imports or edits a draft. A lead reviews the design diff and publishes an immutable baseline. Each project environment points to its selected version. |
| Record observations | An import, scheduled scan or change signal starts a scoped sync. The collector records what it could read, when it read it, and which resource types, properties and subscriptions it covered. |
| Compare | Publishing a baseline, committing a snapshot or changing a rule set schedules validation. Every result references all three versions. Teams can reopen a historical comparison after the live view advances. |
| Decide and deploy | An engineer proposes a bounded change against a finding or planned unit. A reviewer approves the revision or returns a reason. The engineer records the external deployment reference and requests verification. |
| Synchronize | A committed decision, observation or finding refreshes the map, tracker, queues and feed. After deployment, a new observation drives verification. Accepting a design change goes through blueprint review. |

### Pluggable implementation choices

Start with one application API, a background worker and a relational store. Give each module ownership of its writes and a versioned interface so a collector or rule runner can move into its own service when workloads warrant it.

| Concern | Practical first choice | Alternative and trade-off |
|---|---|---|
| Design authoring | A form and YAML/JSON import share one schema. Reviewers can inspect the exact desired values. | An adapter for a Terraform plan or resolved Bicep/ARM deployment input reduces duplicate entry. It needs mappings for provider versions and unresolved values. |
| Discovery | A scoped export makes the first review reproducible without setting up a connector. Its freshness depends on the exporter. | Scheduled Azure Resource Graph inventory scales across subscriptions. Resource-provider reads can fill property gaps at additional request cost. [Azure Resource Graph overview](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview) |
| Storage | Relational tables for versions, nodes, edges and decisions support transactions and joins. Object storage holds evidence by immutable reference. | A graph read model can simplify deep path queries. It adds a second projection to refresh and recover. |
| Validation | Versioned functions handle prefix arithmetic, graph traversal and dependency ordering. | A declarative policy engine makes organization-specific rules easier to review. Complex topology checks still need tested graph operations. |
| Team updates | A durable event table and cursor-based polling keep the MVP small. Latency follows the polling interval. | A message broker and server-sent events reduce update latency. They add subscription, replay and connection management. |

## 2. Core modules and contracts

| Module | Responsibilities and owned data | Contract with other modules |
|---|---|---|
| Target architecture and network blueprint | Model management groups, subscriptions, platform services and workload landing zones. Represent VNets, subnets, address prefixes, route tables, routes, peerings and security group associations as typed nodes and edges. Distinguish required values, allowed ranges and unmanaged fields. Validate references, prefix syntax and dependency cycles before publication. | Accept a draft plus source revision. Publish a version with stable logical IDs, unit membership, dependencies, scope and acceptance criteria. |
| Live deployment and network discovery | Normalize resource IDs, parent/child relationships, directional peerings, subnet associations and route entries. Keep collection time, source, raw evidence reference and completeness for each scope. Track which unit components have appeared during a rollout. | Accept a scope and connector cursor. Commit an observation snapshot and coverage report. Failed scopes retain their last successful observation and its age. |
| Validation and gap analysis | Match expected components to observed resources, compare managed fields, check prerequisite units and identify gaps, drift, unexpected resources and conflicts. Explain each finding with expected and observed values. | Accept a baseline, snapshot and rule-set version. Return per-check outcomes, affected units, evidence links, readiness and completion. |
| Approval and next-step governance | Own status claims, evidence, revisioned proposals, review assignments, approval policies and decisions. Detect concurrent proposals that change the same component or reserve overlapping address space in a shared routing domain. | Accept a revision-specific command. Commit the transition, reviewer rationale and audit event together. Publish a decision event for delivery handoff and workspace updates. |
| Team collaboration and synchronization | Own assignments, comments, blockers and subscriptions. Build activity feeds and project views from committed facts. Notify the owner when a prerequisite clears or a review is returned. | Accept scoped team actions and consume domain events. Return project-filtered views with a revision cursor and last update time. |

### Discovery, matching and validation rules

- **Scope before absence.** Define the expected subscriptions, resource types and fields per connector. Page results, retry throttled reads with backoff and report unreadable scopes. Treat an absent resource as a gap only after a fresh, complete, authorized read for that scope and type. Confirm suspected removals after the source's consistency window or with a targeted read. Resource Graph is eventually consistent and limits results to resources the identity can read. [Resource Graph permissions and consistency](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview) · [Paging large inventories](https://learn.microsoft.com/en-us/azure/governance/resource-graph/concepts/work-with-data)
- **Match identity before comparing values.** Prefer an explicit binding from a baseline logical ID to a tenant and Azure resource ID. A unique match on declared scope, type and name can suggest a binding. Ambiguous or moved resources enter a resolution queue. Keep binding history so renames and replacements remain traceable.
- **Give each difference a meaning.** A planned spoke absent from a complete snapshot is a deployment gap. A previously verified subnet whose route-table association changed is drift. An observed resource outside the modeled set is unexpected only inside a scope the blueprint declares fully managed. Ignore provider defaults on unmanaged fields.
- **Evaluate topology in context.** Check subnet containment, overlapping prefixes among networks intended to connect, peering direction and state on both ends, and the required subnet-to-route-table association. Separate configured routes, effective next hop and demonstrated connectivity into distinct checks. For an endpoint-specific requirement, record the source, destination, time and diagnostic evidence. Network Watcher exposes next-hop and connection troubleshooting capabilities. [Azure Network Watcher overview](https://learn.microsoft.com/en-us/azure/network-watcher/network-watcher-overview)
- **Reconcile incremental updates.** Deduplicate change signals, re-read affected resources and rerun their dependent checks. A periodic full scan repairs missed changes. Persist checkpoints only after committing the associated observations. Event Grid can redeliver events and deliver them out of order. [Event Grid delivery semantics](https://learn.microsoft.com/en-us/azure/event-grid/delivery-and-retry)

### Readiness and completion

| Measure | Proposed calculation | How a team uses it |
|---|---|---|
| Unit readiness | Passed applicable prerequisite checks ÷ all applicable prerequisite checks. Unknown, stale and failed checks remain in the denominator. Show a count and a percentage. | A mandatory prerequisite that fails marks the unit **Blocked**. Missing evidence for a mandatory prerequisite marks it **Awaiting evidence** unless a known blocker already applies. With zero prerequisites show **No prerequisites** and allow review. |
| Project completion | Currently deployed and verified units ÷ all required units in the selected baseline. Count a unit once. Show **N/A** for an empty baseline. | Show the baseline version, numerator and denominator. A scope increase or newly detected drift can reduce the current percentage while the historical milestone remains visible. |
| Evidence coverage | Applicable checks with a fresh, conclusive result ÷ all applicable checks. Exclude documented non-applicable checks from both counts. | Display beside the scores. Four passes and one unknown give 80% coverage and identify precisely what to collect. |

For example, a spoke unit needs a verified hub, an available address range and an approved connectivity dependency. Two passes and an unreadable hub observation yield **2/3 readiness, awaiting evidence**. At project level, three verified units out of five yield **60% completion**, even if a fourth unit already has deployment approval.

## 3. Roles, permissions and governance

| Role | May propose or edit | May approve or lock |
|---|---|---|
| Cloud / platform engineer | Draft designs, map resources, propose changes, submit deployment claims, attach evidence and own remediation. | Submit a revision for review. Its author must obtain an independent decision. |
| Validator / lead architect | Review diffs and bindings, request evidence, define checks and assess exceptions within assigned scopes. | Approve or reject another author's revision, publish and lock a design baseline, or return a proposal for revision. |
| Governance team | Set approval rules, assign review groups and define evidence retention and exception expiry. | Approve high-impact changes or time-limited exceptions under project policy. A decision records the specific rule and scope. |
| Project manager | Assign owners, coordinate milestones, record blockers and follow dependencies. | Track review outcomes. Technical sign-off requires a separately assigned reviewer role and an independent reviewer. |
| Viewer | Read permitted project views, decisions and evidence. | Read-only access. |

Scope every command, query, attachment and notification by tenant and project, with environment or subscription restrictions where needed. Use federated sign-in and scoped group-to-role mapping. Give the collector its own identity and grant only the inventory reads and explicitly selected diagnostic actions. Project membership and Azure collection permissions are independently managed.

Lock each submitted revision and record actor, time, rationale, prior state, new state and supporting evidence. Corrections create a successor revision. Check the expected revision and current prerequisites when deciding. A material change to scope, baseline requirements or evidence reopens review. Store evidence privately, authorize downloads, and retain decision metadata and evidence according to project policy.

## 4. Domain entities and lifecycle

| Entity | Identity and relationships |
|---|---|
| Project / landing zone | A project owns membership, environments and one or more landing zones. A zone declares its management-group and subscription scopes and references shared platform dependencies. |
| Blueprint version / network component | A version freezes desired properties and relationships. A component keeps its logical ID across versions. Typed edges express containment, peering, route association and dependency. |
| Deployment unit | Groups components and acceptance checks into a verifiable rollout increment. References prerequisite units, baseline, environment and owner. |
| Sync run / observation snapshot / binding | A run records source, scope, timing and errors. The snapshot exposes observed nodes, edges and coverage. A binding links a logical component to an observed Azure identity. |
| Validation check / run / finding | A check defines applicability, inputs, severity, freshness and pass criteria. A run pins its inputs. A finding identifies the affected subject, expected and observed values, and evidence. |
| Proposed next step / status claim | A revision identifies author, unit, baseline, intended action, affected components, dependencies and evidence. A status claim records what the engineer reports and when. |
| Approval record / evidence / audit event | A decision references the reviewed revision, reviewer, policy and rationale. Evidence records source, collection time and digest. Ordered audit events connect the design, decision, rollout and verification. |
| Assignment / blocker | Links an owner or blocking dependency to a unit, proposal or finding. Resolution triggers an update for the waiting team. |

| Transition | Trigger and guard |
|---|---|
| Planned → Proposed | Engineer drafts the unit's next step against a published baseline and records its affected components. |
| Proposed → Pending Validation | Engineer submits a complete revision. The tracker pins its evidence and routes it to eligible reviewers. Blocked prerequisites are visible in the queue. |
| Pending Validation → Approved / Rejected | Independent reviewer checks prerequisites, evidence and conflicts. Approval authorizes the specified step. Rejection records a reason. The engineer can revise and resubmit through Proposed. |
| Approved → Deployed, awaiting verification | Engineer or delivery integration reports execution with a timestamp and deployment reference. The tracker schedules or requests a fresh observation. |
| Deployed, awaiting verification → Deployed & Verified | Fresh post-deployment evidence covers the unit and all mandatory acceptance checks pass against its applicable baseline. Failed or unknown checks keep the unit open and identify the owner of the next action. |

Keep **proposal decision**, **reported rollout** and **current verification** as separate fields. A partially deployed unit can show “Approved · 3 of 4 components observed · route check pending.” A later mismatch opens a drift finding and removes the unit from current verified completion. The original approval and verification remain in history. A discovered deployment with no matching approved step enters the queue for reconciliation.

## 5. Views and primary user journey

| View | Main interaction |
|---|---|
| Blueprint editor and version history | Import or draft the target, resolve invalid references, compare versions and select a baseline for an environment. |
| Landing zone and network diff map | Switch between desired, observed and overlay views. Filter by subscription, unit or finding. Select a node or directional edge to see expected value, observed value, source and age. Offer the same diff in a searchable table. |
| Deployment progress tracker | Follow units in dependency order. Show verified count, partial rollout, readiness, evidence coverage, owner and first blocker. Drill into the checks behind each score. |
| Engineer next-step planner | Select a gap, claim ownership, identify affected resources, attach evidence and submit a proposed change. |
| Validator approval queue | Filter by impact, scope or age. Inspect the pinned diff, prerequisites, conflicting proposals and evidence. Record a decision and rationale. |
| Team activity and blockers | Follow assignments and comments, subscribe to an affected unit and navigate from a notification to the current record. |
| Audit and sync history | Reconstruct what a reviewer saw. Inspect source coverage, failed reads, retries, approval revision, deployment reference and the later verification run. |

**Walkthrough — connect a workload spoke to the platform hub.** The architect publishes a baseline requiring reciprocal peering and a route-table association. The diff map shows one peering direction missing in a fully observed scope. The engineer opens that edge, assigns the spoke unit and proposes completing the peerings. The validator checks both subscriptions and approves the revision. The engineer deploys through the existing pipeline and links the run. A fresh snapshot confirms both directions, but also shows that the subnet still lacks its required route table. The tracker marks the peering step complete, keeps the spoke unit open, and routes the remaining gap to its owner. After that change is approved, deployed and verified, the PM sees the unit count advance.

**Concurrent team updates.** Commit workflow changes and their outbound events in one transaction. Consumers deduplicate by event ID and apply updates in project revision order. A reconnecting client resumes from its cursor or reloads the current view. If two reviewers decide the same revision, accept the first valid transition and show the committed decision to the second reviewer. Display the last Azure observation time independently of the latest team activity.

## 6. Phased delivery roadmap

| Phase | Build first | Demonstration and exit criteria |
|---|---|---|
| 1 · MVP core loop | One project and environment, versioned design import, scoped inventory import, explicit bindings, basic node/edge diff, unit dependencies, evidence, independent approval, activity feed and audit history. | Run the spoke walkthrough using two or more dated exports. Demonstrate rejection and resubmission, partial coverage, and a verified unit counted only after fresh evidence passes. Reopen the evidence behind the original decision. |
| 2 · Automated sync and network validation | Scheduled Azure discovery, targeted provider reads, change-triggered refresh, periodic reconciliation, deeper peering and routing rules, and optional endpoint diagnostics. | Discover a changed route association, reopen a verified unit on drift, then recover after correction. Repeat with a throttled page, duplicate signal and unreadable subscription. Show the affected scope as unknown until collection recovers. |
| 3 · Advanced governance and multi-project scale | Project isolation, shared hub dependencies, reusable versioned rule packs, scoped multi-reviewer policies, expiring exceptions, portfolio reporting and delivery-system integrations. | Demonstrate independent approvals for a shared-hub change, impact analysis across authorized projects, exception expiry, and tenant isolation across search, feeds and evidence downloads. |

Track sync age by scope, validation backlog, time awaiting review and notification lag. Use measured load and review delays to decide when to split workers, change sync cadence or introduce a graph projection.

## 7. Five architectural decisions to review next

| Decision | Suggested starting point | What would change the choice? |
|---|---|---|
| **1. Where is desired state authored?** | Pilot one versioned YAML/JSON blueprint with stable component IDs and a reviewable diff. | If teams already approve a complete infrastructure plan in Git, use that revision as the authoring source and import its resolved intent. |
| **2. How fresh must observations be?** | Start with timestamped exports. Add scheduled inventory and targeted post-deployment reads for verification. | Agree a maximum evidence age per check. A short verification deadline may justify event-triggered refresh and additional API budget. |
| **3. What is one approval allowed to authorize?** | Approve one proposed next step in one deployment unit. Pin its scope and revision and require an independent reviewer. | Shared routing changes spanning teams may need approval from each affected owner. Routine changes may fit a policy-approved batch. |
| **4. What proves a unit is complete?** | Require fresh evidence for all mandatory checks. Count verified units equally and show coverage beside completion. | Units of very different sizes may warrant baseline-defined weights. A traffic-flow requirement needs endpoint-specific evidence. |
| **5. Who owns shared platform dependencies?** | Give the connectivity project ownership of the hub. Let workload projects reference a versioned dependency and see its permitted verification status. | Independently governed subscriptions or tenants may need explicit cross-project evidence sharing and separate review queues. |
