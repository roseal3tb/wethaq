#!/usr/bin/env python3
"""Build an ISOLATED copy of the Fabric test-network so it can run beside the
team's network without collisions.

It copies the stock fabric-samples test-network to ISO_TESTNET_DIR and rewrites
the compose files so that the Docker network, container names, published host
ports and volume names are all distinct from the stock network.

SAFETY — FAIL CLOSED: after rewriting, it re-scans the copy for any surviving
stock identifier (the stock network name, stock container_names, stock host
ports). If ANY remains, it exits non-zero and the bring-up refuses to start.
The worst case on the laptop is a clear refusal, never a network that collides
with the team's running one. This script never touches the source directory.

Run with -I (isolated) as the environment note requires.

Usage:
    python3 -I isolate.py --src <stock test-network dir> --out <ISO_TESTNET_DIR>
            --network wethaq_iso --domain iso.wethaq.local --offset 1000
            --project wethaqiso [--check-only]
"""
import argparse, os, re, shutil, sys

# Stock identifiers in fabric-samples 2.5 test-network that must NOT survive in the copy.
STOCK_NETWORK = "fabric_test"
STOCK_DOMAIN = "example.com"
# Host ports the stock network publishes (host side of "HOST:CONTAINER" mappings).
STOCK_HOST_PORTS = [7050, 7051, 7053, 9051, 7054, 8054, 9054, 11054, 12054, 9443, 9444, 9445, 9999, 9998, 17050, 17051, 19051]
# Stock container_name values that do NOT carry the org domain, so a domain rename
# alone leaves them colliding with the team network. They are prefixed with the project.
STOCK_BARE_CONTAINERS = ["cli", "ca_org1", "ca_org2", "ca_org3", "ca_org4", "ca_orderer"]

COMPOSE_GLOBS = (".yaml", ".yml")


def find_compose_files(root):
    out = []
    for dirpath, _dirs, files in os.walk(root):
        for f in files:
            if f.endswith(COMPOSE_GLOBS) and ("compose" in f or "docker" in f):
                out.append(os.path.join(dirpath, f))
    return out


def offset_published_ports(text, offset):
    """Offset only the HOST side of published port mappings in YAML.
    Matches list items like:  - 7051:7051   or   - "7051:7051"   or  - 127.0.0.1:7051:7051
    Only rewrites when the host port is a known stock host port, so container
    ports and unrelated numbers are left untouched."""
    def repl(m):
        indent, q, pre, host, rest = m.group("indent"), m.group("q"), m.group("pre"), int(m.group("host")), m.group("rest")
        if host in STOCK_HOST_PORTS:
            host += offset
        return f'{indent}- {q}{pre}{host}{rest}{q}'
    # pre = optional "IP:" prefix; rest = ":container[/proto]" remainder
    pat = re.compile(
        r'(?P<indent>^[ \t]*)-[ \t]*(?P<q>"?)(?P<pre>(?:\d{1,3}(?:\.\d{1,3}){3}:)?)(?P<host>\d{2,5})(?P<rest>:\d{2,5}(?:/\w+)?)(?P=q)[ \t]*$',
        re.MULTILINE)
    return pat.sub(repl, text)


def prefix_bare_containers(text, project):
    """Prefix container_name values that carry no org domain (CA servers, cli) with the
    project, so they don't collide with the team's identically named containers. CA
    clients connect via localhost:<host port>, not this Docker DNS name, so prefixing is safe."""
    def repl(m):
        indent, val = m.group("indent"), m.group("val").strip().strip('"')
        if val.startswith(project + "_") or val in (f"{project}_{v}" for v in STOCK_BARE_CONTAINERS):
            return m.group(0)
        if val in STOCK_BARE_CONTAINERS:
            return f'{indent}container_name: {project}_{val}'
        return m.group(0)
    return re.sub(r'(?P<indent>^[ \t]*)container_name:[ \t]*(?P<val>\S+)[ \t]*$', repl, text, flags=re.MULTILINE)


def transform(text, args):
    # 1) Docker network name.
    text = re.sub(rf'\b{re.escape(STOCK_NETWORK)}\b', args.network, text)
    # 2) Org domain (affects container_name DNS, MSP ids in compose env, volume subpaths).
    text = re.sub(rf'\b{re.escape(STOCK_DOMAIN)}\b', args.domain, text)
    # 3) Host ports.
    text = offset_published_ports(text, args.offset)
    # 4) Bare (domain-less) container names: CA servers and cli.
    text = prefix_bare_containers(text, args.project)
    return text


