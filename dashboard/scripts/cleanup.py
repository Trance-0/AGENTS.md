"""Remove obsolete dashboard containers and images without touching stored data."""
from __future__ import annotations

import argparse
import json
import logging
import re
import subprocess

log = logging.getLogger("dashboard-cleanup")
SERVICE = "agent-dashboard"
DEPLOYMENT = re.compile(r"agent-dashboard-v\d+\.\d+\.\d+(?:-before-\d{8}T\d{6}Z)?$")
TEMPORARY = re.compile(r"agent-dashboard-(?:smoke|test)-\d+$")


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def inventory():
    ids = docker("ps", "-aq").splitlines()
    return json.loads(docker("inspect", *ids)) if ids else []


def deployment(container):
    name = container["Name"].lstrip("/")
    labels = container["Config"].get("Labels") or {}
    return bool(DEPLOYMENT.fullmatch(name)) and (
        labels.get("com.trance0.service") == SERVICE
        or container["Config"]["Image"].startswith("agent-dashboard:")
    )


def plan(containers, active=None, rollback=None):
    owned = [c for c in containers if deployment(c)]
    running = [c for c in owned if c["State"]["Running"]]
    if len(running) > 1:
        raise RuntimeError("Cleanup stopped: dashboard/container retention — multiple deployments are running; no containers were removed.")
    if not running:
        raise RuntimeError("Cleanup stopped: dashboard/container retention — no running deployment exists; recovery containers are preserved.")
    current = running[0]
    if active and active not in (current["Id"], current["Name"].lstrip("/")):
        raise RuntimeError("Cleanup stopped: dashboard/container retention — requested active container does not match the running deployment.")
    if current["State"].get("Health", {}).get("Status") != "healthy":
        raise RuntimeError("Cleanup stopped: dashboard/container retention — active deployment has not passed Docker health checks.")
    stopped = sorted((c for c in owned if not c["State"]["Running"]), key=lambda c: c["Created"], reverse=True)
    previous = next((c for c in stopped if rollback in (c["Id"], c["Name"].lstrip("/"))), None) if rollback else next(iter(stopped), None)
    if rollback and previous is None:
        raise RuntimeError("Cleanup stopped: dashboard/container retention — requested rollback container is missing or running.")
    keep = {current["Id"]} | ({previous["Id"]} if previous else set())
    stale = [c for c in owned if c["Id"] not in keep]
    for c in containers:
        labels = c["Config"].get("Labels") or {}
        if TEMPORARY.fullmatch(c["Name"].lstrip("/")) and not c["State"]["Running"] and (labels.get("com.trance0.service") == SERVICE or c["Config"]["Image"].startswith("agent-dashboard:")):
            stale.append(c)
    return current, previous, stale


def cleanup(active=None, rollback=None, apply=False):
    current, previous, stale = plan(inventory(), active, rollback)
    log.info("Retention selected: dashboard/cleanup — active=%s rollback=%s obsolete=%d apply=%s", current["Name"], previous["Name"] if previous else "none", len(stale), apply)
    if previous and apply:
        docker("update", "--restart=no", previous["Id"])
    for c in stale:
        log.info("Obsolete container: dashboard/cleanup — %s", c["Name"])
        if apply:
            # No force and no volume removal: a concurrently started container fails safely.
            docker("rm", c["Id"])
    remaining = inventory() if apply else [c for c in inventory() if c["Id"] not in {x["Id"] for x in stale}]
    used = {c["Image"] for c in remaining}
    images = docker("image", "ls", "--no-trunc", "--format", "{{json .}}", "agent-dashboard").splitlines()
    for line in images:
        item = json.loads(line)
        if item["ID"] in used or item["Tag"] == "<none>":
            continue
        tag = f"{item['Repository']}:{item['Tag']}"
        log.info("Unused image: dashboard/cleanup — %s", tag)
        if apply:
            docker("image", "rm", tag)
    # Labeled untagged build images are safe only when no container references them.
    dangling = docker("image", "ls", "-q", "--no-trunc", "--filter", "dangling=true", "--filter", f"label=com.trance0.service={SERVICE}").splitlines()
    for image in set(dangling) - used:
        log.info("Unused build image: dashboard/cleanup — %s", image)
        if apply:
            docker("image", "rm", image)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Remove the listed resources; default is preview only.")
    parser.add_argument("--active")
    parser.add_argument("--rollback")
    args = parser.parse_args()
    cleanup(args.active, args.rollback, args.apply)
