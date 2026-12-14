import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { composeVolumeTarget, diffTrees } from '../src/differ.js';

// Helper: assert a single event exists with matching fields
function assertEvent(events, expected) {
  const match = events.find(e =>
    e.type === expected.type &&
    e.path === expected.path &&
    (expected.before === undefined || JSON.stringify(e.before) === JSON.stringify(expected.before)) &&
    (expected.after  === undefined || JSON.stringify(e.after)  === JSON.stringify(expected.after))
  );
  assert.ok(
    match,
    `Expected event ${JSON.stringify(expected)} not found.\nActual events:\n${JSON.stringify(events, null, 2)}`
  );
}

describe('diffTrees', () => {

  test('flat key change', () => {
    const events = diffTrees({ port: 3000 }, { port: 4000 });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'port', before: 3000, after: 4000 });
  });

  test('nested key change', () => {
    const before = { database: { pool_size: 5 } };
    const after  = { database: { pool_size: 20 } };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'database.pool_size', before: 5, after: 20 });
  });

  test('added key at top level', () => {
    const events = diffTrees({ a: 1 }, { a: 1, b: 2 });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'added', path: 'b', after: 2 });
  });

  test('removed key at top level', () => {
    const events = diffTrees({ a: 1, b: 2 }, { a: 1 });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'removed', path: 'b', before: 2 });
  });

  test('key reordering produces zero diff', () => {
    const before = { z: 1, a: 2, m: 3 };
    const after  = { a: 2, m: 3, z: 1 };
    const events = diffTrees(before, after);
    assert.equal(events.length, 0, 'Key reordering must not produce false positives');
  });

  test('array element added', () => {
    const before = { items: ['a', 'b'] };
    const after  = { items: ['a', 'b', 'c'] };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'added', path: 'items[2]', after: 'c' });
  });

  test('array element removed', () => {
    const before = { items: ['a', 'b', 'c'] };
    const after  = { items: ['a', 'b'] };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'removed', path: 'items[2]', before: 'c' });
  });

  test('array element changed', () => {
    const before = { items: [1, 2, 3] };
    const after  = { items: [1, 99, 3] };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'items[1]', before: 2, after: 99 });
  });

  test('arrayIgnoreOrder ignores object key ordering', () => {
    const before = { items: [{ x: 1, y: 2 }] };
    const after = { items: [{ y: 2, x: 1 }] };
    const events = diffTrees(before, after, { arrayIgnoreOrder: true });
    assert.equal(events.length, 0);
  });

  test('arrayIgnoreOrder distinguishes Date values', () => {
    const before = { items: [new Date('2024-01-01T00:00:00.000Z')] };
    const after = { items: [new Date('2024-01-02T00:00:00.000Z')] };
    const events = diffTrees(before, after, { arrayIgnoreOrder: true });
    assert.equal(events.length, 2);
    assertEvent(events, { type: 'added', path: 'items[*]', after: after.items[0] });
    assertEvent(events, { type: 'removed', path: 'items[*]', before: before.items[0] });
  });

  test('arrayIgnoreOrder handles undefined array values', () => {
    const events = diffTrees({ items: [undefined] }, { items: [] }, { arrayIgnoreOrder: true });
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'removed');
    assert.equal(events[0].path, 'items[*]');
    assert.equal(events[0].before, undefined);
  });

  test('type change: string → number', () => {
    const events = diffTrees({ timeout: '30' }, { timeout: 30 });
    assert.equal(events.length, 1);
    const e = events[0];
    assert.equal(e.type, 'changed');
    assert.equal(e.path, 'timeout');
    assert.ok(e.note && e.note.includes('string'), `Expected note to mention string, got: ${e.note}`);
    assert.ok(e.note && e.note.includes('number'), `Expected note to mention number, got: ${e.note}`);
  });

  test('type change: object → array', () => {
    const before = { data: { key: 1 } };
    const after  = { data: [1, 2, 3] };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    const e = events[0];
    assert.equal(e.type, 'changed');
    assert.equal(e.path, 'data');
    assert.ok(e.note && e.note.includes('object'), `Expected note to mention object`);
    assert.ok(e.note && e.note.includes('array'), `Expected note to mention array`);
  });

  test('deeply nested change (3+ levels)', () => {
    const before = { server: { tls: { cert: '/old/cert.pem', key: '/old/key.pem' } } };
    const after  = { server: { tls: { cert: '/new/cert.pem', key: '/old/key.pem' } } };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, {
      type: 'changed',
      path: 'server.tls.cert',
      before: '/old/cert.pem',
      after: '/new/cert.pem',
    });
  });

  test('empty object vs empty object → no diff', () => {
    const events = diffTrees({}, {});
    assert.equal(events.length, 0);
  });

  test('empty object → populated object', () => {
    const events = diffTrees({}, { a: 1, b: 2 });
    assert.equal(events.length, 2);
    assertEvent(events, { type: 'added', path: 'a', after: 1 });
    assertEvent(events, { type: 'added', path: 'b', after: 2 });
  });

  test('populated object → empty object', () => {
    const events = diffTrees({ a: 1, b: 2 }, {});
    assert.equal(events.length, 2);
    assertEvent(events, { type: 'removed', path: 'a', before: 1 });
    assertEvent(events, { type: 'removed', path: 'b', before: 2 });
  });

  test('no changes → empty array', () => {
    const obj = { host: 'localhost', port: 5432, tls: { enabled: true } };
    const events = diffTrees(obj, JSON.parse(JSON.stringify(obj)));
    assert.equal(events.length, 0);
  });

  test('multiple simultaneous changes', () => {
    const before = { a: 1, b: 'hello', c: true };
    const after  = { a: 2, b: 'world', c: true, d: 'new' };
    const events = diffTrees(before, after);
    assert.equal(events.length, 3); // a changed, b changed, d added
    assertEvent(events, { type: 'changed', path: 'a', before: 1, after: 2 });
    assertEvent(events, { type: 'changed', path: 'b', before: 'hello', after: 'world' });
    assertEvent(events, { type: 'added', path: 'd', after: 'new' });
  });

  test('ignorePaths filters out specified keys', () => {
    const before = { port: 3000, updated_at: '2024-01-01', host: 'localhost' };
    const after  = { port: 4000, updated_at: '2024-12-31', host: 'localhost' };
    const events = diffTrees(before, after, { ignorePaths: ['updated_at'] });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'port', before: 3000, after: 4000 });
  });

  test('ignorePaths key-anywhere patterns match complete key segments only', () => {
    const before = {
      updated_at: 1,
      meta: { updated_at: 2, updated_at_backup: 3 },
      services: [{ updated_at: 4, updated_at_ms: 5 }],
    };
    const after = {
      updated_at: 10,
      meta: { updated_at: 20, updated_at_backup: 30 },
      services: [{ updated_at: 40, updated_at_ms: 50 }],
    };
    const events = diffTrees(before, after, { ignorePaths: ['**.updated_at'] });

    assert.equal(events.length, 2);
    assertEvent(events, {
      type: 'changed',
      path: 'meta.updated_at_backup',
      before: 3,
      after: 30,
    });
    assertEvent(events, {
      type: 'changed',
      path: 'services[0].updated_at_ms',
      before: 5,
      after: 50,
    });
  });

  test('nested array of objects', () => {
    const before = { servers: [{ host: 'a', port: 80 }, { host: 'b', port: 443 }] };
    const after  = { servers: [{ host: 'a', port: 80 }, { host: 'b', port: 8443 }] };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'servers[1].port', before: 443, after: 8443 });
  });

  test('null value handling', () => {
    const before = { feature: null };
    const after  = { feature: 'enabled' };
    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'feature', before: null, after: 'enabled' });
  });

  test('boolean toggle', () => {
    const events = diffTrees({ debug: false }, { debug: true });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'debug', before: false, after: true });
  });

  test('root array diff does not crash', () => {
    const before = [{ a: 1 }, { a: 2 }];
    const after = [{ a: 1 }, { a: 3 }, { a: 4 }];
    const events = diffTrees(before, after);
    assertEvent(events, { type: 'changed', path: '[1].a', before: 2, after: 3 });
    assertEvent(events, { type: 'added', path: '[2]', after: { a: 4 } });
  });

  test('root scalar diff does not crash', () => {
    const events = diffTrees(1, 2);
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: '<root>', before: 1, after: 2 });
  });

  test('ignorePaths supports subtree prefix', () => {
    const before = { meta: { timestamp: 1, build: 1 }, a: 1 };
    const after = { meta: { timestamp: 2, build: 2 }, a: 2 };
    const events = diffTrees(before, after, { ignorePaths: ['meta'] });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'a', before: 1, after: 2 });
  });

  test('ignorePaths supports wildcards by segment', () => {
    const before = { servers: [{ meta: { timestamp: 1 }, port: 80 }, { meta: { timestamp: 10 }, port: 443 }] };
    const after  = { servers: [{ meta: { timestamp: 2 }, port: 80 }, { meta: { timestamp: 11 }, port: 8443 }] };
    const events = diffTrees(before, after, { ignorePaths: ['servers[*].meta.timestamp'] });
    assert.equal(events.length, 1);
    assertEvent(events, { type: 'changed', path: 'servers[1].port', before: 443, after: 8443 });
  });

  test('ignorePaths supports key name anywhere (**.key)', () => {
    const before = { updated_at: 1, a: { updated_at: 2, x: 1 }, b: [{ updated_at: 3, y: 1 }] };
    const after  = { updated_at: 9, a: { updated_at: 8, x: 2 }, b: [{ updated_at: 7, y: 2 }] };
    const events = diffTrees(before, after, { ignorePaths: ['**.updated_at'] });
    assert.equal(events.length, 2);
    assertEvent(events, { type: 'changed', path: 'a.x', before: 1, after: 2 });
    assertEvent(events, { type: 'changed', path: 'b[0].y', before: 1, after: 2 });
  });

  test('arrays auto-detect id before name', () => {
    const before = {
      services: [
        { id: 'api', name: 'API v1', port: 3000 },
        { id: 'web', name: 'Website', port: 8080 },
      ],
    };
    const after = {
      services: [
        { id: 'web', name: 'Public website', port: 8080 },
        { id: 'api', name: 'API v1', port: 3000 },
      ],
    };

    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, {
      type: 'changed',
      path: 'services["web"].name',
      before: 'Website',
      after: 'Public website',
    });
  });

  test('arrays auto-detect name when id is unavailable', () => {
    const before = { services: [{ name: 'api', port: 3000 }, { name: 'web', port: 8080 }] };
    const after = { services: [{ name: 'web', port: 8080 }, { name: 'api', port: 4000 }] };

    const events = diffTrees(before, after);
    assert.equal(events.length, 1);
    assertEvent(events, {
      type: 'changed',
      path: 'services["api"].port',
      before: 3000,
      after: 4000,
    });
  });

  test('custom array identity key overrides auto-detection', () => {
    const before = { services: [{ id: 1, key: 'api', port: 3000 }, { id: 2, key: 'web', port: 8080 }] };
    const after = { services: [{ id: 2, key: 'web', port: 8080 }, { id: 1, key: 'api', port: 4000 }] };

    const events = diffTrees(before, after, { arrayIdKey: 'key' });
    assert.equal(events.length, 1);
    assertEvent(events, {
      type: 'changed',
      path: 'services["api"].port',
      before: 3000,
      after: 4000,
    });
  });

  test('arrayIdentity false restores index-based diffs', () => {
    const before = { services: [{ id: 'api', port: 3000 }, { id: 'web', port: 8080 }] };
    const after = { services: [{ id: 'web', port: 8080 }, { id: 'api', port: 3000 }] };

    const events = diffTrees(before, after, { arrayIdentity: false });
    assert.ok(events.length > 0);
    assertEvent(events, { type: 'changed', path: 'services[0].id', before: 'api', after: 'web' });
  });

  // A cyclic tree cannot reach the differ through the parser, which substitutes
  // its circular sentinel first. These cover the differ standing on its own:
  // without the ancestor tracking in diffValues it recurses a back-edge until
  // the stack overflows, and the descent costs real time on the way down
  // because the path string is rebuilt at every level. Found by the nightly
  // `diff-trees` fuzz target.
  describe('self-referential trees', () => {

    test('a cycle on both sides is compared without recursing into the back-edge', () => {
      const before = { port: 3000 };
      const after = { port: 4000 };
      before.self = before;
      after.self = after;

      const events = diffTrees(before, after);
      assert.equal(events.length, 1);
      assertEvent(events, { type: 'changed', path: 'port', before: 3000, after: 4000 });
    });

    test('a back-edge reports nothing the shorter path does not already report', () => {
      const cyclic = { a: { b: 1 } };
      cyclic.self = cyclic;
      const other = { a: { b: 2 } };
      other.self = other;

      const acyclic = diffTrees({ a: { b: 1 } }, { a: { b: 2 } });
      const withCycle = diffTrees(cyclic, other).map((e) => ({ type: e.type, path: e.path }));

      assert.deepEqual(withCycle, acyclic.map((e) => ({ type: e.type, path: e.path })));
    });

    test('a value reached twice by separate branches is still compared on each', () => {
      // Shared structure is a DAG, not a cycle: dropping the second visit here
      // would silently lose a real change.
      const shared = { port: 3000 };
      const before = { left: shared, right: shared };
      const after = { left: { port: 4000 }, right: { port: 4000 } };

      const events = diffTrees(before, after);
      assert.equal(events.length, 2);
      assertEvent(events, { type: 'changed', path: 'left.port', before: 3000, after: 4000 });
      assertEvent(events, { type: 'changed', path: 'right.port', before: 3000, after: 4000 });
    });

    test('a deep cyclic tree terminates instead of exhausting the stack', () => {
      // Depth is what turns the missing guard from a fast throw into a slow one,
      // so the regression this guards against only shows up well below the
      // stack limit if the tree is deep enough to make the descent expensive.
      const chain = (depth) => {
        let node = { leaf: 1 };
        for (let i = 0; i < depth; i++) node = { [`k${i}`]: node };
        return node;
      };
      const before = chain(800);
      const after = chain(800);
      before.self = before;
      after.self = after;

      const startedAt = Date.now();
      const events = diffTrees(before, after, { arrayIgnoreOrder: true });
      assert.deepEqual(events, []);
      assert.ok(
        Date.now() - startedAt < 250,
        'diffing a deep cyclic tree should be immediate; following the back-edge '
        + 'makes it spend hundreds of ms before the stack overflows',
      );
    });

    test('a cyclic element in an order-insensitive array falls back to identity', () => {
      // `arraySignature` canonicalizes without ancestor tracking on purpose: it
      // runs per array element, and guarding it there cost ~15% on a 5000-element
      // diff to handle an input the parser already rules out. Its `catch` is the
      // guard -- a cyclic element stops being canonicalized and compares by
      // identity, which is why reordering the same element reports nothing.
      const element = { name: 'api' };
      element.self = element;
      const before = { items: [element, { name: 'web' }] };
      const after = { items: [{ name: 'web' }, element] };

      const events = diffTrees(before, after, { arrayIgnoreOrder: true, arrayIdentity: false });
      assert.deepEqual(events, []);
    });

  });

  test('explicit arrayIdKey wins over arrayIdentity false', () => {
    const before = { services: [{ id: 1, key: 'api', port: 3000 }, { id: 2, key: 'web', port: 8080 }] };
    const after = { services: [{ id: 2, key: 'web', port: 8080 }, { id: 1, key: 'api', port: 4000 }] };

    const events = diffTrees(before, after, { arrayIdKey: 'key', arrayIdentity: false });
    assert.equal(events.length, 1);
    assertEvent(events, {
      type: 'changed',
      path: 'services["api"].port',
      before: 3000,
      after: 4000,
    });
  });

});