def scan_residual(root, args):
    """Fail-closed scan: return a list of (file, reason) for any surviving stock id."""
    problems = []
    port_pat = re.compile(
        r'^[ \t]*-[ \t]*"?(?:\d{1,3}(?:\.\d{1,3}){3}:)?(\d{2,5}):\d{2,5}(?:/\w+)?"?[ \t]*$', re.MULTILINE)
    for fp in find_compose_files(root):
        with open(fp, encoding="utf-8") as fh:
            t = fh.read()
        if re.search(rf'\b{re.escape(STOCK_NETWORK)}\b', t):
            problems.append((fp, f"stock network '{STOCK_NETWORK}' still present"))
        if re.search(rf'\b{re.escape(STOCK_DOMAIN)}\b', t):
            problems.append((fp, f"stock domain '{STOCK_DOMAIN}' still present"))
        for m in port_pat.finditer(t):
            if int(m.group(1)) in STOCK_HOST_PORTS:
                problems.append((fp, f"stock host port {m.group(1)} still published"))
                break
        for cm in re.finditer(r'^[ \t]*container_name:[ \t]*"?(\S+?)"?[ \t]*$', t, re.MULTILINE):
            if cm.group(1) in STOCK_BARE_CONTAINERS:
                problems.append((fp, f"stock container_name '{cm.group(1)}' still present"))
                break
    return problems


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--network", required=True)
    ap.add_argument("--domain", required=True)
    ap.add_argument("--offset", type=int, required=True)
    ap.add_argument("--project", required=True)
    ap.add_argument("--check-only", action="store_true", help="only run the fail-closed residual scan on --out")
    args = ap.parse_args()

    if args.check_only:
        problems = scan_residual(args.out, args)
        if problems:
            print("ISOLATION CHECK FAILED — stock identifiers survive in the copy:", file=sys.stderr)
            for fp, why in problems:
                print(f"  {fp}: {why}", file=sys.stderr)
            sys.exit(2)
        print("isolation check passed: no stock network/domain/host-port found in the copy")
        return

    # Offset-safety guard: no offset port may equal ANY stock port, and all must stay <= 65535.
    bad = [p for p in STOCK_HOST_PORTS if (p + args.offset) in STOCK_HOST_PORTS]
    if bad:
        sys.exit(f"unsafe --offset {args.offset}: maps stock port(s) {bad} onto other stock ports; "
                 f"choose an offset larger than the stock span (e.g. 20000)")
    if max(STOCK_HOST_PORTS) + args.offset > 65535:
        sys.exit(f"unsafe --offset {args.offset}: pushes a port above 65535")

    src = os.path.abspath(args.src)
    out = os.path.abspath(args.out)
    if not os.path.isdir(src):
        sys.exit(f"source test-network not found: {src} (run ./fabric/setup.sh on the team install first)")
    if os.path.commonpath([src, out]) == src or src == out:
        sys.exit("refusing: --out must be OUTSIDE the source test-network directory")

    # Fresh copy (never edit the source).
    if os.path.exists(out):
        shutil.rmtree(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    shutil.copytree(src, out)

    edited = 0
    for fp in find_compose_files(out):
        with open(fp, encoding="utf-8") as fh:
            orig = fh.read()
        new = transform(orig, args)
        if new != orig:
            with open(fp, "w", encoding="utf-8") as fh:
                fh.write(new)
            edited += 1
    print(f"copied test-network -> {out}; rewrote {edited} compose file(s)")

    problems = scan_residual(out, args)
    if problems:
        print("\nISOLATION FAILED (fail-closed) — stock identifiers survive:", file=sys.stderr)
        for fp, why in problems:
            print(f"  {fp}: {why}", file=sys.stderr)
        print("\nThe installed fabric-samples layout differs from what this transform expects.", file=sys.stderr)
        print("Fix: edit the listed files (see demo-env/fabric-iso/README.md manual-fallback table),", file=sys.stderr)
        print("then re-run with --check-only. Bring-up stays blocked until the check passes.", file=sys.stderr)
        sys.exit(2)
    print("fail-closed isolation check passed")


if __name__ == "__main__":
    main()
