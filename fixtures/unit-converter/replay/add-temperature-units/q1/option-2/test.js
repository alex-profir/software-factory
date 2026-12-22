
test('a temperature below absolute zero converts as given', () => {
  const r = run('-300', 'c', 'f');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '-508\n');
});