describe('KEY=VALUE lists are keyed by KEY (#226)', () => {
  const paths = (events) => events.map((e) => `${e.type} ${e.path}`).sort();

  test('an inserted variable is one addition, not a shifted list of changes', () => {
    const before = { environment: ['A=1', 'B=2', 'C=3'] };
    const after = { environment: ['A=1', 'NEW=x', 'B=2', 'C=3'] };
    assert.deepEqual(paths(diffTrees(before, after)), ['added environment["NEW"]']);
  });

  test('a changed value is reported under its own key', () => {
    const events = diffTrees({ env: ['DEBUG=false', 'PORT=80'] }, { env: ['PORT=80', 'DEBUG=true'] });
    assert.deepEqual(events.map((e) => [e.type, e.path, e.before, e.after]), [
      ['changed', 'env["DEBUG"]', 'DEBUG=false', 'DEBUG=true'],
    ]);
  });

  test('a removed variable and a bare pass-through KEY are keyed too', () => {
    const events = diffTrees({ environment: ['A=1', 'TOKEN', 'GONE=1'] }, { environment: ['A=1', 'TOKEN'] });
    assert.deepEqual(paths(events), ['removed environment["GONE"]']);
  });

  test('dotted label keys work', () => {
    const events = diffTrees(
      { labels: ['com.example.team=a'] },
      { labels: ['com.example.team=b', 'traefik.enable=true'] },
    );
    assert.deepEqual(paths(events), ['added labels["traefik.enable"]', 'changed labels["com.example.team"]']);
  });

  test('a plain word list keeps its order-sensitive index diff', () => {
    const events = diffTrees({ command: ['python', 'app.py'] }, { command: ['app.py', 'python'] });
    assert.deepEqual(paths(events), ['changed command[0]', 'changed command[1]']);
  });

  test('duplicate keys fall back to the index diff', () => {
    assert.deepEqual(paths(diffTrees({ e: ['A=1', 'A=2'] }, { e: ['A=1', 'A=3'] })), ['changed e[1]']);
    assert.deepEqual(
      paths(diffTrees({ args: ['--set', 'a=1', '--set'] }, { args: ['--set', 'a=2', '--set'] })),
      ['changed args[1]'],
    );
  });

  test('a removed flag is one removal, not every later flag changed (#238)', () => {
    // From a real PR: ForgeRock/secret-agent#306 dropped the first arg.
    const before = { args: ['--keytoolPath=/opt/jdk/bin/keytool', '--opensslPath=/usr/bin/openssl', '--webhook-ns=$(NS)', '-v'] };
    const after = { args: ['--opensslPath=/usr/bin/openssl', '--webhook-ns=$(NS)', '-v'] };
    assert.deepEqual(paths(diffTrees(before, after)), ['removed args["--keytoolPath"]']);
  });

  test('a changed flag value is reported under its flag name', () => {
    const events = diffTrees({ args: ['--port=80', '--debug'] }, { args: ['--debug', '--port=8080'] });
    assert.deepEqual(events.map((e) => [e.type, e.path]), [['changed', 'args["--port"]']]);
  });

  test('flags with separate values or mixed items keep the index diff', () => {
    assert.deepEqual(paths(diffTrees({ args: ['--port', '80'] }, { args: ['--port', '8080'] })), ['changed args[1]']);
    assert.deepEqual(paths(diffTrees({ args: ['-c', 'echo a'] }, { args: ['-c', 'echo b'] })), ['changed args[1]']);
  });

  test('--no-array-id turns it off', () => {
    const events = diffTrees({ e: ['A=1'] }, { e: ['N=0', 'A=1'] }, { arrayIdentity: false });
    assert.deepEqual(paths(events), ['added e[1]', 'changed e[0]']);
  });

  test('k8s env is keyed by name', () => {
    const before = { env: [{ name: 'A', value: '1' }] };
    const after = { env: [{ name: 'N', value: '0' }, { name: 'A', value: '2' }] };
    assert.deepEqual(paths(diffTrees(before, after)), ['added env["N"]', 'changed env["A"].value']);
  });
});

