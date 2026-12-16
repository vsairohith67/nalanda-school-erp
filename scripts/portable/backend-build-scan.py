"""Private same-job input qualification. No launch, signing, admission or registry push.

This finite caller intentionally stops before product build when base bytes,
scanner completeness or bundled-library vendor applicability are unresolved.
A base PASS alone is never production image qualification.
"""
import datetime as dt
import hashlib
import io
import json
import os
import platform
import posixpath
import re
import shutil
import sys
import signal
import stat
import subprocess
import tarfile
import time
import urllib.request
from pathlib import Path

CLASSIFICATION = 'BUILD_SCAN_ONLY_NOT_ADMITTED'
DIGEST = re.compile(r'^sha256:[a-f0-9]{64}$')
PRIVATE_LIMIT = 256 * 1024 * 1024
MAX_IMAGE = 1024 * 1024 * 1024
RUNTIME = 'gcr.io/distroless/nodejs24-debian13:nonroot@sha256:9eeb7f5887d0e239e78264b06f7f11d2e14be534050481803a9e4728fcdd278e'
BUILDER = 'node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df'

# Only fixed guard IDs from the existing retention preflight may be public.
# Never stringify an arbitrary exception or expose its paths/arguments.
PUBLIC_PREFLIGHT_GUARDS = frozenset((
    'EPHEMERAL_EXACT_HEAD_CI_REQUIRED',
    'HOST_UNSAFE',
    'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID',
    'RUN_IDENTITY_REQUIRED',
    'COMMITTED_CLEAN_SOURCE_REQUIRED',
    'BASE_CANDIDATE_UNKNOWN',
    'BASE_CANDIDATE_CONFIG_UNSAFE',
    'BASE_CANDIDATE_CONFIG_CHANGED',
    'BASE_CANDIDATE_AUTHORITY_INVALID',
    'BASE_CANDIDATE_WINDOW_CHANGED',
    'PRIOR_RETENTION_WINDOW_UNSAFE',
    'PRIOR_RETENTION_WINDOW_UNCOMMITTED',
    'PRIOR_RETENTION_WINDOW_CHANGED',
    'BASE_CANDIDATE_EVENT_REQUIRED',
    'REPORT_UNSAFE',
    'BASE_CANDIDATE_EVENT_IDENTITY',
    'BASE_CANDIDATE_EVENT_TIME',
    'BASE_CANDIDATE_EVENT_OUTSIDE_WINDOW',
    'BASE_CANDIDATE_PIN_CHANGED',
    'BASE_CANDIDATE_CONTRACT_CHANGED',
    'BASE_CANDIDATE_PLATFORM_MISSING',
    'PRIOR_CANDIDATE_REQUIRED',
    'PRIOR_CONFIG_UNSAFE',
    'PRIOR_CONFIG_SUBSTITUTED',
    'PRIOR_GRAPH_SUBSTITUTED',
    'PRIOR_PRODUCER_SUBSTITUTED',
    'PRIOR_INPUT_UNSAFE',
    'PRIOR_INPUT_UNCOMMITTED',
    'PRIOR_ARCH_INVALID',
    'PRIOR_IDENTITY_INVALID',
    'PRIOR_REPORT_SUBSTITUTED',
    'PRIOR_REPORT_IDENTITY_INVALID',
    'PRIOR_BLOCK_REQUIRED',
    'PRIOR_MATERIAL_CHANGED',
    'PRIOR_REPORTS_INCOMPLETE',
    'PRIOR_POLICY_CHANGED',
))

def preflight_refusal_lines(error):
    generic = ('BUILD_SCAN_ONLY_NOT_ADMITTED_PREFLIGHT_REFUSED',)
    if (type(error) is ValueError and len(error.args) == 1
            and type(error.args[0]) is str and error.args[0] in PUBLIC_PREFLIGHT_GUARDS):
        return generic + ('BUILD_SCAN_PREFLIGHT_GUARD=' + error.args[0],)
    return generic

def check(value, code):
    if not value:
        raise ValueError(code)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def stamp():
    return dt.datetime.now(dt.timezone.utc).isoformat()

def write(file, data):
    with open(file, 'xb') as f:
        os.chmod(file, 0o600)
        f.write(data if isinstance(data, bytes) else (json.dumps(data, sort_keys=True) + '\n').encode())

def read_json(file):
    check(file.is_file() and not file.is_symlink() and file.stat().st_size <= PRIVATE_LIMIT, 'REPORT_UNSAFE')
    return json.loads(file.read_bytes())

def member_safe(m, tools=False):
    name = m.name.removeprefix('./')
    if name in ('', '.') and m.isdir():
        return '.'
    check(name and not name.startswith('/') and '\\' not in name and all(p != '..' for p in name.split('/')), 'ARCHIVE_PATH_UNSAFE')
    check(m.isfile() or m.isdir() or (not tools and (m.issym() or m.islnk())), 'ARCHIVE_TYPE_UNSAFE')
    if m.issym() or m.islnk():
        target = posixpath.normpath(posixpath.join(posixpath.dirname(name) if m.issym() else '', m.linkname))
        # Absolute image links are inspected as virtual-root links; never materialized.
        check('\\' not in m.linkname and not target.startswith('../') and target != '..', 'ARCHIVE_LINK_UNSAFE')
    return name

def unpack_tools(data, destination):
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        entries = archive.getmembers()
        check(len(entries) < 2000 and sum(m.size for m in entries) < PRIVATE_LIMIT * 4, 'TOOL_ARCHIVE_BOUND')
        for m in entries:
            name = member_safe(m, True)
            target = destination / name
            if m.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o700)
            else:
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                write(target, archive.extractfile(m).read())
                os.chmod(target, 0o700 if m.mode & 0o111 else 0o600)

def request(url, limit=PRIVATE_LIMIT, headers=None):
    check(url.startswith('https://'), 'HTTPS_REQUIRED')
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=90) as response:
        check(response.geturl().startswith('https://'), 'HTTPS_REDIRECT_REQUIRED')
        data = response.read(limit + 1)
        check(len(data) <= limit, 'ACQUISITION_BOUND')
        return data

def descriptor(data, d):
    check(DIGEST.fullmatch(d.get('digest', '')) and len(data) == d.get('size') and 'sha256:' + sha(data) == d['digest'], 'DESCRIPTOR_SUBSTITUTED')

def select_platform(index, arch):
    candidates = [d for d in index.get('manifests', []) if d.get('platform', {}).get('os') == 'linux' and d['platform'].get('architecture') == arch]
    check(len(candidates) == 1, 'ARCHITECTURE_AMBIGUOUS')
    return candidates[0]

def prior_retention_window(source):
    """5A metadata retention only; never a renewed material acquisition window."""
    file = Path('config/current-candidate-qualification-5a-window.json')
    st = file.lstat()
    check(stat.S_ISREG(st.st_mode) and not file.is_symlink() and st.st_nlink == 1 and st.st_size <= 32768, 'PRIOR_RETENTION_WINDOW_UNSAFE')
    raw = file.read_bytes()
    check(subprocess.check_output(['git', 'show', source + ':config/current-candidate-qualification-5a-window.json']) == raw, 'PRIOR_RETENTION_WINDOW_UNCOMMITTED')
    check(sha(raw) == '95ec4647b412a126033ac0fd7cc9bc8db8c774aa2c571b95b6551bd63eee5fcf', 'PRIOR_RETENTION_WINDOW_CHANGED')
    return json.loads(raw)


