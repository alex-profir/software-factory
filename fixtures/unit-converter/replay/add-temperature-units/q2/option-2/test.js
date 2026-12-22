
test('a temperature has at most four decimals, as a length has', () => {
  assert.equal(run('100', 'f', 'c').stdout, '37.7778\n');
});