describe('Compose service volumes are keyed by mount target (#283)', () => {
  const paths = (events) => events.map((e) => `${e.type} ${e.path}`).sort();
  const compose = (volumes) => ({ services: { app: { image: 'app:1', volumes } } });

  test('one removed mount is one removal, not every later mount changed', () => {
    // pavlof01/jslab#58
    const before = compose(['./src:/app/src', './data:/app/data', '/var/run/docker.sock:/var/run/docker.sock']);
    const after = compose(['./data:/app/data', '/var/run/docker.sock:/var/run/docker.sock']);
    assert.deepEqual(paths(diffTrees(before, after)), ['removed services.app.volumes["/app/src"]']);
  });

  test('each short and long form is keyed by its target', () => {
    assert.equal(composeVolumeTarget('./src:/app/src'), '/app/src');
    assert.equal(composeVolumeTarget('./src:/app/src:ro'), '/app/src');
    assert.equal(composeVolumeTarget('./src:/app/src:ro,z'), '/app/src');
    assert.equal(composeVolumeTarget('named:/data'), '/data');
    assert.equal(composeVolumeTarget('/data'), '/data');
    assert.equal(composeVolumeTarget({ type: 'bind', source: './src', target: '/app/src' }), '/app/src');
    assert.equal(composeVolumeTarget('C:\\src:/app/src'), '/app/src');
    assert.equal(composeVolumeTarget('C:/src:/app/src:ro'), '/app/src');
  });

  test('items that are not a mount do not parse', () => {
    for (const item of ['/data:ro', 'data', '', 'a:/b:c:d', './x:/y:r o', 'C:\\data', { source: './x' }, { target: '' }, 42, null]) {
      assert.equal(composeVolumeTarget(item), null, JSON.stringify(item));
    }
  });

  test('a changed mount is reported under its target, also for the long form', () => {
    const short = diffTrees(compose(['./a:/app:ro', '/cache']), compose(['/cache', './a:/app']));
    assert.deepEqual(short.map((e) => [e.type, e.path, e.before, e.after]), [
      ['changed', 'services.app.volumes["/app"]', './a:/app:ro', './a:/app'],
    ]);
    const long = diffTrees(
      compose([{ type: 'bind', source: './src', target: '/app/src' }, '/cache']),
      compose(['/cache', { type: 'bind', source: '/var/run/docker.sock', target: '/app/src' }]),
    );
    assert.deepEqual(paths(long), ['changed services.app.volumes["/app/src"].source']);
  });

  test('short and long forms can be mixed, and a Windows source keeps its drive', () => {
    const before = compose(['C:\\src:/app/src', { type: 'volume', source: 'data', target: '/data' }]);
    const after = compose([{ type: 'volume', source: 'data', target: '/data' }]);
    assert.deepEqual(paths(diffTrees(before, after)), ['removed services.app.volumes["/app/src"]']);
  });

  test('duplicate targets or an item that does not parse fall back to positions', () => {
    assert.deepEqual(
      paths(diffTrees(compose(['./a:/x', './b:/x']), compose(['./b:/x']))),
      ['changed services.app.volumes[0]', 'removed services.app.volumes[1]'],
    );
    assert.deepEqual(
      paths(diffTrees(compose(['./a:/a', '/b']), compose(['/b', 'oops']))),
      ['changed services.app.volumes[0]', 'changed services.app.volumes[1]'],
    );
  });

  test('a service name with dots is still a Compose service', () => {
    const events = diffTrees(
      { services: { 'web.api': { volumes: ['./a:/a', './b:/b'] } } },
      { services: { 'web.api': { volumes: ['./b:/b'] } } },
    );
    assert.deepEqual(paths(events), ['removed services.web.api.volumes["/a"]']);
  });

  test('lists called volumes outside Compose services keep their diff', () => {
    // Kubernetes Pod volumes are objects keyed by name, as before.
    const pod = (volumes) => ({ spec: { volumes } });
    assert.deepEqual(
      paths(diffTrees(pod([{ name: 'a', emptyDir: {} }, { name: 'b', emptyDir: {} }]), pod([{ name: 'b', emptyDir: {} }]))),
      ['removed spec.volumes["a"]'],
    );
    assert.deepEqual(
      paths(diffTrees({ volumes: ['./a:/a', './b:/b'] }, { volumes: ['./b:/b'] })),
      ['changed volumes[0]', 'removed volumes[1]'],
    );
  });

  test('--no-array-id turns it off', () => {
    const events = diffTrees(compose(['./a:/a', './b:/b']), compose(['./b:/b']), { arrayIdentity: false });
    assert.deepEqual(paths(events), ['changed services.app.volumes[0]', 'removed services.app.volumes[1]']);
  });
});
