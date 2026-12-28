#!/usr/bin/env python3
"""Remove only service-matched, zero-traffic deployment tags from past runs.

The main deployment workflow is serialized. The current tag, manual aliases,
revisions with traffic under any alias, and ambiguous snapshots are preserved.
An inspection or cleanup failure is reported separately from delivery health.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

CANDIDATE_TAG = re.compile(r'^probe-[0-9a-f]{12}-\d+-\d+$')


SERVICES = ('amjis-web', 'amjis-sidecar', 'amjis-mcp')


def stale_tags(service_json: dict, keep: str, service: str) -> list[str]:
    """Tags of the deploy-candidate shape, other than `keep`, on entries that carry no traffic."""
    if service not in SERVICES or not CANDIDATE_TAG.fullmatch(keep):
        raise ValueError('unsupported service or keep tag')
    entries = service_json['status']['traffic']
    live = set()
    total = 0
    tagged = {}
    for entry in entries:
        revision = entry['revisionName']
        percent = entry.get('percent', 0)
        if not revision or type(percent) is not int or not 0 <= percent <= 100:
            raise ValueError('invalid traffic snapshot')
        if percent:
            live.add(revision)
            total += percent
        tag = entry.get('tag')
        if tag:
            if tag in tagged:
                raise ValueError('ambiguous tag')
            tagged[tag] = revision
    if total != 100:
        raise ValueError('incomplete traffic snapshot')
    return sorted(tag for tag, revision in tagged.items()
                  if tag != keep and CANDIDATE_TAG.fullmatch(tag)
                  and revision == f'{service}-{tag}' and revision not in live)


def _gcloud(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(['gcloud', *args], capture_output=True, text=True, timeout=300)


def sweep(service: str, keep: str, region: str, project: str, dry_run: bool = False, gcloud=_gcloud) -> list[str]:
    if service not in SERVICES or not CANDIDATE_TAG.fullmatch(keep):
        raise ValueError('unsupported service or keep tag')
    where = ['--region', region, '--project', project]
    described = gcloud(['run', 'services', 'describe', service, *where, '--format=json(status.traffic)'])
    if described.returncode != 0:
        print(f'::warning::stale-tag sweep: could not read {service}: {described.stderr.strip()[:300]}')
        return []
    tags = stale_tags(json.loads(described.stdout), keep, service)
    if not tags:
        print(f'stale-tag sweep: {service} has no stale candidate tags')
        return []
    print(f'stale-tag sweep: {service}: selected {len(tags)} stale candidate tag(s): {", ".join(tags)}')
    if dry_run:
        return tags
    removed = gcloud(['run', 'services', 'update-traffic', service, *where, f'--remove-tags={",".join(tags)}', '--quiet'])
    if removed.returncode != 0:
        print(f'::warning::stale-tag sweep: could not remove tags from {service}: {removed.stderr.strip()[:300]}')
        return []
    return tags


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description='Remove stale zero-traffic probe-* candidate tags from a Cloud Run service.')
    ap.add_argument('--service', required=True, choices=SERVICES)
    ap.add_argument('--keep', required=True, help="this run's own candidate tag (never removed)")
    ap.add_argument('--region', default='asia-south1')
    ap.add_argument('--project', default='madhav-astrology')
    ap.add_argument('--dry-run', action='store_true')
    ns = ap.parse_args(argv)
    try:
        sweep(ns.service, ns.keep, ns.region, ns.project, ns.dry_run)
    except Exception as exc:  # never fail a deploy over housekeeping
        print(f'::warning::stale-tag sweep: {ns.service}: {exc}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
