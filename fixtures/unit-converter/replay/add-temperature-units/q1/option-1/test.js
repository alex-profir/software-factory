
test('a temperature below absolute zero is refused, whatever its unit', () => {
  const r = run('-300', 'c', 'f');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'convert: below absolute zero: -300 c\n');
  assert.throws(() => convert(-1, 'k', 'c'), /below absolute zero: -1 k/);
  assert.equal(format(convert(0, 'k', 'k')), '0');
});
