
test('--list prints the units it knows, one per line', () => {
  const r = run('--list');
  assert.equal(r.status, 0);
  const lines = r.stdout.trimEnd().split('\n');
  for (const unit of ['mm', 'km', 'in', 'mi']) assert.ok(lines.includes(unit), unit);
});

test('too few arguments prints the usage, naming --list', () => {
  const r = run('5', 'km');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'convert: usage: convert <value> <from> <to> | convert --list\n');
});
