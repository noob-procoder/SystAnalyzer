"""Read explicitly bound Azure resources through a locally authenticated Azure CLI."""
import json
import re
import shutil
import subprocess
from .domain import require, now


def collect(design):
    cli = shutil.which("az")
    require(cli, "Azure CLI is unavailable on the server. Import an inventory export or install and sign in to Azure CLI.", 422)
    observed_at = now().isoformat()
    result = dict(source="Azure CLI · bound resources", observedAt=observed_at, resources=[], coverage={}, errors=[])
    for r in design["resources"]:
        scope, binding = r["scope"], r["binding"]
        # Azure CLI can be a Windows command wrapper. Allow only ARM ID characters.
        require(re.fullmatch(r"/subscriptions/[a-fA-F0-9-]{36}/[a-zA-Z0-9_./:-]+", binding, re.I), "Live collection needs a supported subscription resource ID for every binding.")
        result["coverage"].setdefault(scope, "complete")
        try:
            call = subprocess.run([cli, "resource", "show", "--ids", binding, "--output", "json", "--only-show-errors"],
                                  capture_output=True, text=True, timeout=30, encoding="utf-8")
            if call.returncode:
                if "(ResourceNotFound)" in call.stderr:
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
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            result["coverage"][scope] = "partial"
            result["errors"].append(dict(binding=binding, reason=str(error)[:250]))
    return result
