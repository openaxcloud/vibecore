"""Review production plan JSON on stdin only. Never print values or write JSON.

The prod workspace cluster is dormant. A capacity decision requires a separately
reviewed policy change (owner, zones, machine, totals, cost and rollback). No
workflow input or Terraform variable exempts a plan. This cannot police a local
apply outside CI. Historical resource_drift is evidence, not a proposed action.
"""
import json
import re
import sys

TARGET = "vibecore-prod-workspaces"
MODULE = "module.gke_workspaces"
GKE = {"google_container_cluster": "name", "google_container_node_pool": "cluster"}
ACTIONS = [["no-op"], ["read"], ["create"], ["update"], ["delete"],
           ["create", "delete"], ["delete", "create"]]


def require(valid):
    if not valid:
        raise ValueError("invalid production plan")


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def unknown(value):
    if isinstance(value, dict):
        return any(unknown(v) for v in value.values())
    if isinstance(value, list):
        return any(unknown(v) for v in value)
    require(isinstance(value, bool))
    return value


def inspect(entry, historical):
    require(isinstance(entry, dict))
    for key in ("address", "mode", "type"):
        require(isinstance(entry.get(key), str) and entry[key])
    kind, address = entry["type"], entry["address"]
    require(entry["mode"] in ("managed", "data"))
    require(kind + "." in address)
    change = entry["change"]
    actions = change["actions"]
    require(actions in ACTIONS)
    before, after = change.get("before"), change.get("after")
    if entry["mode"] == "data":
        require(actions in (["read"], ["no-op"], ["delete"]))
        return
    require(actions != ["read"])
    if actions != ["create"]:
        require(isinstance(before, dict))
    if actions != ["delete"]:
        require(isinstance(after, dict))
    if historical or kind not in GKE:
        return

    # Match the module and both sides of a move or replacement, including
    # fully qualified GKE cluster paths. A pool name alone is not an identity.
    field = GKE[kind]
    mask = change.get("after_unknown", {})
    require(isinstance(mask, dict) and not unknown(mask.get(field, False)))
    protected = any(MODULE in str(a) for a in (address, entry.get("previous_address", "")))
    for side in (before, after):
        if side is None:
            continue
        identity = side.get(field)
        require(isinstance(identity, str) and identity and identity == identity.strip())
        # Only the two production clusters in this Terraform root are known.
        # A new or unresolved identity must be reviewed rather than assumed safe.
        match = re.fullmatch(
            r"(?:(?:https://container\.googleapis\.com/(?:v1|v1beta1)/)?"
            r"projects/(?:vibecore-495216|267592214411)/locations/europe-west9/clusters/)?"
            r"(vibecore-prod-(?:app|workspaces))", identity)
        require(match is not None)
        protected |= match.group(1) == TARGET
    if not protected:
        return

    # Fail closed for ALL writes, including inline node pools, replacement,
    # changes to node locations, autoscaling, protection or the machine type.
    require(actions == ["no-op"] and before == after and not unknown(mask))
    require(not change.get("importing") and "previous_address" not in entry)
    if kind == "google_container_cluster":
        require(after.get("deletion_protection") is True)


def validate(plan):
    require(isinstance(plan, dict) and plan.get("format_version") == "1.2")
    require(plan.get("terraform_version") == "1.9.8")
    require(plan.get("errored") is False and plan.get("complete") is True)
    require(plan.get("deferred_changes", []) == [])
    for key in ("resource_drift", "resource_changes"):
        entries = plan.get(key, [] if key == "resource_drift" else None)
        require(isinstance(entries, list))
        for entry in entries:
            inspect(entry, historical=key == "resource_drift")


if __name__ == "__main__":
    try:
        validate(json.load(sys.stdin, object_pairs_hook=unique))
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError, OSError):
        sys.exit("Blocked: incomplete/unknown plan or dormant GKE change. Review capacity before publishing.")
    print("Production workspace capacity policy passed.")
