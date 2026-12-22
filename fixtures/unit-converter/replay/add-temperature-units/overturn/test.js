
test('takes C, F and K in capitals as well', () => {
  assert.equal(format(convert(20, 'C', 'F')), '68');
  assert.equal(format(convert(373.15, 'K', 'c')), '100');
  assert.equal(run('212', 'F', 'C').stdout, '100\n');
});
