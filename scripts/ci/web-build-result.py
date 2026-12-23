"""Run the existing blocking web submit; stdout is reserved for its build UUID."""
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
STATES = {"STATUS_UNKNOWN", "PENDING", "QUEUED", "WORKING", "SUCCESS", "FAILURE",
          "INTERNAL_ERROR", "TIMEOUT", "CANCELLED", "EXPIRED"}
STEPS = {"prime-cache", "build-web", "verify-runtime-mode", "fetch-cosign",
         "push-image", "sign-image", "scan-image"}


def candidates(stream, *patterns):
    # Drain both pipes, discarding raw lines (including oversized ones).
    ids = set()
    only_matches = True
    while line := stream.readline(8192):
        if not line.endswith(b"\n") and len(line) == 8192:
            only_matches = False
            while line and not line.endswith(b"\n"):
                line = stream.readline(8192)
            continue
        text = line.decode("ascii", "replace").strip()
        for pattern in patterns:
            match = pattern.fullmatch(text)
            if match:
                if len(ids) < 2:
                    ids.add(match.group(1))
                break
        else:
            if text:
                only_matches = False
    return ids, only_matches


def duration(start, end):
    try:
        seconds = (datetime.fromisoformat(end.replace("Z", "+00:00")) -
                   datetime.fromisoformat(start.replace("Z", "+00:00"))).total_seconds()
        return f"{seconds:.1f} s" if seconds >= 0 else "unknown"
    except (AttributeError, ValueError, TypeError, OverflowError):
        return "unknown"


def state(value):
    return value if isinstance(value, str) and value in STATES else "unknown"


def report(build_id, project, region):
    lines = ["### Web Cloud Build"]
    if build_id:
        lines.append(f"- Build ID: `{build_id}`")
        try:
            result = subprocess.run(
                ["gcloud", "builds", "describe", build_id, "--project=" + project, "--region=" + region,
                 "--format=json(id,status,createTime,startTime,finishTime,steps.id,steps.status,steps.timing)"],
                capture_output=True, check=True, timeout=15)
            build = json.loads(result.stdout)
            if build["id"] != build_id:
                raise ValueError("Unmatched build")
            details = [f"- Status: {state(build.get('status'))}",
                       f"- Creation to finish: {duration(build.get('createTime'), build.get('finishTime'))}",
                       f"- Execution duration: {duration(build.get('startTime'), build.get('finishTime'))}"]
            for step in build.get("steps", []):
                if step.get("id") in STEPS:
                    timing = step.get("timing") or {}
                    details.append(f"- {step['id']}: {state(step.get('status'))}, " +
                                   duration(timing.get("startTime"), timing.get("endTime")))
            lines.extend(details)
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, AttributeError):
            lines.append("- Build metadata unavailable.")
    else:
        lines.append("- Unambiguous submission ID unavailable; build metadata unavailable.")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        summary.write("\n".join(lines) + "\n")


def main(args):
    if args[:3] != ["gcloud", "builds", "submit"]:
        return 2
    project, region = os.environ["GCP_PROJECT_ID"], os.environ["GAR_LOCATION"]
    created = re.compile(r"Created \[https://cloudbuild\.googleapis\.com/v1/projects/" +
                         re.escape(project) + "/locations/" + re.escape(region) +
                         r"/builds/(" + UUID + r")\]\.")
    failed = re.compile(r'ERROR: \(gcloud\.builds\.submit\) build (' + UUID +
                        r') completed with status "[A-Z_]+"\.?')
    try:
        proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        return 127
    except PermissionError:
        return 126
    with ThreadPoolExecutor(max_workers=1) as pool:
        notices = pool.submit(candidates, proc.stderr, created, failed)
        ids, clean_stdout = candidates(proc.stdout, re.compile("(" + UUID + ")"))
        created_ids, _ = notices.result()
    code = proc.wait()
    # Noise can disqualify stdout as evidence, but cannot erase a conflicting ID.
    observed = ids | created_ids
    build_id = None
    if len(observed) == 1 and (clean_stdout or created_ids):
        build_id = next(iter(observed))

    if code == 0:
        if build_id and build_id in ids:
            print(build_id)
        else:
            # Leave WEB_BUILD_ID empty for the existing rebuilt-tier gate.
            print("Web submit succeeded without an unambiguous result ID.", file=sys.stderr)
    else:
        try:
            report(build_id, project, region)
        except Exception:  # Presentation must never replace the blocking submit verdict.
            print("Web build diagnostic unavailable.", file=sys.stderr)
    return code if code >= 0 else 128 - code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
