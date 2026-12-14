"""Catalog and validation for visual architecture proposals."""
import ipaddress
import re

from .domain import require, string


NETWORK = "Cloud Networking"
INFRA = "Cloud Infrastructure"
SECURITY = "Cloud Security"
REVIEW_TEAMS = (INFRA, NETWORK, SECURITY)


def template(name, collection, team, icon, settings, parent=None):
    return dict(name=name, collection=collection, team=team, icon=icon, settings=settings, parent=parent)


CATALOG = {
    "group": template("Resource group", "", INFRA, "layers", {"location": "eastus"}),
    "vnet": template("Virtual network", "Microsoft.Network/virtualNetworks", NETWORK, "network",
                     {"location": "eastus", "properties.addressSpace.addressPrefixes": []}),
    "subnet": template("Subnet", "subnets", NETWORK, "network", {"properties.addressPrefix": ""}, "vnet"),
    "nsg": template("Network security group", "Microsoft.Network/networkSecurityGroups", SECURITY, "shield",
                    {"location": "eastus", "properties.securityRules": []}),
    "route": template("Route table", "Microsoft.Network/routeTables", NETWORK, "route",
                      {"location": "eastus", "properties.disableBgpRoutePropagation": False, "properties.routes": []}),
    "peering": template("VNet peering", "virtualNetworkPeerings", NETWORK, "network",
                        {"properties.remoteVirtualNetwork.id": "", "properties.allowVirtualNetworkAccess": True,
                         "properties.allowForwardedTraffic": False, "properties.allowGatewayTransit": False,
                         "properties.useRemoteGateways": False}, "vnet"),
    "vng": template("Virtual network gateway", "Microsoft.Network/virtualNetworkGateways", NETWORK, "network",
                    {"location": "eastus", "properties.gatewayType": "Vpn", "properties.vpnType": "RouteBased",
                     "properties.sku.name": "", "properties.enableBgp": False,
                     "properties.vpnClientConfiguration.vpnClientAddressPool.addressPrefixes": [],
                     "properties.vpnClientConfiguration.vpnClientProtocols": [],
                     "properties.vpnClientConfiguration.vpnAuthenticationTypes": []}),
    "lng": template("Local network gateway", "Microsoft.Network/localNetworkGateways", NETWORK, "network",
                    {"location": "eastus", "properties.gatewayIpAddress": "", "properties.fqdn": "",
                     "properties.localNetworkAddressSpace.addressPrefixes": []}),
    "vpn": template("VPN connection", "Microsoft.Network/connections", NETWORK, "network",
                    {"location": "eastus", "properties.connectionType": "IPsec", "properties.enableBgp": False,
                     "properties.virtualNetworkGateway1.id": "", "properties.localNetworkGateway2.id": ""}),
    "ip": template("Public IP address", "Microsoft.Network/publicIPAddresses", NETWORK, "network", {"location": "eastus", "sku.name": "Standard"}),
    "lb": template("Load balancer", "Microsoft.Network/loadBalancers", NETWORK, "network", {"location": "eastus", "sku.name": "Standard"}),
    "dns": template("Private DNS zone", "Microsoft.Network/privateDnsZones", NETWORK, "dns", {"location": "global"}),
    "storage": template("Storage account", "Microsoft.Storage/storageAccounts", INFRA, "box",
                        {"location": "eastus", "kind": "StorageV2", "sku.name": "Standard_LRS",
                         "properties.supportsHttpsTrafficOnly": True}),
    "vm": template("Virtual machine", "Microsoft.Compute/virtualMachines", INFRA, "box",
                   {"location": "eastus", "properties.hardwareProfile.vmSize": ""}),
    "app": template("App Service", "Microsoft.Web/sites", INFRA, "cloud", {"location": "eastus", "properties.httpsOnly": True}),
    "logs": template("Log Analytics workspace", "Microsoft.OperationalInsights/workspaces", INFRA, "logs",
                     {"location": "eastus", "properties.retentionInDays": 30}),
    "vault": template("Key Vault", "Microsoft.KeyVault/vaults", SECURITY, "shield",
                      {"location": "eastus", "properties.enableRbacAuthorization": True}),
    "firewall": template("Azure Firewall", "Microsoft.Network/azureFirewalls", SECURITY, "shield", {"location": "eastus"}),
    "policy": template("Firewall policy", "Microsoft.Network/firewallPolicies", SECURITY, "shield",
                       {"location": "eastus", "properties.threatIntelMode": "Alert"}),
}

ARM = re.compile(r"/subscriptions/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})/resourceGroups/([\w.()-]+)"
                 r"(?:/providers/([\w.]+)((?:/[\w.-]+/[\w.()-]+)+))?", re.I | re.ASCII)
POSITION = ("x", "y")


def resource_kind(binding):
    match = ARM.fullmatch(binding)
    if not match:
        return None
    provider, path = match.group(3, 4)
    if not provider:
        return "group"
    collection = "/".join([provider, *path.strip("/").split("/")[::2]]).lower()
    if collection == "microsoft.network/virtualnetworks/subnets":
        return "subnet"
    if collection == "microsoft.network/virtualnetworks/virtualnetworkpeerings":
        return "peering"
    return next((key for key, item in CATALOG.items() if item["collection"].lower() == collection), None)


