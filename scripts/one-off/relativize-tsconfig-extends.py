#!/usr/bin/env python3
"""Point every tsconfig `extends` that names the shared config package at the package's own node_modules copy.

Bun 1.4.4 silently IGNORES a tsconfig `extends` that is a package specifier (`@org/config-typescript/config/nestjs.json`),
so `bun build` runs without `experimentalDecorators` and drops every `@Inject(...)` constructor-parameter decorator. A relative
path into node_modules is honoured by Bun and by tsc alike. The anchor is the nearest manifest (at or above the tsconfig) that
declares the package, because the isolated linker only links declared dependencies.

usage: python3 scripts/relativize-tsconfig-extends.py <product-dir> [--org-scope @n0safe-labs]
"""
import json, os, re, sys

root = os.path.abspath(sys.argv[1])
scope = sys.argv[sys.argv.index('--org-scope') + 1] if '--org-scope' in sys.argv else '@n0safe-labs'
pkg = f'{scope}/config-typescript'
SKIP = {'node_modules', 'dist', '.turbo', '.next', 'vendor', '.git', 'coverage'}
pat = re.compile(r'("extends"\s*:\s*)"' + re.escape(pkg) + r'/([^"]+)"')

def declares(pjson):
    try:
        d = json.load(open(pjson))
    except Exception:
        return False
    return any(pkg in (d.get(k) or {}) for k in ('dependencies', 'devDependencies', 'peerDependencies'))

def anchor(start):
    cur = start
    while True:
        p = os.path.join(cur, 'package.json')
        if os.path.exists(p) and declares(p):
            return cur
        if cur == root or os.path.dirname(cur) == cur:
            return None
        cur = os.path.dirname(cur)

changed, orphan = [], []
for d, dirs, files in os.walk(root):
    dirs[:] = [x for x in dirs if x not in SKIP]
    for f in files:
        if not (f.startswith('tsconfig') and f.endswith('.json')):
            continue
        path = os.path.join(d, f)
        text = open(path, encoding='utf8').read()
        if not pat.search(text):
            continue
        a = anchor(d)
        if a is None:
            orphan.append(os.path.relpath(path, root))
            continue
        rel = os.path.relpath(a, d)
        prefix = './' if rel == '.' else rel.rstrip('/') + '/'
        def target(m):
            # `exports` maps the shorthand `<pkg>/nestjs` to `config/nestjs.json` and `<pkg>/config/nestjs` is also accepted;
            # a relative path has no exports map, so spell out the real file.
            sub = m.group(2)
            if not sub.startswith('config/'):
                sub = f'config/{sub}'
            if not sub.endswith('.json'):
                sub += '.json'
            return f'{m.group(1)}"{prefix}node_modules/{pkg}/{sub}"'
        new = pat.sub(target, text)
        open(path, 'w', encoding='utf8').write(new)
        changed.append(os.path.relpath(path, root))

print(f'rewrote {len(changed)} tsconfig file(s)')
for c in sorted(changed):
    print('  ', c)
if orphan:
    print('NOT rewritten (no manifest at or above declares', pkg + '):')
    for o in orphan:
        print('  ', o)