def selected_base_candidate(source, arch, *, retention_only=False):
    """A single reviewed, committed investigation target; never production pins."""
    key = os.getenv('BASE_CANDIDATE_ID', '')
    if not key:
        return None
    check(key == 'official-node-alpine324', 'BASE_CANDIDATE_UNKNOWN')
    file = Path('config/runtime-base-candidates.json')
    check(not file.is_symlink() and file.stat().st_size <= 32768, 'BASE_CANDIDATE_CONFIG_UNSAFE')
    raw = file.read_bytes()
    check(subprocess.check_output(['git','show',source+':config/runtime-base-candidates.json']) == raw, 'BASE_CANDIDATE_CONFIG_CHANGED')
    config = json.loads(raw)
    check(config.get('contract') == 'NPS_BASE_ONLY_CANDIDATE_V1' and config.get('assignment') == 'NPS-RELEASE-BLOCKER-REMOVAL-AND-ACCEPTANCE-2A' and config.get('instructionSha256') == 'e4eb9c73a378da990cbd6545f36cf88f60395036cff242c004c64bd86be63091', 'BASE_CANDIDATE_AUTHORITY_INVALID')
    check(config.get('eventStartInclusiveUtc') == '2026-10-09T03:09:05.000Z' and config.get('eventEndExclusiveUtc') == '2026-10-09T13:09:05.000Z', 'BASE_CANDIDATE_WINDOW_CHANGED')
    window = prior_retention_window(source) if retention_only else config
    check(os.getenv('GITHUB_EVENT_NAME') == 'pull_request' and os.getenv('GITHUB_RUN_ATTEMPT') == '1', 'BASE_CANDIDATE_EVENT_REQUIRED')
    event = read_json(Path(os.environ['GITHUB_EVENT_PATH']))
    pr = event.get('pull_request', {})
    check(event.get('action') == 'synchronize' and event.get('number') == 28 and pr.get('number') == 28 and pr.get('head', {}).get('sha') == source and pr['head'].get('ref') == 'release/recovery-integration-1a' and pr['head'].get('repo', {}).get('full_name') == 'vsairohith67/nalanda-school-erp' and pr.get('base', {}).get('repo', {}).get('full_name') == 'vsairohith67/nalanda-school-erp', 'BASE_CANDIDATE_EVENT_IDENTITY')
    when = pr.get('updated_at', '')
    check(isinstance(when,str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z', when), 'BASE_CANDIDATE_EVENT_TIME')
    event_time = dt.datetime.fromisoformat(when.replace('Z','+00:00')).isoformat(timespec='milliseconds').replace('+00:00','Z')
    admitted = (window['eventStartInclusiveUtc'] <= event_time and (retention_only or event_time < window['eventEndExclusiveUtc']))
    check(admitted, 'BASE_CANDIDATE_EVENT_OUTSIDE_WINDOW')
    candidate = config.get('candidates', {}).get(key, {})
    digest = 'sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1'
    check(candidate.get('image') == 'docker.io/library/node:24.21.0-alpine3.24@'+digest and candidate.get('indexDigest') == digest and candidate.get('sourceGitCommit') == '93a7bafc324a85ac1ee461604cff87cffacb6d7a' and candidate.get('sourceDockerfileSha256') == '13d963885341e2bacab8c72cca9b314152d44747e03d88855e8ce06f8a99fe68', 'BASE_CANDIDATE_PIN_CHANGED')
    check(candidate.get('nodeVersion') == '24.21.0' and candidate.get('nodePath') == 'usr/local/bin/node' and candidate.get('packageFormat') == 'apk' and candidate.get('candidateOnly') is True and candidate.get('productionCompatible') is False and candidate.get('defaultUser') == '' and candidate.get('entrypoint') == ['docker-entrypoint.sh'], 'BASE_CANDIDATE_CONTRACT_CHANGED')
    check(arch in candidate.get('platforms', {}), 'BASE_CANDIDATE_PLATFORM_MISSING')
    return dict(candidate, id=key, configSha256=sha(raw))

def base_registry(candidate):
    headers = {'Accept':'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'}
    if candidate is None:
        return 'https://gcr.io/v2/distroless/nodejs24-debian13/', headers
    # Standard anonymous pull authentication, fixed publisher/repository only.
    token = json.loads(request('https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull', 32768)).get('token')
    check(isinstance(token,str) and 1 <= len(token) <= 16384, 'BASE_REGISTRY_TOKEN_INVALID')
    headers['Authorization'] = 'Bearer '+token
    return 'https://registry-1.docker.io/v2/library/node/', headers

def apk_packages(raw):
    check(len(raw) <= 4*1024*1024, 'PACKAGE_RECORD_BOUND')
    packages = {}
    for record in raw.decode('utf8').split('\n\n'):
        fields = dict(line.split(':',1) for line in record.splitlines() if ':' in line)
        if 'P' in fields:
            check('V' in fields and fields['P'] not in packages, 'APK_PACKAGE_RECORD_INVALID')
            packages[fields['P']] = fields['V']
    check(packages, 'APK_PACKAGE_DATABASE_MISSING')
    return packages

def canonical_candidate_name(member):
    name=member_safe(member)
    if member.isdir(): name=name.rstrip('/') or '.'
    check(name == posixpath.normpath(name) and (name == '.' or all(part not in ('','.','..') for part in name.split('/'))), 'CANDIDATE_PATH_NONCANONICAL')
    return name

def final_candidate_regular(inventory, retained, name):
    check(inventory.get(name,{}).get('type') == 'file' and name in retained, 'FINAL_CANDIDATE_FILE_MISSING')
    parent=posixpath.dirname(name)
    while parent:
        check(parent not in inventory or inventory[parent]['type'] == 'directory', 'FINAL_CANDIDATE_ANCESTOR_INVALID')
        parent=posixpath.dirname(parent)
    return retained[name]

def finding_origin(tool, report, match):
    """Classify image locations only. Do not infer provenance from package names."""
    if not isinstance(match, dict):
        return 'ambiguous'

    def classify(path):
        # Trivy may omit the image's leading slash. Never normalize bad segments.
        if not isinstance(path, str) or not 1 <= len(path) <= 4096:
            return 'ambiguous'
        parts = path.removeprefix('/').split('/')
        if any(p in ('.', '..') or not re.fullmatch(r'[A-Za-z0-9@_.+~-]{1,255}', p)
               for p in parts):
            return 'ambiguous'
        if parts[:5] == ['usr', 'local', 'lib', 'node_modules', 'npm']:
            return 'npm_bundle'
        if parts[:2] == ['opt', 'yarn-v1.22.22']:
            return 'yarn_bundle'
        return 'other'

    groups = set()
    if tool == 'trivy' and isinstance(report, dict):
        target = report.get('Target')
        # Node.js is a result group, not a location. It cannot identify a bundle.
        if target != 'Node.js':
            groups.add(classify(target))
        if 'PkgPath' in match:
            groups.add(classify(match['PkgPath']))
    elif tool == 'grype':
        artifact = match.get('artifact')
        locations = artifact.get('locations') if isinstance(artifact, dict) else None
        if not isinstance(locations, list) or not 1 <= len(locations) <= 256:
            return 'ambiguous'
        for location in locations:
            if not isinstance(location, dict):
                return 'ambiguous'
            groups.add(classify(location.get('path')))
            if 'accessPath' in location:
                groups.add(classify(location['accessPath']))
    return groups.pop() if len(groups) == 1 else 'ambiguous'


# Source inventory from nodejs/node@5ce7963b998f5e944b6f18def1dbe23e7e2e164d
# deps/npm/package.json and the recursive deps/npm/node_modules Git tree.
NPM_ROOT = 'usr/local/lib/node_modules/npm/'
PUBLIC_NPM_MAPPING = 'b08d1aa2d92d5d4b4384b2fd90fb820bab76392cc780a2f8a04886a398f8f6e3'
PUBLIC_NPM_COUNT = 184


def npm_manifest(name):
    return name.startswith(NPM_ROOT) and posixpath.basename(name) == 'package.json'


def finding_evidence(tool, report, match):
    """Private lookup key for a corroborated package, never a public report value."""
    if tool == 'trivy':
        if report.get('Class') == 'os-pkgs' and report.get('Type') == 'alpine':
            return 'apk'
        if report.get('Class') != 'lang-pkgs' or report.get('Type') != 'node-pkg':
            return None
        paths = [report.get('Target')] if report.get('Target') != 'Node.js' else []
        if 'PkgPath' in match:
            paths.append(match['PkgPath'])
    elif tool == 'grype':
        artifact = match.get('artifact', {})
        if artifact.get('type') == 'apk':
            return 'apk'
        if artifact.get('type') != 'npm':
            return None
        locations = artifact.get('locations')
        if not isinstance(locations, list) or not 1 <= len(locations) <= 256:
            return None
        paths = []
        for item in locations:
            if not isinstance(item, dict):
                return None
            paths.append(item.get('path'))
            if 'accessPath' in item:
                paths.append(item['accessPath'])
    else:
        return None
    if not paths or finding_origin(tool, report, match) != 'npm_bundle':
        return None
    canonical = {path.removeprefix('/') for path in paths}
    if len(canonical) != 1:
        return None
    name = canonical.pop()
    return name if npm_manifest(name) else None


def public_npm_pairs(inventory, retained, *, by_path=False):
    """Layer digests already verified. Require the complete upstream manifest set too."""
    names = sorted(name for name in inventory if npm_manifest(name))
    if len(names) != PUBLIC_NPM_COUNT:
        return {} if by_path else set()
    mapping = hashlib.sha256()
    for name in names:
        if inventory[name]['type'] != 'file' or name not in retained:
            return {} if by_path else set()
        data = final_candidate_regular(inventory, retained, name)
        if sha(data) != inventory[name].get('sha256'):
            return {} if by_path else set()
        # Git's blob ID is a public identifier inside the pinned SHA256 mapping.
        git_id = hashlib.sha1(b'blob ' + str(len(data)).encode('ascii') + b'\0' + data,
                              usedforsecurity=False).hexdigest()
        mapping.update(name.removeprefix(NPM_ROOT).encode() + b'\0' + git_id.encode('ascii') + b'\n')
    if mapping.hexdigest() != PUBLIC_NPM_MAPPING:
        return {} if by_path else set()
    pairs = {}
    for name in names:
        doc = json.loads(retained[name])
        package, version = doc.get('name'), doc.get('version')
        if isinstance(package, str) and isinstance(version, str):
            pairs[name] = (package, version)
    return pairs if by_path else set(pairs.values())


# Fixed comparisons with the public rows from 8acd1a95 on both platforms.
PRIOR_APK_ADVISORIES = frozenset((
    'CVE-2026-140044', 'CVE-2026-107493', 'CVE-2026-107494', 'CVE-2026-107496',
    'CVE-2026-121482', 'CVE-2026-124709', 'CVE-2026-84786', 'CVE-2026-88823',
    'CVE-2026-95691', 'CVE-2026-95692', 'CVE-2026-4738',
))
APK_TARGETS = {
    'busybox':'1.38.0-r9', 'busybox-binsh':'1.38.0-r9', 'ssl_client':'1.38.0-r9',
    'libcrypto3':'3.5.10-r0', 'libssl3':'3.5.10-r0', 'zlib':'1.4-r0',
}


def assess_alpine_rows(summary, blocked, categories, origins, packages, npm_pairs):
    check(len(blocked) == len(categories) == len(origins), 'FINDING_CLASS_COUNT')
    counts = {k:0 for k in ('npm_bundle','yarn_bundle','other','ambiguous')}
    remaining, classes, public = [], [], []
    for row, category, (origin, proof) in zip(blocked, categories, origins):
        _, _, package, version, _ = row
        apk = (category == 'os' and proof == 'apk' and package in packages
               and packages[package] == version)
        npm = (category == 'language' and origin == 'npm_bundle' and proof is not None
               and npm_pairs.get(proof) == (package,version))
        check(origin in counts, 'FINDING_ORIGIN_INVALID')
        if not apk:
            counts[origin] += 1
        if apk or npm:
            try:
                project_findings([row])
            except ValueError:
                pass  # Still a blocking row. Unsupported identifiers stay private.
            else:
                public.append(row)
                continue
        remaining.append(row)
        classes.append(category)
    summary['findings'] = project_findings(public)
    summary['unpublishedFindingCount'] = len(remaining)
    summary['nonApkOrigins'] = counts
    summary['publicNpmInventoryMatched'] = bool(npm_pairs)
    summary['withheldCounts'] = withheld_counts(remaining, classes)
    summary['targetPackageMatches'] = {name:packages.get(name)==ver for name,ver in APK_TARGETS.items()}
    summary['priorAdvisoryRows'] = sum(row[1] in PRIOR_APK_ADVISORIES for row in blocked)
    check(len(public)+len(remaining) == len(blocked)
          and sum(sum(group.values()) for group in summary['withheldCounts'].values()) == len(remaining),
          'FINDING_CLASS_COUNT')


def record_candidate_member(layer, member, inventory, retained, deadline=None):
    """Inspect complete virtual layers; never extract or execute image files."""
    name = canonical_candidate_name(member)
    deadline = time.monotonic()+900 if deadline is None else deadline
    check(time.monotonic()<deadline, 'LAYER_INSPECTION_BOUND')
    parent, basename = posixpath.split(name)
    if basename.startswith('.wh.'):
        check(member.isfile() and member.size == 0, 'WHITEOUT_RECORD_INVALID')
        target = parent if basename == '.wh..wh..opq' else posixpath.join(parent,basename[4:])
        for old in list(inventory):
            if old == target or old.startswith(target+'/') or (basename == '.wh..wh..opq' and not target):
                inventory.pop(old); retained.pop(old,None)
        return
    retained.pop(name,None)
    if not member.isdir():
        for old in list(inventory):
            if old.startswith(name+'/'):
                inventory.pop(old);retained.pop(old,None)
    record = dict(type='file' if member.isfile() else 'directory' if member.isdir() else 'link', bytes=member.size)
    if member.isfile():
        digest = hashlib.sha256()
        parts = []
        keep = name in ('usr/local/bin/node','lib/apk/db/installed')
        if npm_manifest(name) and member.size <= 256*1024 and len(retained) < 258:
            keep = True
        check(not keep or member.size<=PRIVATE_LIMIT, 'RETAINED_CANDIDATE_FILE_BOUND')
        stream = layer.extractfile(member)
        while True:
            check(time.monotonic()<deadline, 'LAYER_INSPECTION_BOUND')
            chunk = stream.read(1024*1024)
            if not chunk: break
            digest.update(chunk)
            if keep: parts.append(chunk)
        record['sha256'] = digest.hexdigest()
        if keep: retained[name] = b''.join(parts)
    elif member.issym() or member.islnk():
        record['target'] = member.linkname
    inventory[name] = record
    check(len(inventory) <= 100000, 'FINAL_FILESYSTEM_BOUND')

def candidate_layer_members(layer, inventory, retained, budget=None):
    budget=dict(uncompressed=0,deadline=time.monotonic()+900) if budget is None else budget
    members,names=[],set()
    for member in layer:
        budget['uncompressed']+=member.size
        check(len(members)<100000 and member.size<=MAX_IMAGE and budget['uncompressed']<=4*1024**3 and time.monotonic()<budget['deadline'], 'LAYER_INSPECTION_BOUND')
        name=canonical_candidate_name(member)
        check(name not in names, 'CANDIDATE_LAYER_DUPLICATE_PATH')
        names.add(name);members.append(member)
    # Whiteouts affect lower-layer state; new entries are applied afterwards,
    # independent of the whiteout's position inside the archive.
    for member in members:
        if posixpath.basename(canonical_candidate_name(member)).startswith('.wh.'):
            record_candidate_member(layer,member,inventory,retained,budget['deadline'])
    return [member for member in members if not posixpath.basename(canonical_candidate_name(member)).startswith('.wh.')]

def scanner_policy(trivy, grype, sbom, config, exits, metadata, *, categories=None, origins=None):
    check(trivy.get('SchemaVersion') == 2 and trivy.get('Metadata', {}).get('ImageID') == config and isinstance(trivy.get('Results'), list) and trivy['Results'], 'TRIVY_SUBJECT_OR_REPORT_INVALID')
    check(all(isinstance(r,dict) and isinstance(r.get('Target'),str) and isinstance(r.get('Class'),str) for r in trivy['Results']), 'TRIVY_RESULT_INVALID')
    check(any(r.get('Class') == 'os-pkgs' and isinstance(r.get('Type'),str) for r in trivy['Results']), 'OS_COVERAGE_MISSING')
    check(grype.get('source', {}).get('target', {}).get('imageID') == config and isinstance(grype.get('matches'), list) and grype.get('descriptor', {}).get('version') == metadata['grype']['version'], 'GRYPE_SUBJECT_OR_REPORT_INVALID')
    check(sbom.get('spdxVersion', '').startswith('SPDX-') and isinstance(sbom.get('packages'), list) and sbom['packages'], 'SBOM_INCOMPLETE')
    rows = []
    for r in trivy['Results']:
        check(not r.get('ModifiedFindings') and isinstance(r.get('Vulnerabilities', []), list), 'TRIVY_SUPPRESSED_OR_MALFORMED')
        for v in r.get('Vulnerabilities', []):
            if categories is not None:
                group = 'os' if r['Class'] == 'os-pkgs' else 'language' if r['Class'] == 'lang-pkgs' else 'other'
                categories.append(group)
            if origins is not None:
                origins.append((finding_origin('trivy',r,v), finding_evidence('trivy',r,v)))
            rows.append(('trivy', v.get('VulnerabilityID'), v.get('PkgName'), v.get('InstalledVersion'), v.get('Severity', '').upper()))
    check(isinstance(grype.get('ignoredMatches', []), list), 'GRYPE_IGNORED_MALFORMED')
    for m in grype['matches'] + grype.get('ignoredMatches', []):
        v, a = m.get('vulnerability', {}), m.get('artifact', {})
        if categories is not None:
            kind = a.get('type')
            group = 'os' if kind in ('apk','deb','rpm') else 'language' if kind in ('npm','javascript','python','java-archive','go-module','rust-crate','gem') else 'other'
            categories.append(group)
        if origins is not None:
            origins.append((finding_origin('grype',grype,m), finding_evidence('grype',grype,m)))
        rows.append(('grype', v.get('id'), a.get('name'), a.get('version'), v.get('severity', '').upper()))
    for tool, m in metadata.items():
        updated = dt.datetime.fromisoformat(m['databaseUpdatedAt'].replace('Z', '+00:00'))
        age = (dt.datetime.now(dt.timezone.utc) - updated).total_seconds()
        check(0 <= age <= 72 * 3600 and re.fullmatch(r'[a-f0-9]{64}', m['databaseSha256']), 'DATABASE_STALE_OR_UNKNOWN')
        check(m['ignoreUnfixed'] is False and m['severityThreshold'] == 'HIGH', 'SCANNER_POLICY_CHANGED')
        check(exits[tool] in {'trivy': (0, 1), 'grype': (0, 2)}[tool], 'SCANNER_PROCESS_FAILED')
    blocked = [r for r in rows if r[-1] not in ('LOW', 'MEDIUM', 'NEGLIGIBLE')]
    check(all(exits[t] == 0 or any(r[0] == t for r in blocked) for t in exits), 'SCANNER_FAILURE_WITHOUT_VALID_FINDINGS')
    if origins is not None:
        check(len(origins) == len(rows), 'FINDING_CLASS_COUNT')
        origins[:] = [origin for row,origin in zip(rows,origins) if row[-1] not in ('LOW','MEDIUM','NEGLIGIBLE')]
    if categories is not None:
        check(len(categories) == len(rows), 'FINDING_CLASS_COUNT')
        categories[:] = [group for row,group in zip(rows,categories) if row[-1] not in ('LOW','MEDIUM','NEGLIGIBLE')]
    return blocked


def withheld_counts(blocked, categories, packages=None):
    # No free-form values or package identifiers leave the private job.
    counts = {tool:{'os':0, 'language':0, 'other':0} for tool in ('trivy','grype')}
    check(len(categories) == len(blocked), 'FINDING_CLASS_COUNT')
    for row, group in zip(blocked, categories):
        tool, _, name, version, _ = row
        check(tool in counts and group in counts[tool], 'FINDING_CLASS_INVALID')
        if packages is None or packages.get(name) != version:
            counts[tool][group] += 1
    return counts

def scanner_commands(root, layout, bins):
    # Pinned Trivy accepts an OCI directory; its archive input is Docker-specific.
    return {
        'trivy': [bins['trivy'],'image','--cache-dir',str(root/'trivy-db'),'--skip-db-update','--input',str(layout),'--format','json','--output',str(root/'trivy.json'),'--list-all-pkgs','--pkg-types','os,library','--scanners','vuln','--severity','UNKNOWN,HIGH,CRITICAL','--ignore-unfixed=false','--exit-code','1'],
        'grype': [bins['grype'],'oci-dir:'+str(layout),'-o','json','--file',str(root/'grype.json'),'--fail-on','high','--only-fixed=false'],
    }

def capture_reports(root, subject, summary):
    raw_reports = {}
    summary['reports'] = {}
    summary['reportHashes'] = {}
    # Capture every available original report before parsing any report. A missing
    # first report must not erase independent evidence from the other scanner.
    for name in ('trivy.json','grype.json','sbom.json','scanner-metadata.json'):
        file = root/name
        receipt = dict(subject=subject,name=name,status='MISSING')
        try:
            st = file.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > PRIVATE_LIMIT:
                receipt['status'] = 'UNSAFE'
            else:
                raw = file.read_bytes()
                check(len(raw) == st.st_size and len(raw) <= PRIVATE_LIMIT, 'REPORT_BYTES_CHANGED')
                raw_reports[name] = raw
                receipt.update(status='CAPTURED',bytes=len(raw),sha256=sha(raw),capturedBeforeParse=stamp())
                summary['reportHashes'][name] = sha(raw)
        except FileNotFoundError:
            pass
        except Exception:
            receipt['status'] = 'UNSAFE'
        write(root/(name+'.bytes-receipt.json'),receipt)
        summary['reports'][name] = {k:v for k,v in receipt.items() if k not in ('subject','name','capturedBeforeParse')}
    parsed = {}
    for name, raw in raw_reports.items():
        try:
            value = json.loads(raw)
            check(isinstance(value,dict), 'REPORT_OBJECT_REQUIRED')
            parsed[name] = value
            summary['reports'][name]['status'] = 'JSON_PARSED'
        except Exception:
            summary['reports'][name]['status'] = 'JSON_INVALID'
    check(len(raw_reports) == 4, 'REPORT_COLLECTION_INCOMPLETE')
    check(len(parsed) == 4, 'REPORT_PARSE_INVALID')
    return parsed

def project_findings(rows):
    check(len(rows) <= 100, 'PUBLIC_FINDING_BOUND')
    output = []
    for tool, advisory, package, version, severity in rows:
        check(tool in ('trivy', 'grype') and re.fullmatch(r'(CVE-\d{4}-\d{4,10}|GHSA-[a-z0-9-]{14})', advisory or ''), 'PUBLIC_ADVISORY_REJECTED')
        check(re.fullmatch(r'[A-Za-z0-9@_+./:~=-]{1,140}', package or '') and re.fullmatch(r'[A-Za-z0-9_+.:~=-]{1,100}', version or ''), 'PUBLIC_PACKAGE_REJECTED')
        check(severity in ('HIGH', 'CRITICAL', 'UNKNOWN', ''), 'PUBLIC_SEVERITY_REJECTED')
        output.append(dict(tool=tool, advisory=advisory, package=package, version=version, severity=severity or 'UNKNOWN'))
    return output

def finish_input_inspection(summary, blocked):
    """Current input boundary, not a future approval/result-file protocol.

    OS scanner success cannot qualify bundled Node, the builder or frontend.
    Keep this refusal independent from later product/native admission. There
    is deliberately no callback, ready flag or alternate executable caller.
    """
    if blocked:
        summary['result'] = 'BACKEND_BUILD_SCAN_FINDINGS_CONFIRMED_BLOCKED'
        summary['base'] = 'BLOCKING_FINDINGS_CONFIRMED'
    else:
        summary['base'] = 'SCANNER_CHECKS_PASS_VENDOR_APPLICABILITY_INCOMPLETE'
        summary['boundary'] = 'NODE_BUNDLED_ZLIB_CURRENT_SOURCE_BACKPORT_EVIDENCE_REQUIRED'
        summary['productCaller'] = 'NOT_IMPLEMENTED_PENDING_INPUT_QUALIFICATION'

def validate_owner(root, parent, identity):
    check(root.parent == parent and root.resolve() == root and parent.resolve() == parent and not root.is_symlink(), 'CLEANUP_PATH_UNSAFE')
    check(read_json(root / 'owner.json') == identity and root.stat().st_uid == os.getuid(), 'CLEANUP_OWNER_MISMATCH')
    for directory, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            item=Path(directory)/name;st=item.lstat()
            check(not item.is_symlink() and st.st_uid == os.getuid() and (stat.S_ISDIR(st.st_mode) or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)), 'CLEANUP_DESCENDANT_UNSAFE')

def private_process(root, summary, unsettled):
    counter = 0
    def process(label, args, env=None, timeout=900, subject=None):
        nonlocal counter
        counter += 1
        out, err = root / (str(counter) + '.stdout'), root / (str(counter) + '.stderr')
        start, clock = stamp(), time.monotonic()
        effective = {k:v for k,v in os.environ.items() if k in ('PATH','LANG')}
        for key,directory in [('HOME','home'),('TMPDIR','temp'),('XDG_CACHE_HOME','cache'),('SYFT_CACHE_DIR','syft-cache')]:
            destination=root/directory;destination.mkdir(mode=0o700,exist_ok=True);effective[key]=str(destination)
        effective.update(env or {})
        with open(out,'xb') as stdout, open(err,'xb') as stderr:
            os.chmod(out,0o600);os.chmod(err,0o600)
            child = subprocess.Popen(args, stdout=stdout, stderr=stderr, env=effective, start_new_session=True)
            unsettled.add(child.pid)
            timed_out = False
            try:
                deadline = time.monotonic() + timeout
                while child.poll() is None:
                    if out.stat().st_size + err.stat().st_size > PRIVATE_LIMIT or time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(args, timeout)
                    time.sleep(0.1)
            except subprocess.TimeoutExpired:
                timed_out=True
                try: os.killpg(child.pid,signal.SIGTERM)
                except ProcessLookupError: pass
                try: child.wait(timeout=3)
                except subprocess.TimeoutExpired: pass
                try: os.killpg(child.pid,getattr(signal,'SIGKILL',9))
                except ProcessLookupError: pass
                child.wait(timeout=10)
        # Descendants must not outlive a leader, including on successful exit.
        try:
            os.killpg(child.pid, 0)
        except ProcessLookupError:
            pass
        else:
            os.killpg(child.pid,signal.SIGTERM);time.sleep(0.5)
            try: os.killpg(child.pid,getattr(signal,'SIGKILL',9))
            except ProcessLookupError: pass
        # Refuse cleanup if any live descendant still owns this process group.
        group_live=False
        for proc in Path('/proc').iterdir():
            if not proc.name.isdigit(): continue
            try:
                fields=(proc/'stat').read_text().rsplit(')',1)[1].split()
                if int(fields[2])==child.pid and fields[0]!='Z': group_live=True
            except (FileNotFoundError,ProcessLookupError): pass
        if not group_live: unsettled.discard(child.pid)
        raw_out, raw_err = out.read_bytes(), err.read_bytes()
        receipt = dict(command=args, subject=subject, start=start, end=stamp(), durationMs=round((time.monotonic()-clock)*1000), exit=child.returncode if child.returncode >= 0 else None, signal=-child.returncode if child.returncode < 0 else None, timedOut=timed_out, stdoutBytes=len(raw_out), stdoutSha256=sha(raw_out), stderrBytes=len(raw_err), stderrSha256=sha(raw_err))
        write(root / (str(counter) + '.receipt.json'), receipt)  # BEFORE caller parses either stream.
        summary['processes'].append(dict(stage=label, exit=receipt['exit'], signal=receipt['signal'], durationMs=receipt['durationMs'], stdoutBytes=len(raw_out), stdoutSha256=sha(raw_out), stderrBytes=len(raw_err), stderrSha256=sha(raw_err)))
        check(not group_live, 'PROCESS_GROUP_UNRECONCILED')
        check(not timed_out and len(raw_out)+len(raw_err) <= PRIVATE_LIMIT, 'PROCESS_BOUND_OR_TIMEOUT')
        return child.returncode, raw_out
    return process

# One PR #28 synchronization, two serial native runners. This only permits
# collection for a replacement base, never production admission.
ALPINE_PARENT = '8acd1a959dc4cc27a82566f465858d3d7c03d680'
ALPINE_REVISION = 'b2c4882ec26580c99b471818debd76e04aac40d7'
ALPINE_INDEX = 'sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4'
# docker-library/repo-info@9beca99a969fc48464aa75aa5673c42e6585ccd4
# repos/node/remote/24.24.0-alpine3.25.md. Hash the raw index before reading
# descriptor sizes, annotations and platform from it. Each manifest binds the
# complete config descriptor and ordered layers. Check their independent pins.
ALPINE_PINS = {
    'amd64': {
        'manifest': 'sha256:f20c179292581ef2924be1cd1ccbde34a37d485fe5fa4abeca0cb703c3b20b53',
        'config': 'sha256:6d148c640b1e614c0f92fe98d9177a790d0caeaa0536de03b86873249fe1eb55',
        'layers': [
            'sha256:916b0eb93fdee80c2fba4dbe91e5d1bec47c7d8424a3a15ad7f7526b3032a30b',
            'sha256:3657a7aaa0e0d001cdb443efe10f07ebbba8eb7256415a36b07541b1c13b1051',
            'sha256:487164e95a662de394cc9bd2a8b1a331e06801976f93a82797634478c9800b58',
            'sha256:7b62b8e38beab85244cc1306cc9aeacc9909777a56116a30f2ca2618e58d1c90'
        ],
        'size': 62802486
    },
    'arm64': {
        'manifest': 'sha256:622c3b0e8242fe25743fa3f3fcf8bc42470da7a3498d40cb67565acea70951c8',
        'config': 'sha256:25eceedebad734fcbcf7b563d16fe86b3d30cf4b7cd526e581a5b0556d94a095',
        'layers': [
            'sha256:9da433b04da59ef99c04cb4adb18de4b272fa6f5116efa4eb779876d95e50f39',
            'sha256:899ab5687e22168990b7296af3f6c39795d2848d5d036c87a053dcf00851ec9c',
            'sha256:4e20e3c0ec3a414c79728f0d06e8b683e8c2039b973256eb2042197f19b4a11b',
            'sha256:99ee7f0c39592e6f93471d8cedcc0f64fde066263e459d920f1ceac80c545f0f'
        ],
        'size': 62420599
    }
}


def check_alpine_event(event, source, parent, now):
    pr = event.get('pull_request', {})
    head, base = pr.get('head', {}), pr.get('base', {})
    repo = 'vsairohith67/nalanda-school-erp'
    check(event.get('action') == 'synchronize' and event.get('number') == pr.get('number') == 28
          and parent == event.get('before') == ALPINE_PARENT and source != parent
          and re.fullmatch('[a-f0-9]{40}', source) and event.get('after') == head.get('sha') == source
          and head.get('ref') == 'release/recovery-integration-1a' and base.get('ref') == 'main'
          and head.get('repo', {}).get('full_name') == base.get('repo', {}).get('full_name') == repo,
          'BASE_CANDIDATE_EVENT_IDENTITY')
    when = pr.get('updated_at')
    check(isinstance(when, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z', when),
          'BASE_CANDIDATE_EVENT_TIME')
    start = dt.datetime(2026, 12, 12, 15, 45, 9, tzinfo=dt.timezone.utc)
    end = dt.datetime(2026, 12, 13, 15, 40, tzinfo=dt.timezone.utc)
    check(start <= dt.datetime.fromisoformat(when.replace('Z', '+00:00')) <= now < end,
          'BASE_CANDIDATE_EVENT_OUTSIDE_WINDOW')


def alpine_assessment(source, arch):
    check(os.getenv('GITHUB_EVENT_NAME') == 'pull_request' and os.getenv('GITHUB_RUN_ATTEMPT') == '1'
          and os.getenv('BASE_CANDIDATE_ID') == 'official-node-alpine325'
          and os.getenv('GITHUB_WORKFLOW_REF', '').startswith(
              'vsairohith67/nalanda-school-erp/.github/workflows/portable-staging-foundation.yml@refs/pull/28/'),
          'BASE_CANDIDATE_EVENT_REQUIRED')
    parent = subprocess.check_output(['git', 'show', '-s', '--format=%P', source]).decode().strip()
    check_alpine_event(read_json(Path(os.environ['GITHUB_EVENT_PATH'])), source, parent, dt.datetime.now(dt.timezone.utc))
    paths = subprocess.check_output(['git', 'diff', '--no-renames', '--name-only', '-z', parent, source]).decode()
    check(set(paths.rstrip('\0').split('\0')) == {
        'scripts/portable/backend-build-scan.py', 'tests/backend-build-scan.test.py',
        'config/recovery-integration-source-delta.json', '.github/workflows/portable-staging-foundation.yml'
    }, 'BASE_CANDIDATE_AUTHORITY_INVALID')
    check(arch in ALPINE_PINS, 'BASE_CANDIDATE_PLATFORM_MISSING')
    return dict(id='node-24.24.0-alpine3.25', indexDigest=ALPINE_INDEX, nodeVersion='24.24.0',
                nodePath='usr/local/bin/node', defaultUser='', entrypoint=['docker-entrypoint.sh'],
                sourceGitCommit=ALPINE_REVISION,
                sourceDockerfileSha256='c01582786d289b2686bfd5cc623bf1026933699b6219fd2fa6d35f349252ecb2')


def alpine_metadata(arch, index, selected, manifest, config):
    pin = ALPINE_PINS[arch]
    oci = 'application/vnd.oci.image.'
    check(index.get('mediaType') == oci + 'index.v1+json' and index.get('schemaVersion') == 2
          and manifest.get('schemaVersion') == 2 and manifest.get('mediaType') == oci + 'manifest.v1+json',
          'BASE_METADATA_TYPE')
    variant = 'v8' if arch == 'arm64' else ''
    check(selected['platform'].get('variant', '') == variant and config.get('variant', variant) == variant,
          'BASE_PLATFORM_VARIANT')
    layers = manifest['layers']
    check(len(layers) == len(pin['layers']) and sum(d['size'] for d in layers) == pin['size'],
          'BASE_LAYER_TOTAL')
    for row, expected, kind in [(selected, pin['manifest'], 'manifest.v1+json'),
                                (manifest['config'], pin['config'], 'config.v1+json')] + [
                                    (d, value, 'layer.v1.tar+gzip') for d, value in zip(layers, pin['layers'])]:
        check(row.get('digest') == expected and row.get('mediaType') == oci + kind
              and type(row.get('size')) is int and row['size'] > 0 and 'urls' not in row and 'data' not in row,
              'BASE_DESCRIPTOR_PIN')
    settings = config['config']
    check(settings.get('Cmd') == ['node'] and
          [item for item in settings['Env'] if item.partition('=')[0] == 'NODE_VERSION'] == ['NODE_VERSION=24.24.0'],
          'BASE_CANDIDATE_CONFIG_SUBSTITUTED')
    rootfs = config['rootfs']
    check(rootfs['type'] == 'layers' and len(rootfs['diff_ids']) == len(layers)
          and all(DIGEST.fullmatch(value) for value in rootfs['diff_ids']), 'BASE_ROOTFS_INVALID')


def inspect_runtime_base(*, replacement=False):
    source, arch = os.getenv('EXPECTED_SHA', ''), os.getenv('TARGET_ARCHITECTURE', '')
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and os.getenv('RUNNER_OS') == 'Linux' and os.getenv('GITHUB_REPOSITORY') == 'vsairohith67/nalanda-school-erp' and os.getenv('PORTABLE_CI_EXCEPTION') == 'OWNER_AUTHORIZED', 'EPHEMERAL_EXACT_HEAD_CI_REQUIRED')
    check(not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT') and platform.system() == 'Linux' and os.getuid() != 0, 'HOST_UNSAFE')
    check(re.fullmatch(r'[a-f0-9]{40}', source) and arch in ('amd64', 'arm64') and platform.machine() == {'amd64':'x86_64','arm64':'aarch64'}[arch], 'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID')
    run_id, attempt, job = os.getenv('GITHUB_RUN_ID', ''), os.getenv('GITHUB_RUN_ATTEMPT', ''), os.getenv('GITHUB_JOB', '')
    check(run_id.isdigit() and attempt.isdigit() and job == 'backend-build-scan', 'RUN_IDENTITY_REQUIRED')
    check(subprocess.check_output(['git', 'rev-parse', 'HEAD']).decode().strip() == source and not subprocess.check_output(['git','status','--porcelain']), 'COMMITTED_CLEAN_SOURCE_REQUIRED')
    candidate = alpine_assessment(source, arch) if replacement else selected_base_candidate(source, arch)
    parent = Path(os.environ['RUNNER_TEMP']).resolve()
    check(parent.is_dir() and shutil.disk_usage(parent).free >= 6 * 1024**3, 'RUNNER_DISK_CAPACITY_MISSING')
    identity = dict(classification=CLASSIFICATION, source=source, architecture=arch, runId=run_id, attempt=attempt, job=job)
    root = parent / ('nalanda-build-scan-' + run_id + '-' + attempt + '-' + arch)
    root.mkdir(mode=0o700)
    write(root / 'owner.json', identity)
    summary = dict(identity, tree=subprocess.check_output(['git','show','-s','--format=%T','HEAD']).decode().strip(), started=stamp(), result='BACKEND_BUILD_SCAN_QUALIFICATION_PARTIAL', base='NOT_EXECUTED', product='NOT_BUILT', runtime='NOT_EXECUTED', nativeExecution='NOT_EXECUTED', admitted=False, durablePrivateRetention=False, rawRetention='UNTIL_OWNED_JOB_CLEANUP', pythonVersion=platform.python_version(), capacityFreeBytes=shutil.disk_usage(parent).free, inputIndex=RUNTIME.split('@')[1], inputs={}, processes=[], findings=[], cleanupComplete=False)
    if candidate:
        summary.update(candidateId=candidate['id'], inputIndex=candidate['indexDigest'], candidateOnly=True,
                       candidateNodeVersion=candidate['nodeVersion'], productionCompatible=False,
                       defaultUser='ROOT_NOT_RUNTIME_QUALIFIED', nodeSupport='MUSL_AMD64_EXPERIMENTAL_ARM64_NOT_TESTED_BEFORE_RELEASE')
    unsettled = set()
    process=private_process(root,summary,unsettled)
    def ok(label,args,env=None,subject=None):
        code, out = process(label,args,env,subject=subject)
        check(code == 0, 'TOOL_PROCESS_FAILED')
        return out
    try:
        dockerfile = Path('Dockerfile').read_text()
        check('ARG RUNTIME_IMAGE=' + RUNTIME in dockerfile and 'ARG NODE_IMAGE=' + BUILDER in dockerfile and json.loads(Path('config/synthetic-build-trust.json').read_text()) is None, 'FROZEN_INPUTS_CHANGED')
        for name in ('Dockerfile','.dockerignore','pnpm-lock.yaml','package.json','pnpm-workspace.yaml','config/synthetic-build-trust.json','config/backend-build-scan-tools.json'):
            summary['inputs'][name] = sha(Path(name).read_bytes())
        if candidate:
            if replacement:
                summary['inputs']['scripts/portable/backend-build-scan.py'] = sha(Path(__file__).read_bytes())
                summary['previousAssessment'] = 'HISTORICAL_REFUSAL_PRESERVED'
                summary['binarySourceAssociation'] = 'UNVERIFIED'
                revision = ALPINE_REVISION
            else:
                summary['inputs']['config/runtime-base-candidates.json'] = candidate['configSha256']
                revision = '93a7bafc324a85ac1ee461604cff87cffacb6d7a'
            recipe = '/24/alpine3.25/Dockerfile' if replacement else '/24/alpine3.24/Dockerfile'
            vendor_source = request('https://raw.githubusercontent.com/nodejs/docker-node/'+revision+recipe, 262144)
            check(sha(vendor_source) == candidate['sourceDockerfileSha256'], 'BASE_VENDOR_SOURCE_SUBSTITUTED')
            write(root/'vendor-Dockerfile',vendor_source)
            summary['vendorSourceSha256'] = sha(vendor_source)
        pins = json.loads(Path('config/backend-build-scan-tools.json').read_text())['tools']
        bins = {}
        for name,pin in pins.items():
            selected=pin[arch]
            data=request('https://github.com/' + pin['repo'] + '/releases/download/v' + pin['version'] + '/' + selected['file'])
            check(sha(data) == selected['sha256'], 'TOOL_ARCHIVE_SUBSTITUTED')
            destination=root/name;destination.mkdir(mode=0o700)
            write(root/(name+'.tar.gz'),data);unpack_tools(data,destination)
            bins[name]=str(destination/name)
            version=ok(name+'-version',[bins[name],'version'] if name != 'trivy' else [bins[name],'--version'])
            check(pin['version'] in version.decode(), 'TOOL_VERSION_MISMATCH')
            summary.setdefault('toolArchives',{})[name]=dict(version=pin['version'],sha256=selected['sha256'])
        # Raw registry bytes only: hashes are checked before JSON parsing.
        registry,headers = base_registry(candidate)
        index_bytes=request(registry+'manifests/'+summary['inputIndex'],headers=headers)
        check('sha256:'+sha(index_bytes)==summary['inputIndex'],'INDEX_SUBSTITUTED')
        write(root/'vendor-index.json',index_bytes)
        index = json.loads(index_bytes)
        selected = select_platform(index, arch)
        if candidate:
            check(selected.get('annotations',{}).get('org.opencontainers.image.revision') == candidate['sourceGitCommit'], 'BASE_VENDOR_PLATFORM_SUBSTITUTED')
            if replacement:
                check(selected['digest'] == ALPINE_PINS[arch]['manifest'], 'BASE_VENDOR_PLATFORM_SUBSTITUTED')
            else:
                check(selected == candidate['platforms'][arch]['manifest'], 'BASE_VENDOR_PLATFORM_SUBSTITUTED')
        manifest_bytes=request(registry+'manifests/'+selected['digest'],headers=headers);descriptor(manifest_bytes,selected)
        manifest=json.loads(manifest_bytes)
        layout=root/'base-oci';(layout/'blobs'/'sha256').mkdir(parents=True,mode=0o700)
        write(layout/'blobs'/'sha256'/selected['digest'][7:],manifest_bytes)
        check(isinstance(manifest.get('layers'),list) and 0<len(manifest['layers'])<100 and sum(d['size'] for d in manifest['layers'])<MAX_IMAGE,'LAYER_SET_INVALID')
        if replacement:
            check(manifest['config']['digest'] == ALPINE_PINS[arch]['config'], 'BASE_CANDIDATE_CONFIG_SUBSTITUTED')
        config_data=request(registry+'blobs/'+manifest['config']['digest'],headers=headers);descriptor(config_data,manifest['config'])
        config=json.loads(config_data)
        check(config.get('os')=='linux' and config.get('architecture')==arch,'BASE_CONFIG_INVALID')
        if candidate:
            if replacement:
                alpine_metadata(arch, index, selected, manifest, config)
            else:
                check(manifest['config'] == candidate['platforms'][arch]['config'], 'BASE_CANDIDATE_CONFIG_SUBSTITUTED')
            check(config.get('config',{}).get('User','') == candidate['defaultUser'] and config['config'].get('Entrypoint') == candidate['entrypoint'] and 'NODE_VERSION='+candidate['nodeVersion'] in config['config'].get('Env',[]), 'BASE_CANDIDATE_CONFIG_SUBSTITUTED')
        else:
            check(config.get('config',{}).get('User') in ('65532','65532:65532'),'BASE_CONFIG_INVALID')
        write(layout/'blobs'/'sha256'/manifest['config']['digest'][7:],config_data)
        packages={};uncompressed=0;inspection_deadline=time.monotonic()+900
        inventory,retained = {},{}
        for d in manifest['layers']:
            check(shutil.disk_usage(root).free >= d['size'] + 2*1024**3, 'RUNNER_DISK_CAPACITY_EXHAUSTED')
            data=request(registry+'blobs/'+d['digest'],MAX_IMAGE,headers=headers);descriptor(data,d)
            write(layout/'blobs'/'sha256'/d['digest'][7:],data)
            with tarfile.open(fileobj=io.BytesIO(data),mode='r:*') as layer:
                count=0
                budget=dict(uncompressed=uncompressed,deadline=inspection_deadline)
                members=candidate_layer_members(layer,inventory,retained,budget) if candidate else layer
                if candidate: uncompressed=budget['uncompressed']
                for m in members:
                    count+=1
                    if not candidate: uncompressed+=m.size
                    check(count<=100000 and m.size<=MAX_IMAGE and uncompressed<=4*1024**3 and time.monotonic()<inspection_deadline,'LAYER_INSPECTION_BOUND')
                    name=member_safe(m)
                    if candidate:
                        record_candidate_member(layer,m,inventory,retained,inspection_deadline)
                        continue
                    if m.isfile() and name == 'nodejs/bin/node':
                        binary=layer.extractfile(m).read()
                        check(binary[:4] == b'\x7fELF' and binary[4:6] == b'\x02\x01' and int.from_bytes(binary[18:20],'little') == {'amd64':62,'arm64':183}[arch], 'NODE_STATIC_ARCHITECTURE_MISMATCH')
                        summary['nodeBinarySha256']=sha(binary)
                    if m.isfile() and name.startswith('var/lib/dpkg/status.d/'):
                        check(m.size<1024*1024,'PACKAGE_RECORD_BOUND')
                        text=layer.extractfile(m).read().decode()
                        name_match=re.search(r'^Package: (.+)$',text,re.M);version_match=re.search(r'^Version: (.+)$',text,re.M)
                        if name_match and version_match: packages[name_match[1]]=version_match[1]
        if candidate:
            binary=final_candidate_regular(inventory,retained,candidate['nodePath'])
            check(binary[:4] == b'\x7fELF' and binary[4:6] == b'\x02\x01' and int.from_bytes(binary[18:20],'little') == {'amd64':62,'arm64':183}[arch], 'NODE_STATIC_ARCHITECTURE_MISMATCH')
            summary['nodeBinarySha256'] = sha(binary)
            packages=apk_packages(final_candidate_regular(inventory,retained,'lib/apk/db/installed'))
            check('musl' in packages and 'libstdc++' in packages and 'libgcc' in packages, 'CANDIDATE_RUNTIME_PACKAGES_MISSING')
            write(root/'final-filesystem.json',inventory)
            summary['finalFilesystemSha256']=sha((root/'final-filesystem.json').read_bytes())
            summary['finalFilesystemEntries']=len(inventory)
        write(root/'static-packages.json',packages)
        summary['osPackages'] = {k:v for k,v in packages.items() if k in ('libc6','zlib1g','musl','libstdc++','libgcc','zlib','ca-certificates-bundle') and re.fullmatch(r'[A-Za-z0-9_+.:~=-]{1,100}',v)}
        check('nodeBinarySha256' in summary, 'CURRENT_NODE_BINARY_BYTES_MISSING')
        summary['baseConfigDigest']=manifest['config']['digest'];summary['baseManifestDigest']=selected['digest'];summary['layerDigests']=[d['digest'] for d in manifest['layers']]
        write(layout/'index.json',dict(schemaVersion=2,manifests=[selected]));write(layout/'oci-layout',dict(imageLayoutVersion='1.0.0'))
        summary['base']='STATIC_INPUT_BYTES_VERIFIED'
        subject=manifest['config']['digest'];subject_env={'SYFT_CHECK_FOR_APP_UPDATE':'false','GRYPE_CHECK_FOR_APP_UPDATE':'false','GRYPE_DB_CACHE_DIR':str(root/'grype-db')}
        ok('sbom',[bins['syft'],'oci-dir:'+str(layout),'-o','spdx-json='+str(root/'sbom.json')],subject_env,subject)
        ok('trivy-db',[bins['trivy'],'image','--cache-dir',str(root/'trivy-db'),'--download-db-only'],subject_env,subject)
        ok('grype-db',[bins['grype'],'db','update'],subject_env,subject)
        t_version=json.loads(ok('trivy-database-version',[bins['trivy'],'--cache-dir',str(root/'trivy-db'),'--version','--format','json'],subject_env,subject))
        g_status=json.loads(ok('grype-database-status',[bins['grype'],'db','status','-o','json'],subject_env,subject))
        gp=Path(g_status.get('path',g_status.get('location','')));check(gp.is_absolute() and gp.resolve().is_relative_to(root) and g_status.get('valid') is True,'GRYPE_DATABASE_UNSAFE')
        gfiles=[gp] if gp.is_file() else list(gp.glob('vulnerability*.db'));check(len(gfiles)==1,'GRYPE_DATABASE_AMBIGUOUS')
        metadata={'trivy':dict(version=pins['trivy']['version'],databaseUpdatedAt=t_version['VulnerabilityDB']['UpdatedAt'],databaseSha256=sha((root/'trivy-db'/'db'/'trivy.db').read_bytes()),ignoreUnfixed=False,severityThreshold='HIGH'), 'grype':dict(version=pins['grype']['version'],databaseUpdatedAt=g_status['built'],databaseSha256=sha(gfiles[0].read_bytes()),ignoreUnfixed=False,severityThreshold='HIGH')}
        for value in metadata.values():
            parsed=dt.datetime.fromisoformat(value['databaseUpdatedAt'].replace('Z','+00:00'))
            check(parsed.tzinfo is not None, 'DATABASE_TIMESTAMP_INVALID')
            value['databaseUpdatedAt']=parsed.isoformat()
        write(root/'scanner-metadata.json',metadata);summary['scanners']=metadata
        commands=scanner_commands(root,layout,bins)
        summary['base']='SCANS_ATTEMPTED'
        t_exit,_=process('trivy',commands['trivy'],subject_env,subject=subject)
        g_exit,_=process('grype',commands['grype'],dict(subject_env,GRYPE_DB_AUTO_UPDATE='false'),subject=subject)
        summary['base']='REPORT_VALIDATION_ATTEMPTED'
        reports=capture_reports(root,subject,summary)
        trivy,grype,sbom=[reports[n] for n in ('trivy.json','grype.json','sbom.json')]
        categories = [] if replacement else None
        origins = [] if replacement else None
        blocked=scanner_policy(trivy,grype,sbom,subject,dict(trivy=t_exit,grype=g_exit),metadata,
                               categories=categories,origins=origins)
        summary['blockingFindingCount']=len(blocked)
        if replacement:
            assess_alpine_rows(summary,blocked,categories,origins,packages,public_npm_pairs(inventory,retained,by_path=True))
        else:
            public_rows=[r for r in blocked if packages.get(r[2]) == r[3]]
            summary['findings']=project_findings(public_rows)
            summary['unpublishedFindingCount']=len(blocked)-len(public_rows)
        finish_input_inspection(summary, blocked)
        if replacement and not blocked:
            # The corrected upstream source alone cannot prove the installed binary.
            summary['boundary'] = 'NODE_BINARY_SOURCE_ASSOCIATION_AND_LIBRARY_COVERAGE_REQUIRED'
    except Exception as error:
        code=str(error)
        summary['failure']=code if re.fullmatch(r'[A-Z][A-Z0-9_]{3,90}',code) else 'INPUT_OR_TOOL_PROCESS_FAILED'
    finally:
        summary['inspectionEnded']=stamp()
        try:
            check(not unsettled, 'PROCESS_GROUP_UNRECONCILED')
            validate_owner(root,parent,identity)
            shutil.rmtree(root)  # precisely owned root, after every child settled; no global pruning.
            summary['cleanupComplete']=not root.exists()
        except Exception:
            summary['cleanupComplete']=False
            summary['cleanupFailure']='OWNED_ROOT_RECONCILIATION_REQUIRED'
        summary['ended']=stamp()
        public=Path('backend-build-scan-result.json')
        write(public,summary)
        write(Path('backend-build-scan-public-manifest.json'),dict(classification=CLASSIFICATION,files=[dict(name=public.name,sha256=sha(public.read_bytes()),bytes=public.stat().st_size)]))
        print(CLASSIFICATION)
    return 1  # base-only or blocked/partial can never count as product qualification.


def production_registration_filename(architecture):
    # Only the already-validated native architecture selects a committed path.
    check(isinstance(architecture, str) and architecture in ('amd64', 'arm64'), 'PRODUCTION_ARCHITECTURE_MISMATCH')
    return {'amd64': 'product-trust-registration-amd64.json', 'arm64': 'product-trust-registration-arm64.json'}[architecture]


def run(acquire=False):
    """Normal caller: independent pre-build contract, never base-only approval.

    The production resolver is deliberately unregistered. No environment value
    supplies a key or switches to harness trust. Keep historical inspection
    machinery available to focused tests without rerunning blocked base scans.
    """
    source, arch = os.getenv('EXPECTED_SHA', ''), os.getenv('TARGET_ARCHITECTURE', '')
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and os.getenv('RUNNER_OS') == 'Linux' and os.getenv('GITHUB_REPOSITORY') == 'vsairohith67/nalanda-school-erp' and os.getenv('PORTABLE_CI_EXCEPTION') == 'OWNER_AUTHORIZED', 'EPHEMERAL_EXACT_HEAD_CI_REQUIRED')
    check(not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT') and platform.system() == 'Linux' and os.getuid() != 0, 'HOST_UNSAFE')
    check(re.fullmatch(r'[a-f0-9]{40}', source) and arch in ('amd64', 'arm64') and platform.machine() == {'amd64':'x86_64','arm64':'aarch64'}[arch], 'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID')
    check(os.getenv('GITHUB_RUN_ID', '').isdigit() and os.getenv('GITHUB_RUN_ATTEMPT', '').isdigit() and os.getenv('GITHUB_JOB') == 'backend-build-scan', 'RUN_IDENTITY_REQUIRED')
    check(subprocess.check_output(['git', 'rev-parse', 'HEAD']).decode().strip() == source and not subprocess.check_output(['git','status','--porcelain']), 'COMMITTED_CLEAN_SOURCE_REQUIRED')
    registration_name = production_registration_filename(arch)
    registration = Path(__file__).with_name(registration_name)
    check(not registration.is_symlink() and registration.stat().st_size <= 16384, 'PRODUCTION_TRUST_REGISTRATION_UNSAFE')
    if json.loads(registration.read_bytes()) is None:
        # A fresh hosted checkout needs no tsx installation to report the actual
        # trust boundary. Registration/bootstrap is a later reviewed change,
        # never a key or operational enable switch taken from the environment.
        public = Path('backend-build-scan-result.json')
        write(public, dict(classification=CLASSIFICATION, source=source, architecture=arch,
                          result='PRODUCTION_INPUT_TRUST_UNREGISTERED', inputDecision='REFUSED',
                          product='NOT_BUILT', runtime='NOT_EXECUTED', admitted=False,
                          releaseCleared=False, cleanupComplete=True, processes=[]))
        write(Path('backend-build-scan-public-manifest.json'), dict(classification=CLASSIFICATION,
              files=[dict(name=public.name, sha256=sha(public.read_bytes()), bytes=public.stat().st_size)]))
        return 1
    effective = {k: v for k, v in os.environ.items() if k in (
        'PATH', 'LANG', 'SystemRoot', 'GITHUB_ACTIONS', 'RUNNER_ENVIRONMENT',
        'RUNNER_OS', 'GITHUB_REPOSITORY', 'PORTABLE_CI_EXCEPTION', 'EXPECTED_SHA',
        'TARGET_ARCHITECTURE', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB',
        'RUNNER_TEMP', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'GITHUB_WORKFLOW_REF', 'GITHUB_WORKFLOW_SHA')}
    check(subprocess.check_output(['git', 'show', source+':scripts/portable/'+registration_name]).strip() == registration.read_bytes().strip(), 'PRODUCTION_REGISTRATION_CHANGED')
    trust = json.loads(registration.read_bytes())
    check(isinstance(trust, dict) and trust.get('contract') == 'NALANDA_BUILD_AUTHORITY_V2', 'PRODUCTION_REGISTRATION_INVALID')
    check(trust.get('architecture') == arch, 'PRODUCTION_REGISTRATION_ARCHITECTURE_MISMATCH')
    custody = Path(trust['custodyDirectory'])
    check(custody.is_absolute() and custody.resolve() == custody and not custody.is_symlink() and custody.is_dir() and custody.stat().st_uid == os.getuid() and custody.stat().st_mode & 0o077 == 0, 'PRODUCTION_BOOTSTRAP_CUSTODY_UNSAFE')
    bootstrap = trust['bootstrap']
    binaries = [custody/'node', custody/'product-build-scan.mjs']
    for binary, expected in zip(binaries, [bootstrap['nodeSha256'], bootstrap['bundleSha256']]):
        check(re.fullmatch(r'[a-f0-9]{64}', expected) and binary.is_file() and not binary.is_symlink() and binary.resolve() == binary and binary.stat().st_nlink == 1 and binary.stat().st_uid == os.getuid() and binary.stat().st_mode & 0o077 == 0 and binary.stat().st_size <= PRIVATE_LIMIT and sha(binary.read_bytes()) == expected, 'PRODUCTION_BOOTSTRAP_SUBSTITUTED')
    manifest_file = custody/'bootstrap-manifest.json'
    check(manifest_file.is_file() and not manifest_file.is_symlink() and manifest_file.resolve() == manifest_file and manifest_file.stat().st_nlink == 1 and manifest_file.stat().st_size <= 262144 and sha(manifest_file.read_bytes()) == bootstrap['manifestSha256'], 'PRODUCTION_BOOTSTRAP_MANIFEST_SUBSTITUTED')
    manifest = json.loads(manifest_file.read_bytes())
    check(set(manifest) == {'contract', 'bundleSha256', 'inputs', 'activation'} and manifest['contract'] == 'NALANDA_BOOTSTRAP_REVIEW_V1' and manifest['bundleSha256'] == bootstrap['bundleSha256'] and manifest['activation'] is False and isinstance(manifest['inputs'], dict) and 1 <= len(manifest['inputs']) <= 1000, 'PRODUCTION_BOOTSTRAP_MANIFEST_INVALID')
    for filename, expected in manifest['inputs'].items():
        check(re.fullmatch(r'[A-Za-z0-9_.@+/-]+', filename) and not filename.startswith('/') and all(p not in ('', '.', '..') for p in filename.split('/')) and re.fullmatch(r'[a-f0-9]{64}', expected), 'PRODUCTION_BOOTSTRAP_SOURCE_PATH')
        check(sha(subprocess.check_output(['git', 'show', source+':'+filename])) == expected, 'PRODUCTION_BOOTSTRAP_SOURCE_MISMATCH')
    child = subprocess.Popen([str(binaries[0]), str(binaries[1])] + (['--acquire-materials'] if acquire else []),
                             env=effective, shell=False, start_new_session=True)
    def interrupted(signum, frame):
        raise KeyboardInterrupt
    previous = signal.signal(signal.SIGTERM, interrupted)
    try:
        code = child.wait(timeout=2400)
        return code if code >= 0 else 1
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        # Node owns/reconciles its detached scanner and builder children. Give
        # its signal handler a bounded cleanup interval; never delete its root.
        os.killpg(child.pid, signal.SIGTERM)
        try:
            child.wait(timeout=30)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=10)
        return 1
    finally:
        signal.signal(signal.SIGTERM, previous)

PRIOR_BASE_SOURCE = '9a832583b0f4bfea37d1942d19e6578930c9be8b'
PRIOR_BASE_TREE = 'd8dcb248e93c4a30df58784e4227dc9db65df770'
PRIOR_BASE_HASHES = {'amd64':'aa5d1b48248357abcae2e258d584b9a1618bd29b413c62ffba090aea77d22f3e', 'arm64':'7829b60c6ebfbd44ae86219df9bdb107bafe34867a36b7ad982a9c78ffdea624'}

def validate_prior_producer(config, raw):
    check(sha(raw) == config.get('priorProducerSha256') == 'ee6b60881704444f50a43f1606003558cceabce4b5152641cdfed06669bcdd69', 'PRIOR_PRODUCER_SUBSTITUTED')

def validate_prior_blocked_base(config, arch, inputs):
    """Negative historical evidence only. Never qualification or a fresh scan."""
    check(arch in PRIOR_BASE_HASHES, 'PRIOR_ARCH_INVALID')
    check(config.get('contract') == 'NPS_PRIOR_BLOCKED_BASE_EVIDENCE_V1' and config.get('assignment') == 'NPS-RELEASE-BLOCKER-REMOVAL-AND-ACCEPTANCE-2A' and config.get('priorSource') == PRIOR_BASE_SOURCE and config.get('priorTree') == PRIOR_BASE_TREE and config.get('priorRun') == '37892264896' and config.get('priorAttempt') == '1', 'PRIOR_IDENTITY_INVALID')
    report = config.get('reports', {}).get(arch, {})
    raw = report.get('raw', '').encode('utf8')
    check(len(raw) <= 32768 and report.get('sha256') == PRIOR_BASE_HASHES[arch] and sha(raw) == PRIOR_BASE_HASHES[arch], 'PRIOR_REPORT_SUBSTITUTED')
    prior = json.loads(raw)
    check(prior.get('source') == PRIOR_BASE_SOURCE and prior.get('tree') == PRIOR_BASE_TREE and prior.get('runId') == '37892264896' and prior.get('attempt') == '1' and prior.get('architecture') == arch, 'PRIOR_REPORT_IDENTITY_INVALID')
    check(prior.get('result') == 'BACKEND_BUILD_SCAN_FINDINGS_CONFIRMED_BLOCKED' and prior.get('blockingFindingCount') == 25 and len(prior.get('findings', [])) == 9 and prior.get('unpublishedFindingCount') == 16 and prior.get('cleanupComplete') is True and prior.get('admitted') is False and prior.get('product') == 'NOT_BUILT' and prior.get('runtime') == 'NOT_EXECUTED', 'PRIOR_BLOCK_REQUIRED')
    check(set(inputs) == set(prior['inputs']) and inputs == prior['inputs'], 'PRIOR_MATERIAL_CHANGED')
    check(set(prior.get('reports', {})) == {'sbom.json','grype.json','trivy.json','scanner-metadata.json'} and all(r.get('status') == 'JSON_PARSED' for r in prior['reports'].values()), 'PRIOR_REPORTS_INCOMPLETE')
    check(all(prior['scanners'][s]['severityThreshold'] == 'HIGH' and prior['scanners'][s]['ignoreUnfixed'] is False for s in ('trivy','grype')), 'PRIOR_POLICY_CHANGED')
    return prior

def retain_prior_blocked_base():
    """Exact-input refusal, before network, scanner, image or process acquisition."""
    source, arch = os.getenv('EXPECTED_SHA', ''), os.getenv('TARGET_ARCHITECTURE', '')
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and os.getenv('RUNNER_OS') == 'Linux' and os.getenv('GITHUB_REPOSITORY') == 'vsairohith67/nalanda-school-erp' and os.getenv('PORTABLE_CI_EXCEPTION') == 'OWNER_AUTHORIZED', 'EPHEMERAL_EXACT_HEAD_CI_REQUIRED')
    check(not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT') and platform.system() == 'Linux' and os.getuid() != 0, 'HOST_UNSAFE')
    check(re.fullmatch(r'[a-f0-9]{40}', source) and arch in PRIOR_BASE_HASHES and platform.machine() == {'amd64':'x86_64','arm64':'aarch64'}[arch], 'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID')
    check(os.getenv('GITHUB_JOB') == 'backend-build-scan' and os.getenv('GITHUB_RUN_ID', '').isdigit(), 'RUN_IDENTITY_REQUIRED')
    check(subprocess.check_output(['git','rev-parse','HEAD']).decode().strip() == source and not subprocess.check_output(['git','status','--porcelain']), 'COMMITTED_CLEAN_SOURCE_REQUIRED')
    candidate = selected_base_candidate(source, arch, retention_only=True)  # New metadata-only event; historical acquisition remains closed.
    check(candidate is not None, 'PRIOR_CANDIDATE_REQUIRED')
    file = Path('config/runtime-base-prior-blocked.json')
    st = file.lstat()
    check(stat.S_ISREG(st.st_mode) and not file.is_symlink() and st.st_nlink == 1 and st.st_size <= 65536, 'PRIOR_CONFIG_UNSAFE')
    raw = file.read_bytes()
    check(sha(raw) == '95953887844a270364ca4166f40b16cbe3d7a6c7b5ccb8e6ab852be5f30213bb' and subprocess.check_output(['git','show',source+':config/runtime-base-prior-blocked.json']) == raw, 'PRIOR_CONFIG_SUBSTITUTED')
    config = json.loads(raw)
    check(subprocess.check_output(['git','show','-s','--format=%T',PRIOR_BASE_SOURCE]).decode().strip() == PRIOR_BASE_TREE, 'PRIOR_GRAPH_SUBSTITUTED')
    validate_prior_producer(config, subprocess.check_output(['git','show',PRIOR_BASE_SOURCE+':scripts/portable/backend-build-scan.py']))
    inputs = {}
    for name in ('Dockerfile','.dockerignore','pnpm-lock.yaml','package.json','pnpm-workspace.yaml','config/synthetic-build-trust.json','config/backend-build-scan-tools.json','config/runtime-base-candidates.json'):
        item = Path(name); st = item.lstat()
        check(stat.S_ISREG(st.st_mode) and not item.is_symlink() and st.st_nlink == 1 and st.st_size <= PRIVATE_LIMIT, 'PRIOR_INPUT_UNSAFE')
        data = item.read_bytes()
        check(subprocess.check_output(['git','show',source+':'+name]) == data, 'PRIOR_INPUT_UNCOMMITTED')
        inputs[name] = sha(data)
    prior = validate_prior_blocked_base(config, arch, inputs)
    summary = dict(classification=CLASSIFICATION, source=source, tree=subprocess.check_output(['git','show','-s','--format=%T',source]).decode().strip(), architecture=arch, runId=os.environ['GITHUB_RUN_ID'], attempt='1', job='backend-build-scan', result='PRIOR_EXACT_INPUT_BLOCKED_NO_RESCAN', base='BLOCKING_FINDINGS_CONFIRMED', product='NOT_BUILT', runtime='NOT_EXECUTED', admitted=False, newAcquisition=False, newScan=False, inputIndex=candidate['indexDigest'], blockingFindingCount=25, unpublishedFindingCount=16, findings=prior['findings'], unknownIdentityDisposition='UNKNOWN_NOT_DISCARDED', priorResult=prior, priorResultSha256=PRIOR_BASE_HASHES[arch], priorProducerSha256=config['priorProducerSha256'], reuseGuardSha256=sha(Path(__file__).read_bytes()), priorConfigSha256=sha(raw), validatedInputs=inputs, recordedUtc=stamp(), historicalScanTimeNotRenewed=True)
    public = Path('backend-build-scan-result.json')
    write(public, summary)
    write(Path('backend-build-scan-public-manifest.json'), dict(classification=CLASSIFICATION, files=[dict(name=public.name, bytes=public.stat().st_size, sha256=sha(public.read_bytes()))]))
    return 1  # Genuine retained refusal; never a green substitute for qualification.

def main(argv=None):
    """Keep automatic base inspection separate from the guarded product caller."""
    args = sys.argv[1:] if argv is None else argv
    if args == ['--retain-prior-block']:
        return retain_prior_blocked_base()
    if args == ['--assess-alpine-325']:
        return inspect_runtime_base(replacement=True)
    if args == ['--base-only']:
        return inspect_runtime_base()
    if args == ['--acquire-materials']:
        return run(acquire=True)
    check(args == [], 'BUILD_SCAN_ARGUMENTS_INVALID')
    return run()


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as error:
        for line in preflight_refusal_lines(error):
            print(line)
        raise SystemExit(1)