def design_changes(body, state, default_unit):
    baseline = state["versions"][-1]["data"]
    inventory = state["snapshots"][-1]["data"]
    planned = {r["binding"].lower(): r for r in baseline["resources"]}
    observed = {r["binding"].lower(): r for r in inventory["resources"]}
    units = {u["id"]: u for u in baseline["units"]}
    scopes = {r["scope"] for r in planned.values()} | set(inventory["coverage"])
    changes, links = body.get("components"), body.get("links", [])
    require(isinstance(changes, list) and len(changes) <= 100, "A proposal can contain up to 100 resource changes.")
    require(isinstance(links, list) and len(links) <= 200 and (changes or links),
            "Add resource changes or connections before submitting.")
    components, bindings = [], {}
    ids = set()
    for row in changes:
        require(isinstance(row, dict), "Invalid resource change.")
        ident = string(row.get("id"), "canvas item ID", 80)
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", ident) and ident not in ids, "Use a unique canvas item ID.")
        ids.add(ident)
        binding = string(row.get("binding"), "Azure resource ID", 1500)
        key = binding.lower()
        require(key not in bindings, "A resource can only appear once in a proposal.")
        known = planned.get(key) or observed.get(key)
        operation = row.get("operation")
        require(operation in ("Create", "Update", "Delete"), "Choose Create, Update, or Delete.")
        require(operation != "Create" or key not in observed, "An observed resource must be proposed as an update.")
        require(known or operation == "Create", "Choose a known resource to update.")
        kind = resource_kind(binding)
        require(known or kind, "Choose a supported resource type and valid Azure resource ID.")
        match = ARM.fullmatch(binding)
        if not known and kind == "storage":
            require(re.fullmatch(r"[a-z0-9]{3,24}", binding.rsplit("/", 1)[-1]),
                    "Storage account names need 3–24 lowercase letters or digits.")
        unit = units[known["unit"]] if key in planned else default_unit
        scope = known["scope"] if known else string(row.get("scope"), "inventory scope")
        require(scope in scopes, "Choose an inventory scope in this workspace.")
        properties = row.get("properties")
        require(isinstance(properties, dict) and len(properties) <= 200, "Invalid resource settings.")
        for path, value in properties.items():
            string(path, "property path", 300)
            if path.endswith("addressPrefix") or path.endswith("addressPrefixes"):
                entries = value if path.endswith("addressPrefixes") else [value]
                require(isinstance(entries, list) and all(isinstance(v, str) for v in entries),
                        "Use network prefixes in CIDR format.")
                try:
                    for entry in entries:
                        ipaddress.ip_network(entry)
                except ValueError:
                    require(False, f"Enter a valid CIDR prefix for {row.get('name')}.")
        position = row.get("position", {})
        require(isinstance(position, dict) and all(type(position.get(axis)) is int and 0 <= position[axis] <= 4000
                                                   for axis in POSITION), "Invalid canvas position.")
        item = CATALOG.get(kind, {})
        team = unit.get("reviewTeam") if key in planned else None
        if team not in REVIEW_TEAMS:
            team = item.get("team", unit.get("team"))
        if team not in REVIEW_TEAMS:
            team = INFRA
        component = dict(id=ident, name=string(row.get("name"), "resource name"), binding=known["binding"] if known else binding,
                         scope=scope, operation=operation, properties=properties, position={axis: position[axis] for axis in POSITION},
                         unit=unit["id"], team=team, type=(known or {}).get("type") or item.get("name", "Azure resource"))
        if match and item.get("parent"):
            component["parentBinding"] = binding.rsplit("/", 2)[0]
        components.append(component)
        bindings[key] = component

    endpoints = {**observed, **planned, **bindings}
    deleted = {c["binding"].lower() for c in components if c["operation"] == "Delete"}
    for key in deleted:
        require(all(child in deleted for child in endpoints if child.startswith(key + "/")),
                "Include child resources in the removal proposal.")
    normalized = []
    seen = set()
    for link in links:
        require(isinstance(link, dict), "Invalid connection.")
        source = string(link.get("source"), "connection source", 1500).lower()
        target = string(link.get("target"), "connection target", 1500).lower()
        label = string(link.get("label"), "relationship name")
        require(source != target and source in endpoints and target in endpoints, "Connect two different resources on the canvas.")
        require(source not in deleted and target not in deleted, "Remove connections to resources proposed for deletion.")
        key = (source, target, label.casefold())
        require(key not in seen, "This connection already exists.")
        seen.add(key)
        normalized.append(dict(source=endpoints[source]["binding"], target=endpoints[target]["binding"], label=label, team=NETWORK))
    for c in components:
        if c.get("parentBinding"):
            require(c["parentBinding"].lower() in endpoints, "Add or choose the parent virtual network before submitting.")
        if resource_kind(c["binding"]) == "peering" and c["operation"] == "Create":
            remote = c["properties"].get("properties.remoteVirtualNetwork.id")
            require(isinstance(remote, str) and resource_kind(remote) == "vnet" and remote.lower() in endpoints
                    and remote.lower() != c["parentBinding"].lower(), "Select a different remote virtual network for the peering.")
    return components, normalized


def proposal_components(proposal):
    if "components" in proposal:
        return proposal["components"]
    return [proposal["component"]] if "component" in proposal else []
