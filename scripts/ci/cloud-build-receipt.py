"""Single submission, bounded read-only reconciliation, then registry comparison."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

TIERS = {
    "runtime": ("runtime-tier", "deps api workspace-manager preview-proxy ai-gateway worker screenshotter"),
    "web": ("single-web", "web"),
    "wsagent": ("workspace-agent", "workspace-agent"),
    "admin": ("admin-tier", "admin"),
}
ID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
DIGEST = r"sha256:[0-9a-f]{64}"


def require(condition, message):
    if not condition:
        raise SystemExit("::error::Cloud Build receipt refused: " + message)


def journal(path, event, **data):
    with path.open("a", encoding="utf8") as stream:
        print(json.dumps(dict(event=event, **data), sort_keys=True), file=stream, flush=True)
        os.fsync(stream.fileno())


def outputs(build, expected):
    images = build.get("results", {}).get("images", [])
    require(len(images) == len(expected), "incomplete or duplicate image set")
    found = {}
    for item in images:
        name, digest = item["name"], item["digest"]
        require(name in expected and name not in found and re.fullmatch(DIGEST, digest),
                "unexpected, duplicate or invalid image result")
        found[name] = digest
    for name, digest in found.items():
        require(digest == found[name.rsplit(":", 1)[0] + ":latest"], "inconsistent output tags")
    return found


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON field")
    return obj


def reconcile(intent, ack, log):
    project, region = intent["project"], intent["region"]
    known = ack
    scope = ["--project=" + project, "--region=" + region, "--format=json"]
    # A direct acknowledgement needs only builds.get. Only a lost acknowledgement
    # uses builds.list, always by the random invocation tag, never by short SHA.
    if ack:
        command = ["gcloud", "builds", "describe", ack, *scope]
    else:
        command = ["gcloud", "builds", "list", *scope,
                   "--filter=tags='" + intent["attempt"] + "'", "--limit=2"]
    for number, delay in enumerate((0, 5, 15), start=1):
        time.sleep(delay)
        try:
            result = subprocess.run(command, capture_output=True, text=True, timeout=15, check=True)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            journal(log, "read_error", number=number)
            continue
        response = json.loads(result.stdout, object_pairs_hook=unique_object)
        # The CLI emits a Build object for describe and an array for list.
        # Never unwrap a REST page here, which could conceal another match.
        matches = [response] if ack else response
        require(isinstance(matches, list) and len(matches) <= 1, "ambiguous response")
        if not matches:
            journal(log, "not_visible", number=number)
            continue
        build = matches[0]
        require(isinstance(build, dict), "invalid build resource")
        bid = build["id"]
        require(re.fullmatch(ID, bid) and (not known or known == bid), "build id changed")
        known = bid
        require(build["projectId"] == project and
                build["name"] == f"projects/{project}/locations/{region}/builds/{bid}",
                "unexpected build resource")
        require(sorted(build["tags"]) == sorted(intent["tags"]), "submission identity mismatch")
        require(all(build["substitutions"].get(k) == v for k, v in intent["inputs"].items()),
                "build substitutions mismatch")
        status = build["status"]
        require(status in ("PENDING", "QUEUED", "WORKING", "SUCCESS", "FAILURE", "INTERNAL_ERROR",
                           "TIMEOUT", "CANCELLED", "EXPIRED", "STATUS_UNKNOWN"), "unknown build status")
        journal(log, "observed", number=number, id=bid, status=status)
        if status in ("PENDING", "QUEUED", "WORKING"):
            continue
        require(status == "SUCCESS", "terminal failure or unknown status, no resubmission")
        sign = "sign-images" if intent["tier"] == "runtime" else "sign-image"
        required = ("push-images" if intent["tier"] == "runtime" else "push-image", "fetch-cosign", sign)
        require(all([s.get("status") for s in build["steps"] if s.get("id") == key] == ["SUCCESS"]
                    for key in required),
                "missing, duplicate or unsuccessful push or signing step")
        return dict(**intent, id=bid, digests=outputs(build, intent["images"]))
    require(False, "read budget exhausted, no resubmission")


def submit(context, directory, args):
    tier = context["tier"]
    config = Path("infra/cloudbuild/" + TIERS[tier][0] + ".yaml")
    require(args[:3] == ["gcloud", "builds", "submit"] and args[-1] == os.environ["BUILD_SOURCE_DIR"],
            "unexpected submit command")
    require("--project=" + context["project"] in args and "--region=" + context["region"] in args,
            "unexpected submission scope")
    config_index = args.index("--config=" + str(config))
    substitutions, = [a.split("=", 1)[1] for a in args if a.startswith("--substitutions=")]
    inputs = dict(pair.split("=", 1) for pair in substitutions.split(","))
    require(inputs.get("_SHORT_SHA") == context["sha"][:10], "incorrect source tag")
    inputs.update(_PROJECT=context["project"], _REGION=context["region"], _REPO=context["repo"])
    raw = config.read_bytes()
    require(raw == (Path(args[-1]) / config).read_bytes(), "config differs from gated archive")
    require(not re.search(rb"^tags\s*:", raw, re.M), "config already defines build tags")
    attempt = "attempt-" + uuid.uuid4().hex
    tags = [attempt, "sha-" + context["sha"], "tier-" + tier, "run-" + context["run"],
            "config-" + hashlib.sha256(raw).hexdigest(),
            "repository-" + hashlib.sha256(context["repository"].encode()).hexdigest()]
    intent = dict(**context, attempt=attempt, tags=tags, inputs=inputs)
    log = directory / "events.jsonl"
    # Keep the public record independent of any future build argument values.
    public = {k: v for k, v in intent.items() if k != "inputs"}
    public["inputsHash"] = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    journal(log, "intent", **public)
    with tempfile.NamedTemporaryFile(dir=directory.parent.parent, suffix=".yaml") as cfg:
        cfg.write(raw + b"\ntags: " + json.dumps(tags).encode() + b"\n")
        cfg.flush()
        args[config_index] = "--config=" + cfg.name
        result = subprocess.run(args, stdout=subprocess.PIPE, text=True, check=False)
    ack = result.stdout.strip()
    if ack and not re.fullmatch(ID, ack):
        journal(log, "malformed_ack", code=result.returncode)
        raise SystemExit("::error::Malformed Cloud Build id")
    journal(log, "submit_returned", code=result.returncode, id=ack or None)
    try:
        receipt = reconcile(intent, ack, log)
    except SystemExit as exc:
        journal(log, "refused", reason=str(exc))
        raise
    except (ValueError, TypeError, KeyError, AttributeError):
        journal(log, "refused", reason="malformed response")
        raise SystemExit("::error::Malformed Cloud Build response") from None
    del receipt["inputs"]
    receipt["inputsHash"] = public["inputsHash"]
    with (directory / "receipt.json").open("x", encoding="utf8") as stream:
        json.dump(receipt, stream, sort_keys=True)
    journal(log, "verified", id=receipt["id"])
    print(receipt["id"])


def main(action, tier, *args):
    os.umask(0o077)
    env = os.environ
    sha = env["TARGET_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and sha[:10] == env["SHORT_SHA"], "bad target")
    require(tier in TIERS, "unknown tier")
    run = env["GITHUB_RUN_ID"] + "-" + env["GITHUB_RUN_ATTEMPT"]
    require(re.fullmatch("[0-9]+-[0-9]+", run), "bad workflow identity")
    registry = env["GAR_LOCATION"] + "-docker.pkg.dev/" + env["GCP_PROJECT_ID"] + "/" + env["GAR_REPO"]
    tag = ("sha-" if tier == "wsagent" else "") + sha[:10]
    images = [f"{registry}/{image}:{suffix}" for image in TIERS[tier][1].split() for suffix in (tag, "latest")]
    context = dict(sha=sha, tier=tier, run=run, repository=env["GITHUB_REPOSITORY"],
                   project=env["GCP_PROJECT_ID"], region=env["GAR_LOCATION"], repo=env["GAR_REPO"], images=images)
    directory = Path(env["RUNNER_TEMP"]) / "build-receipts" / tier
    if action == "submit":
        directory.mkdir(parents=True, exist_ok=False)  # Never submit twice in this workspace.
        submit(context, directory, list(args))
        return
    require(action == "check", "unknown operation")
    bid, ref, digest = args
    receipt = json.loads((directory / "receipt.json").read_text())
    require(all(receipt.get(k) == v for k, v in context.items()) and receipt["id"] == bid,
            "receipt does not belong to this run and build")
    require(ref in images and ref.endswith(":" + tag) and re.fullmatch(DIGEST, digest),
            "unexpected registry reference or digest")
    matches = receipt["digests"].get(ref) == digest
    journal(directory / "events.jsonl", "registry", ref=ref, digest=digest, matches=matches)
    require(matches, "registry and build output disagree for " + ref)


if __name__ == "__main__":
    main(*sys.argv[1:])
