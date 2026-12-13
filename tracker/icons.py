"""Resolve architecture resources to Microsoft's unmodified SVG artwork."""
from pathlib import Path
from zipfile import ZipFile
import re

PACK=Path(__file__).resolve().parents[1]/"web"/"azure-icons.zip"
with ZipFile(PACK) as archive:
    ICONS={Path(n).name.split("-")[0]:n for n in archive.namelist() if n.endswith(".svg")}


def normalized(value):
    return re.sub("[^a-z0-9]", "", value.lower()).removesuffix("s")


BY_NAME={normalized(Path(n).stem.split("-service-")[-1]):key for key,n in ICONS.items()}
BY_TYPE={
    "microsoft.network/virtualnetworks":"10061","microsoft.network/virtualnetworks/subnets":"02742",
    "microsoft.network/azurefirewalls":"10084","microsoft.network/firewallpolicies":"00272",
    "microsoft.network/privatednszones":"10064","microsoft.network/dnszones":"10064",
    "microsoft.operationalinsights/workspaces":"00009","microsoft.network/routetables":"10082",
    "microsoft.web/sites":"10035","microsoft.keyvault/vaults":"10245","microsoft.storage/storageaccounts":"10086",
    "microsoft.compute/virtualmachines":"10021","microsoft.network/networksecuritygroups":"10067",
    "microsoft.sql/servers/databases":"10130","microsoft.web/serverfarms":"00046"
}


def icon_for(resource, kind):
    return (resource.get("iconId") or BY_TYPE.get(kind) or BY_NAME.get(normalized(resource["type"]))
            or BY_NAME.get(normalized(kind.split("/")[-1])) or "10001")
